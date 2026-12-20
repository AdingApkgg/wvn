import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { prepareRenpyStartup } from '../runtime/player/renpy-startup.mjs';

const release = 'renpy-5b572ebfa6248cac249cab61f698c967cac82b7d225da7515971b383d0f0a3cf';

function fixtures() {
  return {
    '/renpy/ast.py': `class PyCode(object):
    __slots__ = [
        'source',
        'location',
        'mode',
        'bytecode',
        'hash',
        'py',
    ]

    def __setstate__(self, state):
        self.bytecode = None

        if renpy.game.script.record_pycode:
            renpy.game.script.all_pycode.append(self)

    def __init__(self, source):
        self.source = source
        self.location = ('test.rpy', 1)
        self.mode = 'eval'
        self.py = 3
        self.bytecode = None

        if renpy.game.script.record_pycode:
            renpy.game.script.all_pycode.append(self)

    def get_hash(self):
        return b'hash-key'
`,
    '/renpy/script.py': `class Script:
    def load_file(self, data, stmts):
                pickle_data_before_static_transforms = dumps((data, stmts))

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
                        traceback.print_exc()
    def init_bytecode(self):
        # Load the oldcache.
        try:
            with renpy.loader.load(BYTECODE_FILE) as f:
                version, cache = loads(zlib.decompress(f.read()))
                if version == BYTECODE_VERSION:
                    self.bytecode_oldcache = cache

        except Exception:
            pass
    def update_bytecode(self):
        for i in self.all_pyexpr:
            pass
    def save_bytecode(self):
        if self.bytecode_dirty:
            pass
`,
    '/renpy/python.py': `def py_compile(source, mode):
        if cache:
            py_compile_cache[key] = rv

            renpy.game.script.bytecode_newcache[key] = marshal.dumps(rv)

            if compile_warnings:
                renpy.game.script.bytecode_newcache[warnings_key] = compile_warnings
                compile_warnings = [ ]

            renpy.game.script.bytecode_dirty = True
`,
    '/renpy/display/im.py': `def load(e):
                filelike = open(os.path.join('_placeholders', e.relpath), 'rb')
                return filelike
`,
    '/renpy/webloader.py': `if True:
    script = r"""
                try { FS.unlink(path); } catch(error) {}
                FS.writeFile(path, new Uint8Array(xhr.response), {canOwn:true});
    """
`,
  };
}

function createFS(initial) {
  const files = new Map(Object.entries(initial));
  const writes = [];
  return {
    files,
    writes,
    readFile(path, options) {
      assert.equal(options?.encoding, 'utf8');
      return files.get(path);
    },
    writeFile(path, text) {
      writes.push(path);
      files.set(path, text);
    },
  };
}

test('prepareRenpyStartup 仅作用于审计版本、幂等且结构不符时不写入半补丁', () => {
  const untouched = createFS(fixtures());
  assert.equal(prepareRenpyStartup({ FS: untouched }, 'renpy-' + 'a'.repeat(64)), false);
  assert.equal(untouched.writes.length, 0);

  const fs = createFS(fixtures());
  assert.equal(prepareRenpyStartup({ FS: fs }, release), true);
  assert.equal(fs.writes.length, 5);
  assert.equal(prepareRenpyStartup({ FS: fs }, release), false);
  assert.equal(fs.writes.length, 5);

  const broken = fixtures();
  broken['/renpy/display/im.py'] = 'def load(e): return None\n';
  const brokenFS = createFS(broken);
  assert.throws(() => prepareRenpyStartup({ FS: brokenFS }, release), /shape differs/);
  assert.equal(brokenFS.writes.length, 0);
});

test('补丁后的 PyCode 惰性编译/命中 oldcache 且缺失占位图返回合法 1x1 PNG', () => {
  const fs = createFS(fixtures());
  prepareRenpyStartup({ FS: fs }, release);
  const astSource = fs.files.get('/renpy/ast.py');
  const imSource = fs.files.get('/renpy/display/im.py');
  const pyCheck = `
import marshal, os, struct, types, zlib, __future__
calls = []
def fake_compile(src, mode, filename=None, lineno=None, cache=False, py=None):
    calls.append((src, mode, cache))
    return compile(src, filename or '<test>', mode)

script = types.SimpleNamespace(
    record_pycode=True,
    all_pycode=[],
    bytecode_oldcache={},
)
renpy = types.SimpleNamespace(
    game=types.SimpleNamespace(script=script),
    script=types.SimpleNamespace(MAGIC=b'M', __future__=__future__, marshal=marshal),
    python=types.SimpleNamespace(file_compiler_flags={}, py_compile=fake_compile),
)
ns = {'renpy': renpy}
exec(${JSON.stringify(astSource)}, ns)
PyCode = ns['PyCode']

# 1. Lazy compile on first access, cached on second access, recorded in _wvn_bc_objs
p1 = PyCode('1 + 2')
assert calls == [] and script.all_pycode == []
assert eval(p1.bytecode) == 3
assert len(calls) == 1 and calls[0][2] is False
assert len(script._wvn_bc_objs) == 1
assert eval(p1.bytecode) == 3
assert len(calls) == 1

# 2. Oldcache hit avoids compilation
cached_code = compile('40 + 2', '<cached>', 'eval')
script.bytecode_oldcache[b'hash-keyM'] = marshal.dumps(cached_code)
p2 = PyCode('ignored')
assert eval(p2.bytecode) == 42
assert len(calls) == 1

# 3. Setter override works
p2.bytecode = compile('9', '<set>', 'eval')
assert eval(p2.bytecode) == 9

# 4. Missing placeholder returns valid 1x1 transparent PNG
im_ns = {'os': os}
exec(${JSON.stringify(imSource)}, im_ns)
bio = im_ns['load'](types.SimpleNamespace(relpath='does_not_exist.png'))
with bio as f:
    png = f.read()
assert png[:8] == b'\\x89PNG\\r\\n\\x1a\\n'
w, h = struct.unpack('>II', png[16:24])
assert (w, h) == (1, 1)
assert zlib.crc32(png[12:29]) & 0xffffffff == struct.unpack('>I', png[29:33])[0]
print('PY_OK')
`;
  const out = execFileSync('python3', ['-c', pyCheck], { encoding: 'utf8' });
  assert.equal(out.trim(), 'PY_OK');
});

test('prepareRenpyStartup 仅在对应 .pyc 存在时跳过缺失的 .py', () => {
  const withPyc = fixtures();
  delete withPyc['/renpy/ast.py'];
  withPyc['/renpy/ast.pyc'] = 'pyc';
  const fsWithPyc = {
    ...createFS(withPyc),
    stat(path) {
      if (!this.files.has(path)) throw Error('ENOENT');
      return {};
    },
  };
  assert.equal(prepareRenpyStartup({ FS: fsWithPyc }, release), true);
  assert.equal(fsWithPyc.writes.includes('/renpy/ast.py'), false);
  assert.equal(fsWithPyc.writes.length, 4);

  const missingBoth = fixtures();
  delete missingBoth['/renpy/ast.py'];
  const fsMissingBoth = {
    ...createFS(missingBoth),
    stat(path) {
      if (!this.files.has(path)) throw Error('ENOENT');
      return {};
    },
  };
  assert.throws(() => prepareRenpyStartup({ FS: fsMissingBoth }, release));
  assert.equal(fsMissingBoth.writes.length, 0);
});
