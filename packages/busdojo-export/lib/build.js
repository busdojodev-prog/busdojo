/**
 * Node-RED のフローを単体の exe に書き出す
 *
 *   1. 選んだタブのフローを取り出す（lib/flows.js）
 *   2. Node-RED 一式（このフォルダの node_modules。BusDojo の自作ノードを含む）・フロー・Python を 1 つのパックに
 *   3. 起動部（launcher/main.js）とパックを、Node の単体 exe（SEA）に入れる
 *
 * 作業用フォルダは %LOCALAPPDATA%\BusDojo\export\<日時>\。できた exe は その中の out\<名前>.exe。
 * Python（USB-CAN 用）は %LOCALAPPDATA%\BusDojo\export-cache\python-3.12 に一度だけ用意して使い回す。
 *
 * node --build-sea の流儀（実測。Node 26.13.1）:
 *   - 設定のパスは絶対パスを / 区切りで書く
 *   - exe のパスに日本語を入れない（UNESCAPED_CHARS で止まる）
 *   - 出力は、この Node（process.execPath）の写しに書き込む
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { writePack } = require('./pack');
const { selectFlows } = require('./flows');

const IS_WIN = process.platform === 'win32';
const POWERSHELL = IS_WIN
  ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  : 'pwsh';
const PY_VERSION = '3.12.10';
const PY_URL = `https://www.python.org/ftp/python/${PY_VERSION}/python-${PY_VERSION}-embed-amd64.zip`;
const PY_PACKAGES = ['python-can[gs_usb]', 'libusb-package'];
// exe に入れないもの
const SKIP_MODULES = new Set(['node-red-contrib-busdojo-export']);
const SKIP_FILE = /\.(map|md|markdown|ts|tsbuildinfo)$/i;

function localAppData() { return process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'); }

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** exe・フォルダの名前に使える英数字だけの名前 */
function asciiName(s) {
  const a = String(s || '').replace(/[^A-Za-z0-9._-]/g, '').replace(/^[.]+/, '').slice(0, 40);
  return a || 'busdojo-app';
}

function run(cmd, args, { cwd, timeoutMs = 600000, say } = {}) {
  return new Promise((resolve) => {
    let out = '';
    let child;
    try {
      child = spawn(cmd, args, { cwd, windowsHide: true });
    } catch (e) {
      resolve({ code: -1, out: e.message });
      return;
    }
    const t = setTimeout(() => { try { child.kill(); } catch {} }, timeoutMs);
    const onData = (d) => {
      out += d;
      if (say) String(d).split(/\r?\n/).filter((l) => l.trim()).slice(-2).forEach((l) => say(`  ${l.trim().slice(0, 200)}`));
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (e) => { clearTimeout(t); resolve({ code: -1, out: out + e.message }); });
    child.on('exit', (code) => { clearTimeout(t); resolve({ code, out }); });
  });
}

/* ---------------- 集めるもの ---------------- */

/** node_modules の中身を集める（BusDojo の自作ノードはリンクの先を入れる） */
function collectModules(nodeModules) {
  const out = [];
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      const r = `${rel}/${e.name}`;
      if (e.name === '.bin' || e.name === '.package-lock.json') continue;
      if (rel === 'app/node_modules' && SKIP_MODULES.has(e.name)) continue;
      let st;
      try { st = fs.statSync(abs); } catch { continue; } // リンク切れは飛ばす
      if (st.isDirectory()) {
        // リンク（file: の自作ノード）は実体をたどる。ただし その中の node_modules は入れない
        if (e.isSymbolicLink()) walkLinked(fs.realpathSync(abs), r);
        else walk(abs, r);
      } else if (st.isFile() && !SKIP_FILE.test(e.name)) {
        out.push({ rel: r, abs });
      }
    }
  };
  const walkLinked = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const abs = path.join(dir, e.name);
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) walkLinked(abs, r);
      else if (e.isFile()) out.push({ rel: r, abs });
    }
  };
  walk(nodeModules, 'app/node_modules');
  return out;
}

function collectDir(dir, rel) {
  const out = [];
  const walk = (d, r) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) walk(abs, `${r}/${e.name}`);
      else if (e.isFile()) out.push({ rel: `${r}/${e.name}`, abs });
    }
  };
  walk(dir, rel);
  return out;
}

/* ---------------- Python（USB-CAN 用） ---------------- */

async function preparePython({ findPython, say }) {
  if (!IS_WIN) { say('Python の同梱は Windows だけ（とばします）'); return null; }
  const dir = path.join(localAppData(), 'BusDojo', 'export-cache', `python-${PY_VERSION}`);
  if (fs.existsSync(path.join(dir, '.ready'))) { say(`Python ${PY_VERSION}：用意済みのものを使います`); return dir; }
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });

  say(`Python ${PY_VERSION}（組み込み用）を python.org から取ってきます…`);
  const zip = path.join(dir, '..', `python-${PY_VERSION}-embed-amd64.zip`);
  const res = await fetch(PY_URL);
  if (!res.ok) throw new Error(`Python を取ってこられません（${res.status} ${PY_URL}）`);
  fs.writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
  const x = await run(POWERSHELL, ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${dir}' -Force`]);
  if (x.code !== 0) throw new Error(`Python を展開できません: ${x.out.slice(0, 300)}`);

  // 組み込み用の Python は ._pth で読む場所が決まっている。site-packages を足す
  const pth = fs.readdirSync(dir).find((f) => /^python\d+\._pth$/.test(f));
  if (pth) fs.appendFileSync(path.join(dir, pth), '\r\nLib\\site-packages\r\n');

  say(`USB-CAN 用のパッケージ（${PY_PACKAGES.join(' ')}）を入れます…`);
  const devPy = findPython();
  const target = path.join(dir, 'Lib', 'site-packages');
  const pip = await run(devPy, ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-warn-script-location',
    '--target', target, '--only-binary=:all:', '--platform', 'win_amd64', '--python-version', '3.12', '--implementation', 'cp',
    ...PY_PACKAGES], { say });
  if (pip.code !== 0) throw new Error(`パッケージを入れられません（${devPy} -m pip）: ${pip.out.slice(-400)}`);

  const check = await run(path.join(dir, 'python.exe'), ['-c', 'import can, usb, libusb_package, gs_usb; print("ok")']);
  if (!/ok/.test(check.out)) throw new Error(`同梱する Python で python-can が読めません: ${check.out.slice(0, 300)}`);
  fs.writeFileSync(path.join(dir, '.ready'), new Date().toISOString());
  say('Python の用意ができました');
  return dir;
}

/* ---------------- exe を「ウィンドウのアプリ」にする ---------------- */

/**
 * PE ヘッダのサブシステムを CONSOLE(3) から WINDOWS_GUI(2) に書き換える（黒いウィンドウを出さない）。
 * Node は、コンソールが無いときの stdout / stderr を捨てる流れにするので、そのまま動く（ログは起動部がファイルに書く）。
 */
function setGuiSubsystem(exePath) {
  const fd = fs.openSync(exePath, 'r+');
  try {
    const head = Buffer.alloc(4096);
    fs.readSync(fd, head, 0, head.length, 0);
    if (head.toString('latin1', 0, 2) !== 'MZ') throw new Error('exe ではありません（MZ が無い）');
    const pe = head.readUInt32LE(0x3C);
    if (head.toString('latin1', pe, pe + 4) !== 'PE\0\0') throw new Error('PE ヘッダが見つかりません');
    const opt = pe + 24;
    const magic = head.readUInt16LE(opt);
    if (magic !== 0x20B && magic !== 0x10B) throw new Error(`知らない形式の exe です（0x${magic.toString(16)}）`);
    const at = opt + 68; // Subsystem（PE32 / PE32+ とも同じ位置）
    const now = head.readUInt16LE(at);
    if (now !== 3 && now !== 2) throw new Error(`サブシステムが想定外です（${now}）`);
    const b = Buffer.alloc(2);
    b.writeUInt16LE(2, 0);
    fs.writeSync(fd, b, 0, 2, at);
    return now;
  } finally {
    fs.closeSync(fd);
  }
}

/* ---------------- 書き出し ---------------- */

/**
 * @param {object} o
 * @param {string} o.root        BusDojo のフォルダ（node_modules・flows.json があるところ）
 * @param {object[]} o.flows     今のフロー
 * @param {string[]} o.tabIds    書き出すタブ
 * @param {string} o.name        exe の名前（英数字）
 * @param {string} o.title       アプリの表示名（日本語可）
 * @param {() => string} o.findPython
 * @param {(m: string) => void} o.say
 * @param {boolean} [o.panelEdit] 自由配置パネルを exe の画面で編集・保存できるようにする（既定 true）
 * @param {boolean} [o.skipSea]  exe にしない（パックと起動部だけ。確かめる用）
 */
async function buildApp(o) {
  const say = o.say || (() => {});
  const t0 = Date.now();
  const name = asciiName(o.name);
  const sel = selectFlows(o.flows, o.tabIds);
  say(`書き出すタブ: ${sel.tabs.map((t) => t.label).join('、')}（${sel.flows.length} ノード）`);

  const dir = path.join(localAppData(), 'BusDojo', 'export', `${stamp()}-${name}`);
  fs.mkdirSync(path.join(dir, 'out'), { recursive: true });
  say(`作業用フォルダ: ${dir}`);

  // Python（失敗しても書き出しは続ける。USB-CAN だけ使えなくなる）
  let pyDir = null;
  const usesUsbCan = sel.flows.some((n) => n.type === 'busdojo-can-bus' && n.iface === 'gs_usb');
  if (usesUsbCan) {
    try { pyDir = await preparePython({ findPython: o.findPython, say }); } catch (e) { say(`⚠ ${e.message}`); say('⚠ Python なしで続けます（この exe では USB-CAN が使えません）'); }
  } else {
    say('USB-CAN を使っていないので、Python は入れません');
  }

  // パック
  const buildId = `${stamp()}`;
  const appPkg = {
    name, version: '1.0.0', private: true, description: o.title || name,
    dependencies: Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(path.join(o.root, 'package.json'), 'utf8')).dependencies || {})
      .filter(([k]) => !SKIP_MODULES.has(k))),
  };
  // 自由配置パネルの配置（panels/<ノードの id>.json）。exe では最初の配置になる
  const panelEntries = [];
  for (const n of sel.flows.filter((x) => x.type === 'busdojo-panel')) {
    const f = path.join(o.root, 'panels', `${n.id}.json`);
    if (fs.existsSync(f)) panelEntries.push({ rel: `app/panels/${n.id}.json`, data: fs.readFileSync(f) });
  }
  if (panelEntries.length) say(`自由配置パネルの配置: ${panelEntries.length} 個`);
  const entries = [
    { rel: 'app/package.json', data: JSON.stringify(appPkg, null, 2) },
    { rel: 'app/flows.json', data: JSON.stringify(sel.flows, null, 2) },
    ...panelEntries,
    ...collectModules(path.join(o.root, 'node_modules')),
    ...(pyDir ? collectDir(pyDir, 'python').filter((e) => !e.rel.endsWith('/.ready')) : []),
  ];
  say(`パックを作ります（${entries.length} ファイル）…`);
  const packFile = path.join(dir, 'app.pack');
  const p = await writePack(packFile, entries, { level: 6, onProgress: ({ files }) => { if (files % 4000 === 0) say(`  ${files} ファイル…`); } });
  say(`パック: ${p.files} ファイル、${(p.bytes / 1e6).toFixed(0)} MB → ${(p.packed / 1e6).toFixed(0)} MB`);

  const manifest = { name, title: o.title || name, buildId, dashboard: sel.dashboard || '/dashboard', tabs: sel.tabs.map((t) => t.label), python: !!pyDir, panelEdit: o.panelEdit !== false };
  const manifestFile = path.join(dir, 'manifest.json');
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
  const mainFile = path.join(dir, 'main.js');
  fs.copyFileSync(path.join(__dirname, '..', 'launcher', 'main.js'), mainFile);

  if (o.skipSea) return { dir, packFile, manifestFile, mainFile, manifest };

  // exe（SEA）
  say('exe を作ります（node --build-sea）…');
  const exePath = path.join(dir, 'out', `${name}.exe`);
  fs.copyFileSync(process.execPath, exePath);
  const fwd = (f) => f.split(path.sep).join('/');
  const seaConf = {
    main: fwd(mainFile),
    output: fwd(exePath),
    disableExperimentalSEAWarning: true,
    useCodeCache: false,
    assets: { 'manifest.json': fwd(manifestFile), 'app.pack': fwd(packFile) },
  };
  const confFile = path.join(dir, 'sea-config.json');
  fs.writeFileSync(confFile, JSON.stringify(seaConf, null, 2));
  const b = await run(process.execPath, ['--build-sea', confFile], { cwd: dir, timeoutMs: 600000 });
  if (b.code !== 0) throw new Error(`exe を作れませんでした（node ${process.version} --build-sea）: ${b.out.trim().slice(0, 400)}`);
  const was = setGuiSubsystem(exePath);
  say(was === 3 ? '黒いウィンドウを出さないアプリにしました' : 'もともとウィンドウのアプリでした');
  const size = fs.statSync(exePath).size;
  say(`できました: ${name}.exe（${(size / 1e6).toFixed(0)} MB、${((Date.now() - t0) / 1000).toFixed(0)} 秒）`);
  return { dir, exePath, fileName: `${name}.exe`, bytes: size, manifest };
}

module.exports = { buildApp, asciiName, setGuiSubsystem };
