// 固定共享 Ren'Py 8.2.1 启动期会预编译全部 PyExpr 与 PyCode，
// 并将临时 .rpyc / bytecode 写回易失的 MEMFS。这里将字节码编译改为首次执行时按需编译，
// 跳过无意义的易失缓存序列化，并为精简掉 _placeholders/ 的远程图片提供 1×1 透明 PNG 兜底。
const supportedRelease = 'renpy-5b572ebfa6248cac249cab61f698c967cac82b7d225da7515971b383d0f0a3cf';
const count = (text, part) => text.split(part).length - 1;

function replaceExact(source, from, to, expected, label) {
  const hits = count(source, from);
  if (hits !== expected) throw Error(`RenPy startup source shape differs (${label}: ${hits}!=${expected})`);
  return source.split(from).join(to);
}

const AST_MARKER = '# WVN: lazy PyCode.bytecode compilation.';
const SCRIPT_MARKER = '# WVN: skip eager bytecode compilation and ephemeral MEMFS writes.';
const PYTHON_MARKER = '# WVN: skip marshaling py_compile results into ephemeral bytecode cache.';
const IM_MARKER = '# WVN: fallback 1x1 transparent PNG when _placeholders entry is omitted.';
const WEBLOADER_MARKER = '# WVN: ensure parent directories exist before writing progressive downloads.';

const AST_SLOT_OLD = "        'bytecode',\n";
const AST_SLOT_NEW = "        '_bytecode',\n";
const AST_APPEND_OLD = "        self.bytecode = None\n\n        if renpy.game.script.record_pycode:\n            renpy.game.script.all_pycode.append(self)";
const AST_APPEND_NEW = "        self._bytecode = None";
const AST_HASH_OLD = '    def get_hash(self):';
const AST_PROP_NEW = `    @property
    def bytecode(self):
        bc = self._bytecode
        if bc is not None:
            return bc
        script = renpy.game.script
        key = None
        if script is not None:
            key = self.get_hash() + renpy.script.MAGIC
            flags = renpy.python.file_compiler_flags.get(self.location[0], 0)
            if flags:
                if flags == renpy.script.__future__.division.compiler_flag:
                    key += b"_py3"
                else:
                    key += b"_flags" + str(flags).encode("utf-8")
            oldcache = script.bytecode_oldcache
            if oldcache:
                cached = oldcache.get(key, None)
                if cached is not None:
                    bc = renpy.script.marshal.loads(cached)
                    self._bytecode = bc
                    return bc
        src = self.source.strip() if self.mode == 'eval' else self.source
        bc = renpy.python.py_compile(src, self.mode, filename=self.location[0], lineno=self.location[1], cache=False, py=self.py)
        if script is not None and key is not None:
            _objs = getattr(script, '_wvn_bc_objs', None)
            if _objs is None:
                _objs = {}
                script._wvn_bc_objs = _objs
            _objs[key] = bc
        self._bytecode = bc
        return bc

    @bytecode.setter
    def bytecode(self, value):
        self._bytecode = value

    def get_hash(self):`;

const SCRIPT_INIT_BC_OLD = `        # Load the oldcache.
        try:
            with renpy.loader.load(BYTECODE_FILE) as f:
                version, cache = loads(zlib.decompress(f.read()))
                if version == BYTECODE_VERSION:
                    self.bytecode_oldcache = cache

        except Exception:
            pass`;
const SCRIPT_INIT_BC_NEW = `        # Load common precompiled bytecode first, then merge game-level cache.
        _merged_cache = {}
        try:
            _common_bc = os.path.join(renpy.config.commondir or "", BYTECODE_FILE)
            if _common_bc and os.path.isfile(_common_bc):
                with open(_common_bc, "rb") as f:
                    version, cache = loads(zlib.decompress(f.read()))
                    if version == BYTECODE_VERSION:
                        _merged_cache.update(cache)
        except Exception:
            pass
        try:
            with renpy.loader.load(BYTECODE_FILE) as f:
                version, cache = loads(zlib.decompress(f.read()))
                if version == BYTECODE_VERSION:
                    _merged_cache.update(cache)
        except Exception:
            pass
        if _merged_cache:
            self.bytecode_oldcache = _merged_cache`;

const SCRIPT_UB_OLD = '        for i in self.all_pyexpr:';
const SCRIPT_UB_NEW = '        self.all_pyexpr = [ ]\n        self.all_pycode = [ ]\n        return\n        for i in self.all_pyexpr:';
const SCRIPT_RPYC_OLD = `                pickle_data_before_static_transforms = dumps((data, stmts))

                self.static_transforms(stmts)

                pickle_data_after_static_transforms = dumps((data, stmts))

                if not renpy.macapp:
                    try:
                        with open(rpycfn, "wb") as f:
                            self.write_rpyc_header(f)
                            self.write_rpyc_data(f, 1, pickle_data_before_static_transforms)
                            self.write_rpyc_data(f, 2, pickle_data_after_static_transforms)

                            with open(fullfn, "rb") as fullf:
                                rpydigest = hashlib.md5(fullf.read()).digest()

                            self.write_rpyc_md5(f, rpydigest)
                    except Exception:
                        import traceback
                        traceback.print_exc()`;
const SCRIPT_RPYC_NEW = `                self.static_transforms(stmts)

                _wvn_norm_dir = dir.replace("\\\\", "/").rstrip("/")
                if _wvn_norm_dir.endswith("/renpy/common") or _wvn_norm_dir == "renpy/common":
                    try:
                        _wvn_comp = zlib.compress(dumps((data, stmts)), 3)
                        with open(rpycfn, "wb") as f:
                            f.write(RPYC2_HEADER)
                            f.write(struct.pack("III", 2, len(RPYC2_HEADER) + 24, len(_wvn_comp)))
                            f.write(struct.pack("III", 0, 0, 0))
                            f.write(_wvn_comp)
                            with open(fullfn, "rb") as fullf:
                                rpydigest = hashlib.md5(fullf.read()).digest()
                            self.write_rpyc_md5(f, rpydigest)
                    except Exception:
                        pass`;
const SCRIPT_SAVE_OLD = '        if self.bytecode_dirty:';
const SCRIPT_SAVE_NEW = '        if False:';

const PYTHON_CACHE_OLD = `        if cache:
            py_compile_cache[key] = rv

            renpy.game.script.bytecode_newcache[key] = marshal.dumps(rv)

            if compile_warnings:
                renpy.game.script.bytecode_newcache[warnings_key] = compile_warnings
                compile_warnings = [ ]

            renpy.game.script.bytecode_dirty = True`;
const PYTHON_CACHE_NEW = `        if cache:
            py_compile_cache[key] = rv`;

const IM_PLACEHOLDER_OLD = "                filelike = open(os.path.join('_placeholders', e.relpath), 'rb')";
const IM_PLACEHOLDER_NEW = "                _ph = os.path.join('_placeholders', e.relpath)\n                if os.path.exists(_ph):\n                    filelike = open(_ph, 'rb')\n                else:\n                    import io as _wvn_io\n                    filelike = _wvn_io.BytesIO(b'\\x89\\x50\\x4e\\x47\\x0d\\x0a\\x1a\\x0a\\x00\\x00\\x00\\x0d\\x49\\x48\\x44\\x52\\x00\\x00\\x00\\x01\\x00\\x00\\x00\\x01\\x08\\x06\\x00\\x00\\x00\\x1f\\x15\\xc4\\x89\\x00\\x00\\x00\\x0b\\x49\\x44\\x41\\x54\\x78\\x9c\\x63\\x60\\x00\\x02\\x00\\x00\\x05\\x00\\x01\\x7a\\x5e\\xab\\x3f\\x00\\x00\\x00\\x00\\x49\\x45\\x4e\\x44\\xae\\x42\\x60\\x82')";

const WEBLOADER_WRITE_OLD = `                try { FS.unlink(path); } catch(error) {}
                FS.writeFile(path, new Uint8Array(xhr.response), {canOwn:true});`;
const WEBLOADER_WRITE_NEW = `                try { var _d = path.lastIndexOf('/'); if (_d > 0) FS.mkdirTree(path.slice(0, _d)); } catch(error) {}
                try { FS.unlink(path); } catch(error) {}
                FS.writeFile(path, new Uint8Array(xhr.response), {canOwn:true});`;

const PATCHES = [
  {
    path: '/renpy/ast.py',
    marker: AST_MARKER,
    verify(source) {
      return count(source, AST_SLOT_NEW) === 1 && count(source, AST_SLOT_OLD) === 0
        && count(source, AST_APPEND_NEW) === 2 && count(source, AST_APPEND_OLD) === 0
        && count(source, '    def bytecode(self):') === 1;
    },
    apply(source) {
      let next = replaceExact(source, AST_SLOT_OLD, AST_SLOT_NEW, 1, 'ast.slot');
      next = replaceExact(next, AST_APPEND_OLD, AST_APPEND_NEW, 2, 'ast.append');
      next = replaceExact(next, AST_HASH_OLD, AST_PROP_NEW, 1, 'ast.property');
      return next + '\n' + AST_MARKER + '\n';
    },
  },
  {
    path: '/renpy/script.py',
    marker: SCRIPT_MARKER,
    verify(source) {
      return count(source, SCRIPT_INIT_BC_NEW) === 1
        && count(source, SCRIPT_UB_NEW) === 1
        && count(source, SCRIPT_RPYC_NEW) === 1
        && count(source, SCRIPT_SAVE_OLD) === 0
        && count(source, SCRIPT_SAVE_NEW) === 1;
    },
    apply(source) {
      let next = replaceExact(source, SCRIPT_INIT_BC_OLD, SCRIPT_INIT_BC_NEW, 1, 'script.init_bytecode');
      next = replaceExact(next, SCRIPT_UB_OLD, SCRIPT_UB_NEW, 1, 'script.update_bytecode');
      next = replaceExact(next, SCRIPT_RPYC_OLD, SCRIPT_RPYC_NEW, 1, 'script.write_rpyc');
      next = replaceExact(next, SCRIPT_SAVE_OLD, SCRIPT_SAVE_NEW, 1, 'script.save_bytecode');
      return next + '\n' + SCRIPT_MARKER + '\n';
    },
  },
  {
    path: '/renpy/python.py',
    marker: PYTHON_MARKER,
    verify(source) {
      return count(source, PYTHON_CACHE_OLD) === 0 && count(source, PYTHON_CACHE_NEW) >= 1;
    },
    apply(source) {
      const next = replaceExact(source, PYTHON_CACHE_OLD, PYTHON_CACHE_NEW, 1, 'python.py_compile');
      return next + '\n' + PYTHON_MARKER + '\n';
    },
  },
  {
    path: '/renpy/display/im.py',
    marker: IM_MARKER,
    verify(source) {
      return count(source, IM_PLACEHOLDER_OLD) === 0 && count(source, IM_PLACEHOLDER_NEW) === 1;
    },
    apply(source) {
      const next = replaceExact(source, IM_PLACEHOLDER_OLD, IM_PLACEHOLDER_NEW, 1, 'im.placeholder');
      return next + '\n' + IM_MARKER + '\n';
    },
  },
  {
    path: '/renpy/webloader.py',
    marker: WEBLOADER_MARKER,
    verify(source) {
      return count(source, WEBLOADER_WRITE_NEW) === 1;
    },
    apply(source) {
      const next = replaceExact(source, WEBLOADER_WRITE_OLD, WEBLOADER_WRITE_NEW, 1, 'webloader.mkdirTree');
      return next + '\n' + WEBLOADER_MARKER + '\n';
    },
  },
];

export const RENPY_COMMON_PRECOMPILED_MARKER = '/renpy/common/00start.rpyc';

function hasFile(FS, path) {
  try {
    FS.stat(path);
    return true;
  } catch {
    return false;
  }
}

export function prepareRenpyStartup(module, releaseId) {
  if (releaseId !== supportedRelease) return false;
  const FS = module?.FS ?? globalThis.FS;
  if (!FS?.readFile || !FS?.writeFile) throw Error('RenPy runtime filesystem is unavailable');
  // 全部读取校验通过后再落盘，避免任一文件结构不符导致 MEMFS 处于半补丁状态。
  const pending = [];
  for (const patch of PATCHES) {
    // 预编译 renpy.data 已用无源码 .pyc 替换 .py，仅在对应 .pyc 存在时跳过。
    if (typeof FS.stat === 'function' && !hasFile(FS, patch.path) && hasFile(FS, patch.path + 'c')) continue;
    const source = FS.readFile(patch.path, { encoding: 'utf8' });
    if (source.includes(patch.marker)) {
      if (!patch.verify(source)) throw Error(`RenPy startup source shape differs (${patch.path})`);
      continue;
    }
    pending.push({ path: patch.path, text: patch.apply(source) });
  }
  for (const item of pending) FS.writeFile(item.path, item.text);
  return pending.length > 0;
}
