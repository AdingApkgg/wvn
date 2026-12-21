#!/usr/bin/env node
/**
 * 确定性预编译共享 Ren'Py 8.2.1 引擎包（Plan A）：
 * 启动目标 renpy.wasm + renpy.data 自身，把 /renpy 与 /pygame_sdl2 下的 .py 编译为无源码 .pyc，
 * 把 /renpy/common 下的全部 .rpy/.rpym/_ren.py 编译为 slot-2 .rpyc/.rpymc，
 * 并生成 /renpy/common/cache/bytecode-311.rpyb，最后重新打包 renpy.data 与 renpy.js（不重编 wasm）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const PLAYER_RUNTIME_DIR = path.join(REPO_ROOT, 'player-kit/packages/player/runtime/player');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === '--input-dir' || key === '--output-dir' || key === '--playwright' || key === '--chrome') {
      args[key.slice(2)] = argv[++i];
    } else if (key === '--keep-py-sources') {
      args.keepPySources = true;
    } else {
      throw Error('Unknown arg: ' + key);
    }
  }
  if (!args['input-dir'] || !args['output-dir']) {
    throw Error('Usage: node scripts/precompile-renpy-engine.mjs --input-dir <dir> --output-dir <out-dir>');
  }
  return args;
}

function buildMinimalGameZip() {
  const mainPy = `import os, sys, warnings
def path_to_gamedir(basedir, name): return os.path.join(basedir, 'game')
def path_to_common(renpy_base): return os.path.join(renpy_base, 'renpy', 'common')
def path_to_saves(gamedir, save_directory=None): return '/home/web_user/.renpy/precompile'
def path_to_renpy_base(): return os.path.dirname(os.path.abspath(__file__))
def path_to_logdir(basedir): return basedir
def predefined_searchpath(commondir):
    import renpy
    sp = [renpy.config.gamedir]
    if commondir and os.path.isdir(commondir): sp.append(commondir)
    return sp
def main():
    base = path_to_renpy_base()
    sys.path.append(base)
    warnings.simplefilter('ignore', DeprecationWarning)
    import renpy.bootstrap
    renpy.__main__ = sys.modules[__name__]
    renpy.bootstrap.bootstrap(base)
if __name__ == '__main__': main()
`;
  const files = [
    { name: 'main.py', data: Buffer.from(mainPy, 'utf8') },
    { name: 'game/script.rpy', data: Buffer.from('label start:\n    return\n', 'utf8') },
  ];
  const locals = [];
  const cds = [];
  let offset = 0;
  for (const f of files) {
    const nb = Buffer.from(f.name, 'utf8');
    const crc = zlib.crc32(f.data) >>> 0;
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(f.data.length, 18);
    lfh.writeUInt32LE(f.data.length, 22);
    lfh.writeUInt16LE(nb.length, 26);
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(f.data.length, 20);
    cdh.writeUInt32LE(f.data.length, 24);
    cdh.writeUInt16LE(nb.length, 28);
    cdh.writeUInt32LE(offset, 42);
    locals.push(lfh, nb, f.data);
    cds.push(cdh, nb);
    offset += lfh.length + nb.length + f.data.length;
  }
  const cd = Buffer.concat(cds);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function parseLoadPackage(rjsText) {
  const marker = 'loadPackage(';
  const idx = rjsText.indexOf(marker);
  if (idx < 0) throw Error('loadPackage( not found in renpy.js');
  const start = idx + marker.length;
  const end = rjsText.indexOf(')})();', start);
  if (end < 0) throw Error('loadPackage JSON terminator not found in renpy.js');
  const jsonText = rjsText.slice(start, end);
  return { start, end, metadata: JSON.parse(jsonText) };
}

function ensureFsCreatePaths(rjsText, fileNames) {
  const dirs = new Set();
  for (const fn of fileNames) {
    const parts = fn.split('/').filter(Boolean);
    let cur = '';
    for (let i = 0; i < parts.length - 1; i++) {
      const parent = cur || '/';
      const name = parts[i];
      dirs.add(`${parent}\0${name}`);
      cur = cur + '/' + name;
    }
  }
  const missing = [];
  for (const item of [...dirs].sort()) {
    const [parent, name] = item.split('\0');
    const stmt = `Module["FS_createPath"]("${parent}","${name}",true,true);`;
    if (!rjsText.includes(stmt)) missing.push(stmt);
  }
  if (!missing.length) return rjsText;
  const anchor = 'Module["FS_createPath"]("/renpy","common",true,true);';
  if (!rjsText.includes(anchor)) throw Error('FS_createPath anchor missing in renpy.js');
  return rjsText.replace(anchor, anchor + missing.join(''));
}

async function run() {
  const args = parseArgs(process.argv.slice(2));
  const inputDir = path.resolve(args['input-dir']);
  const outputDir = path.resolve(args['output-dir']);

  const origPreJs = fs.readFileSync(path.join(inputDir, 'renpy-pre.js'));
  const engineJs = fs.readFileSync(path.join(inputDir, 'renpy.js'));
  const origWasm = fs.readFileSync(path.join(inputDir, 'renpy.wasm'));
  const origData = fs.readFileSync(path.join(inputDir, 'renpy.data'));
  // The historical release ID was not computed from the JSON used for new builds.
  // Verify the original bytes directly before executing the bundled engine.
  if (sha256(origPreJs) !== 'f5a20badae637015627245db268fb71d028bcb665bbc50f8ff8e65810b85beaa' ||
      sha256(engineJs) !== 'be7b4cffdf1fe7be5eb32a3458168364f636e2f4c918e48baf48ec7152457bce' ||
      sha256(origWasm) !== 'ecadd6948f5d80ef7fca0a406c5c79dbb32c795db3edf91afd18d95f7f36861e' ||
      sha256(origData) !== '12738e411fe91d0d0d33276e75b940b8d96925b45ebaa016324d54100daadc29') {
    throw Error('Unexpected source engine bytes');
  }
  const origRjs = engineJs.toString('utf8');
  const { start: lpStart, end: lpEnd, metadata: origMeta } = parseLoadPackage(origRjs);

  // Use public/player/renpy-audio.mjs (superset with all 8 audio/video/WebGL fixes) + player-kit startup patcher.
  const { prepareRenpyAudio } = await import(path.join(REPO_ROOT, 'public/player/renpy-audio.mjs'));
  const { prepareRenpyStartup } = await import(path.join(PLAYER_RUNTIME_DIR, 'renpy-startup.mjs'));

  const patchedFiles = new Map();
  const baseFilesMap = new Map(origMeta.files.map(f => [f.filename, origData.subarray(f.start, f.end)]));
  const virtualFS = {
    stat(p) { if (!baseFilesMap.has(p) && !patchedFiles.has(p)) throw Error('ENOENT'); },
    readFile(p) { return (patchedFiles.get(p) ?? baseFilesMap.get(p)).toString('utf8'); },
    writeFile(p, text) { patchedFiles.set(p, Buffer.from(text, 'utf8')); },
  };
  const releaseId = 'renpy-5b572ebfa6248cac249cab61f698c967cac82b7d225da7515971b383d0f0a3cf';
  prepareRenpyAudio({ FS: virtualFS }, releaseId);
  prepareRenpyStartup({ FS: virtualFS }, releaseId);

  const pwPath = args.playwright ?? process.env.PLAYWRIGHT_PATH ?? 'playwright';
  const req = createRequire(import.meta.url);
  const { chromium } = req(pwPath);
  const chromePath = args.chrome || undefined;

  const gameZip = buildMinimalGameZip();
  const ORIGIN = 'https://precompile.wvn.invalid';
  const browser = await chromium.launch({
    executablePath: chromePath && fs.existsSync(chromePath) ? chromePath : undefined,
    headless: true,
    chromiumSandbox: true,
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND', '--use-gl=angle', '--use-angle=swiftshader'],
  });

  const PRECOMPILE_PY = `
def _wvn_run_precompile():
    import base64, hashlib, json, marshal, os, py_compile, time, traceback, zlib
    import emscripten
    import renpy
    from renpy.compat.pickle import dumps

    # 1. Fixed epoch for reproducible bytecode/rpyc timestamps
    # slast initializes the screen node counter from wall time at import, before
    # the precompile hook. Only the isolated compiler gets a fixed sequence.
    import renpy.sl2.slast as slast
    _orig_serial = slast.serial
    _orig_time = time.time
    time.time = lambda: 1709553600.0
    try:
        slast.serial = int(time.time() * 1000000)
        out_pyc = {}
        out_rpyc = {}
        errors = []
        skipped_py = []

        # 2. Compile /renpy and /pygame_sdl2 .py files (skip /renpy/common/*_ren.py)
        for root_dir in ('/renpy', '/pygame_sdl2'):
            for dirpath, dirnames, filenames in os.walk(root_dir):
                dirnames.sort()
                for fn in sorted(filenames):
                    if not fn.endswith('.py'):
                        continue
                    full = dirpath + '/' + fn
                    if full.startswith('/renpy/common/') and full.endswith('_ren.py'):
                        continue
                    src_path = '/tmp/_wvn_orig_main.py' if full == '/renpy/main.py' and os.path.isfile('/tmp/_wvn_orig_main.py') else full
                    cfile = '/tmp/_wvn_out.pyc'
                    try:
                        py_compile.compile(
                            src_path,
                            cfile=cfile,
                            dfile=full,
                            doraise=True,
                            invalidation_mode=py_compile.PycInvalidationMode.UNCHECKED_HASH,
                        )
                        with open(cfile, 'rb') as cf:
                            out_pyc[full + 'c'] = base64.b64encode(cf.read()).decode('ascii')
                    except Exception as e:
                        errors.append(('pyc', full, str(e)))
                        skipped_py.append(full)

        # 3. Compile all /renpy/common/**/*.{rpy,rpym,_ren.py} to slot-2 .rpyc/.rpymc + collect common bytecode
        script = renpy.game.script
        common_bc = {}
        common_root = '/renpy/common'
        common_files = []
        for dirpath, dirnames, filenames in os.walk(common_root):
            dirnames.sort()
            for fn in sorted(filenames):
                if fn.endswith('.rpy') or fn.endswith('.rpym') or fn.endswith('_ren.py'):
                    full = dirpath + '/' + fn
                    rel = full[len(common_root) + 1:]
                    common_files.append(rel)

        for rel in common_files:
            if rel.endswith('_ren.py'):
                target_rel = rel[:-7] + '.rpyc'
            else:
                target_rel = rel + 'c'
            target_full = common_root + '/' + target_rel
            src_full = common_root + '/' + rel
            script.all_pyexpr = []
            script.all_pycode = []
            script.record_pycode = True
            try:
                data, stmts = script.load_file(common_root, rel)
                if data is None or stmts is None:
                    errors.append(('rpyc', src_full, 'load_file returned None'))
                    continue
                if os.path.isfile(target_full):
                    with open(target_full, 'rb') as rf:
                        out_rpyc[target_full] = base64.b64encode(rf.read()).decode('ascii')
                else:
                    errors.append(('rpyc', src_full, 'missing output ' + target_full))
                # Collect compiled bytecode for common PyExpr & PyCode
                for expr in script.all_pyexpr:
                    try:
                        code = renpy.python.py_compile(expr, 'eval', cache=False)
                        ekey = (expr.linenumber, expr.filename, str(expr), 'eval', renpy.script.MAGIC)
                        if ekey not in common_bc:
                            common_bc[ekey] = marshal.dumps(code)
                    except Exception:
                        pass
                for pc in script.all_pycode:
                    try:
                        key = pc.get_hash() + renpy.script.MAGIC
                        flags = renpy.python.file_compiler_flags.get(pc.location[0], 0)
                        if flags:
                            key += b'_py3' if flags == renpy.script.__future__.division.compiler_flag else b'_flags' + str(flags).encode('utf-8')
                        if key not in common_bc:
                            src = pc.source.strip() if pc.mode == 'eval' else pc.source
                            code = renpy.python.py_compile(src, pc.mode, filename=pc.location[0], lineno=pc.location[1], cache=False, py=pc.py)
                            common_bc[key] = marshal.dumps(code)
                    except Exception:
                        pass
            except Exception as e:
                errors.append(('rpyc', src_full, traceback.format_exc()[-400:]))

        bc_blob = zlib.compress(dumps((renpy.script.BYTECODE_VERSION, common_bc)), 3)
        payload = {
            'pyc': out_pyc,
            'rpyc': out_rpyc,
            'bytecode': base64.b64encode(bc_blob).decode('ascii'),
            'bytecodeEntries': len(common_bc),
            'commonTotal': len(common_files),
            'skippedPy': skipped_py,
            'errors': errors,
        }
        with open('/tmp/_wvn_precompile_result.json', 'w', encoding='utf-8') as outf:
            json.dump(payload, outf)
        emscripten.run_script('window.__wvnPrecompileDone && window.__wvnPrecompileDone();')
    finally:
        slast.serial = _orig_serial
        time.time = _orig_time
_wvn_run_precompile()
`;

  let resultJson;
  try {
    const context = await browser.newContext({serviceWorkers:'block'});
    // The page route below supplies all inputs. No network fallback.
    await context.route('**/*', route => route.abort());
    const page = await context.newPage();

    let resolveDone;
    const donePromise = new Promise(resolve => { resolveDone = resolve; });
    await page.exposeFunction('__wvnPrecompileDone', () => resolveDone());

    await page.route(`${ORIGIN}/**`, async route => {
      const p = new URL(route.request().url()).pathname;
      if (p === '/index.html') {
        return route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
          body: `<!doctype html><html><body>
<canvas id="canvas" width="1280" height="720"></canvas>
<div id="statusDiv"><div id="statusTextDiv"></div><progress id="statusProgress"></progress></div>
<div id="presplash"></div>
<div id="ContextContainer"><button id="ContextButton"></button><div id="ContextMenu" style="display:none"></div></div>
<div id="inputDiv"><form id="inputForm"><div id="inputPrompt"></div><input id="inputText"></form></div>
<div id="overlayDiv"></div>
<script>
window.Module = {
  preRun: [],
  onRuntimeInitialized() {
    const FS = window.FS;
    const patches = window.__wvnPatches;
    for (const [fp, b64] of Object.entries(patches)) {
      const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
      FS.writeFile(fp, bin);
    }
    const origMain = FS.readFile('/renpy/main.py', { encoding: 'utf8' });
    FS.writeFile('/tmp/_wvn_orig_main.py', origMain);
    const anchor = '    renpy.game.script.load_script() # sets renpy.game.script.';
    if (!origMain.includes(anchor)) throw Error('main.py anchor missing');
    const hook = anchor + '\\n' + window.__wvnDriverPy.split('\\n').map(l => '    ' + l).join('\\n');
    FS.writeFile('/renpy/main.py', origMain.replace(anchor, hook));
  }
};
</script>
<script src="/renpy-pre.js"></script>
<script src="/renpy.js"></script>
</body></html>`,
        });
      }
      if (p === '/renpy-pre.js') return route.fulfill({ status: 200, headers: { 'Content-Type': 'text/javascript' }, body: origPreJs });
      if (p === '/renpy.js') return route.fulfill({ status: 200, headers: { 'Content-Type': 'text/javascript' }, body: origRjs });
      if (p === '/renpy.wasm') return route.fulfill({ status: 200, headers: { 'Content-Type': 'application/wasm' }, body: origWasm });
      if (p === '/renpy.data') return route.fulfill({ status: 200, headers: { 'Content-Type': 'application/octet-stream' }, body: origData });
      if (p === '/game.zip') return route.fulfill({ status: 200, headers: { 'Content-Type': 'application/zip' }, body: gameZip });
      return route.fulfill({ status: 404, body: '' });
    });

    page.on('console', m => {
      console.log('[VM]', m.text().slice(0, 400));
    });
    page.on('pageerror', e => console.error('[PAGEERR]', e.message));

    const patchesB64 = Object.fromEntries([...patchedFiles.entries()].map(([k, v]) => [k, v.toString('base64')]));
    await page.addInitScript(({ patches, driverPy }) => {
      window.__wvnPatches = patches;
      window.__wvnDriverPy = driverPy;
    }, { patches: patchesB64, driverPy: PRECOMPILE_PY });

    await page.goto(`${ORIGIN}/index.html`, { waitUntil: 'domcontentloaded' });
    let timer;
    try {
      await Promise.race([
        donePromise,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('Precompile VM timed out')), 60000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    const raw = await page.evaluate(() => window.FS.readFile('/tmp/_wvn_precompile_result.json', { encoding: 'utf8' }));
    resultJson = JSON.parse(raw);
    await context.close();
  } finally {
    await browser.close();
  }

  console.log('Precompile VM summary:', {
    pycCount: Object.keys(resultJson.pyc).length,
    rpycCount: Object.keys(resultJson.rpyc).length,
    commonTotal: resultJson.commonTotal,
    bytecodeEntries: resultJson.bytecodeEntries,
    skippedPy: resultJson.skippedPy,
    errors: resultJson.errors.slice(0, 10),
  });
  if (resultJson.errors.length > 0) {
    throw Error(`Precompile VM reported ${resultJson.errors.length} error(s): ${JSON.stringify(resultJson.errors.slice(0, 5))}`);
  }

  // Repack renpy.data deterministically
  const newFilesMap = new Map();
  for (const [fn, buf] of baseFilesMap.entries()) {
    newFilesMap.set(fn, Buffer.from(buf));
  }
  for (const [fn, buf] of patchedFiles.entries()) {
    newFilesMap.set(fn, Buffer.from(buf));
  }

  for (const [pycPath, b64] of Object.entries(resultJson.pyc)) {
    const pyPath = pycPath.slice(0, -1);
    newFilesMap.set(pycPath, Buffer.from(b64, 'base64'));
    if (!args.keepPySources) newFilesMap.delete(pyPath);
  }
  for (const [rpycPath, b64] of Object.entries(resultJson.rpyc)) {
    let srcPath = null;
    if (rpycPath.endsWith('.rpymc')) srcPath = rpycPath.slice(0, -1);
    else if (newFilesMap.has(rpycPath.slice(0, -1))) srcPath = rpycPath.slice(0, -1);
    else if (newFilesMap.has(rpycPath.slice(0, -5) + '_ren.py')) srcPath = rpycPath.slice(0, -5) + '_ren.py';
    newFilesMap.set(rpycPath, Buffer.from(b64, 'base64'));
    if (srcPath) newFilesMap.delete(srcPath);
  }
  newFilesMap.set('/renpy/common/cache/bytecode-311.rpyb', Buffer.from(resultJson.bytecode, 'base64'));

  const sortedNames = [...newFilesMap.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const chunks = [];
  const metaFiles = [];
  let offset = 0;
  for (const fn of sortedNames) {
    const buf = newFilesMap.get(fn);
    chunks.push(buf);
    metaFiles.push({ filename: fn, start: offset, end: offset + buf.length });
    offset += buf.length;
  }
  const newData = Buffer.concat(chunks);
  const newMetaJson = JSON.stringify({ files: metaFiles, remote_package_size: offset });
  let newRjs = origRjs.slice(0, lpStart) + newMetaJson + origRjs.slice(lpEnd);
  newRjs = ensureFsCreatePaths(newRjs, sortedNames);

  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, 'renpy-pre.js'), origPreJs);
  fs.writeFileSync(path.join(outputDir, 'renpy.js'), Buffer.from(newRjs, 'utf8'));
  fs.writeFileSync(path.join(outputDir, 'renpy.wasm'), origWasm);
  fs.writeFileSync(path.join(outputDir, 'renpy.data'), newData);

  const fileHashes = {
    'renpy-pre.js': sha256(origPreJs),
    'renpy.js': sha256(Buffer.from(newRjs, 'utf8')),
    'renpy.wasm': sha256(origWasm),
    'renpy.data': sha256(newData),
  };
  const releaseDigest = sha256(Buffer.from(JSON.stringify(fileHashes)));
  const receipt = {
    schema: 1,
    engineReleaseId: 'renpy-' + releaseDigest,
    sourceReleaseId: releaseId,
    inputDataBytes: origData.length,
    outputDataBytes: newData.length,
    inputEntries: origMeta.files.length,
    outputEntries: metaFiles.length,
    pycCompiled: Object.keys(resultJson.pyc).length,
    rpycCompiled: Object.keys(resultJson.rpyc).length,
    bytecodeEntries: resultJson.bytecodeEntries,
    errors: resultJson.errors,
    files: fileHashes,
  };
  fs.writeFileSync(path.join(outputDir, 'precompile-receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
  console.log('Receipt:', JSON.stringify(receipt, null, 2));
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
