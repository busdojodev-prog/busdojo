/**
 * BusDojo で書き出したアプリの起動部（exe の中の main。依存なし）
 *
 * exe の中身（node:sea のアセット）:
 *   manifest.json … { name, title, buildId, dashboard }
 *   app.pack      … Node-RED 一式・フロー・Python（lib/pack.js の形式）
 *
 * ダブルクリックすると:
 *   1. すぐに Edge のアプリ表示（--app）で「準備しています…」の画面を出す（黒いウィンドウは出さない。
 *      exe は書き出しのときに GUI のアプリに書き換えてある）
 *   2. 初回だけ app.pack を %LOCALAPPDATA%\BusDojoApps\<name>-<buildId>\ に展開する
 *   3. Node-RED をエディタ無しで動かし（127.0.0.1 の空いているポート）、画面をダッシュボードに切り替える
 *   4. その画面（Edge のウィンドウ）を閉じると止まる（画面とのつながり＝ダッシュボードの WebSocket と、
 *      準備中の画面の問い合わせが 15 秒途切れたら止める。Edge のプロセスは、ほかの Edge に任せて
 *      すぐ終わることがあるので、それでは判断しない）
 * もう動いているときにダブルクリックしたら、新しく起動せず、動いている方の画面を開く。
 * ログは %LOCALAPPDATA%\BusDojoApps\<name>.log（起動できないときの理由も画面とここに出す）。
 *
 * 開発中の確かめ方（exe にしないで動かす。画面は開かない）:
 *   node launcher/main.js <app.pack> <manifest.json>
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const { Readable } = require('stream');
const Module = require('module');
const { execFile } = require('child_process');

const IS_WIN = process.platform === 'win32';

function log(m) { process.stdout.write(`${m}\n`); }

/* ---------------- 中身を読む ---------------- */

function loadAssets() {
  let sea = null;
  try { sea = require('node:sea'); } catch { sea = null; }
  if (sea && sea.isSea && sea.isSea()) {
    const manifest = JSON.parse(sea.getAsset('manifest.json', 'utf8'));
    const raw = sea.getRawAsset('app.pack'); // ArrayBuffer（コピーしない）
    return { manifest, openPack: () => Readable.from([Buffer.from(raw)]) };
  }
  const [packFile, manifestFile] = process.argv.slice(2);
  if (!packFile || !manifestFile) throw new Error('使い方: node main.js <app.pack> <manifest.json>');
  return { manifest: JSON.parse(fs.readFileSync(manifestFile, 'utf8')), openPack: () => fs.createReadStream(packFile) };
}

/* ---------------- 展開（lib/pack.js の readPack と同じ読み方） ---------------- */

const MAGIC = Buffer.from('BDPK1\n');

function readPack(input, destDir, onProgress) {
  return new Promise((resolve, reject) => {
    const root = path.resolve(destDir);
    const gunzip = zlib.createGunzip();
    const chunks = [];
    let avail = 0;
    const take = (n) => {
      const parts = [];
      let left = n;
      while (left > 0) {
        const c = chunks[0];
        if (c.length <= left) { parts.push(c); chunks.shift(); left -= c.length; } else { parts.push(c.subarray(0, left)); chunks[0] = c.subarray(left); left = 0; }
      }
      avail -= n;
      return parts.length === 1 ? parts[0] : Buffer.concat(parts, n);
    };
    let stage = 'magic';
    let cur = null;
    let need = MAGIC.length;
    let files = 0;
    let done = false;
    const madeDirs = new Set();
    const writeFile = (rel, data) => {
      const abs = path.resolve(root, rel);
      if (!abs.startsWith(root + path.sep)) throw new Error(`パックのパスが外に出ます: ${rel}`);
      const dir = path.dirname(abs);
      if (!madeDirs.has(dir)) { fs.mkdirSync(dir, { recursive: true }); madeDirs.add(dir); }
      fs.writeFileSync(abs, data);
    };
    const step = () => {
      while (avail >= need) {
        const chunk = take(need);
        if (stage === 'magic') {
          if (!chunk.equals(MAGIC)) throw new Error('アプリの中身が壊れています');
          stage = 'len'; need = 4;
        } else if (stage === 'len') {
          need = chunk.readUInt32LE(0); stage = 'head';
        } else if (stage === 'head') {
          const h = JSON.parse(chunk.toString('utf8'));
          if (h.end) { done = true; resolve({ files }); return; }
          cur = h; need = h.s; stage = 'data';
          if (need === 0) { writeFile(cur.p, Buffer.alloc(0)); files += 1; stage = 'len'; need = 4; }
        } else {
          writeFile(cur.p, chunk);
          files += 1;
          if (onProgress && files % 1000 === 0) onProgress(files);
          stage = 'len'; need = 4;
        }
      }
    };
    gunzip.on('data', (d) => {
      if (done) return;
      chunks.push(d);
      avail += d.length;
      try { step(); } catch (e) { done = true; gunzip.destroy(); reject(e); }
    });
    gunzip.on('end', () => { if (!done) reject(new Error('アプリの中身が途中で切れています')); });
    gunzip.on('error', (e) => { if (!done) { done = true; reject(e); } });
    input.pipe(gunzip);
  });
}

function safe(s) { return String(s || 'app').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 60) || 'app'; }

const BASE = IS_WIN
  ? path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'BusDojoApps')
  : path.join(os.homedir(), '.local', 'share', 'BusDojoApps');

async function ensureExtracted(manifest, openPack) {
  const dir = path.join(BASE, `${safe(manifest.name)}-${safe(manifest.buildId)}`);
  if (fs.existsSync(path.join(dir, '.ready'))) return dir;
  log('初回の準備をしています（中身を展開します）…');
  // 途中で止まった展開の残り（.tmp-<pid>）を片付ける
  for (const f of fs.readdirSync(BASE)) {
    if (f.startsWith(`${safe(manifest.name)}-`) && /\.tmp-\d+$/.test(f)) {
      try { fs.rmSync(path.join(BASE, f), { recursive: true, force: true }); } catch {}
    }
  }
  const tmp = `${dir}.tmp-${process.pid}`;
  const t0 = Date.now();
  const r = await readPack(openPack(), tmp, (n) => { state.phase = `初回の準備をしています（${n} ファイル）…`; });
  fs.writeFileSync(path.join(tmp, '.ready'), new Date().toISOString());
  fs.rmSync(dir, { recursive: true, force: true });
  fs.renameSync(tmp, dir);
  log(`準備ができました（${r.files} ファイル、${((Date.now() - t0) / 1000).toFixed(1)} 秒）`);
  // 古い版の展開先を片付ける（同じアプリの別の buildId）
  for (const f of fs.readdirSync(BASE)) {
    if (f.startsWith(`${safe(manifest.name)}-`) && /^\d{8}-\d{6}/.test(f.slice(safe(manifest.name).length + 1)) && path.join(BASE, f) !== dir) {
      try { fs.rmSync(path.join(BASE, f), { recursive: true, force: true }); } catch {}
    }
  }
  return dir;
}

/**
 * Edge が「英語のページを翻訳しますか？」と聞かないようにする。ダッシュボードの HTML が lang="en" なので、
 * 日本語の Windows では毎回出る（--disable-features=Translate は今の Edge では効かなかった。2026-12-22）
 */
function noTranslate(appDir) {
  const f = path.join(appDir, 'node_modules', '@flowfuse', 'node-red-dashboard', 'dist', 'index.html');
  try {
    const s = fs.readFileSync(f, 'utf8');
    if (s.includes('notranslate')) return;
    const t = s.replace(/<html([^>]*)>/i, '<html$1 translate="no">')
      .replace(/<head>/i, '<head>\n    <meta name="google" content="notranslate">');
    if (t !== s) fs.writeFileSync(f, t);
  } catch (e) { log(`翻訳の案内を止められません: ${e.message}`); }
}

/* ---------------- ログ（GUI のアプリなので、画面の代わりにファイルへ） ---------------- */

function startLogFile(name) {
  fs.mkdirSync(BASE, { recursive: true });
  const file = path.join(BASE, `${safe(name)}.log`);
  try { if (fs.statSync(file).size > 5e6) fs.renameSync(file, `${file}.old`); } catch {}
  const fd = fs.openSync(file, 'a');
  const tee = (orig) => (chunk, enc, cb) => {
    try { fs.writeSync(fd, typeof chunk === 'string' ? chunk : Buffer.from(chunk)); } catch {}
    return orig(chunk, enc, cb);
  };
  process.stdout.write = tee(process.stdout.write.bind(process.stdout));
  process.stderr.write = tee(process.stderr.write.bind(process.stderr));
  log(`---- ${new Date().toISOString()} 起動（pid ${process.pid}）`);
  return file;
}

/* ---------------- 二重起動の確認 ---------------- */

function lockFile(name) { return path.join(BASE, `${safe(name)}.lock`); }

/** url が 200 を返すまで待つ（返したら true、timeoutMs を過ぎたら false） */
async function waitForPage(url, timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const code = await new Promise((resolve) => {
      const rq = http.get(url, (rs) => { rs.resume(); resolve(rs.statusCode); });
      rq.on('error', () => resolve(0));
      rq.setTimeout(3000, () => { rq.destroy(); resolve(0); });
    });
    if (code === 200) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

function alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

/** もう動いていれば、その URL を返す */
async function runningInstance(name) {
  let lock;
  try { lock = JSON.parse(fs.readFileSync(lockFile(name), 'utf8')); } catch { return null; }
  if (!lock || !lock.pid || !lock.port || lock.pid === process.pid || !alive(lock.pid)) return null;
  try {
    const r = await fetch(`http://127.0.0.1:${lock.port}/__busdojo/state`, { signal: AbortSignal.timeout(1500) });
    const s = await r.json();
    if (s && s.app === name) return `http://127.0.0.1:${lock.port}/`;
  } catch {}
  return null;
}

/* ---------------- 画面（Edge のアプリ表示） ---------------- */

function findEdge() {
  const cands = [
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ];
  return cands.find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } }) || null;
}

/**
 * アプリ用の画面を開く。戻り値は Edge のプロセス（閉じたら止めるのに使う）。Edge が無ければ普通のブラウザで開く
 */
function openWindow(url, name) {
  if (!IS_WIN) { log(`画面: ${url}`); return null; }
  const edge = findEdge();
  if (!edge) {
    log('Edge が見つからないので、ふだんのブラウザで開きます');
    execFile('cmd.exe', ['/c', 'start', '""', url], { windowsHide: true }, () => {});
    return null;
  }
  // このアプリ専用のプロファイル。ほかの Edge のウィンドウと混ざらず、閉じたらプロセスが終わる
  const profile = path.join(BASE, `${safe(name)}-window`);
  // 0.1.2 までの置き場所。Edge が Windows のアカウントで自動サインインし、パスワードや拡張機能まで同期していたので消す
  try { fs.rmSync(path.join(BASE, `${safe(name)}-edge`), { recursive: true, force: true }); } catch {}
  const child = require('child_process').spawn(edge, [
    `--app=${url}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    // 新しいプロファイルでも、サインイン・同期・拡張機能を始めさせない（案内や拡張機能の画面が割り込むため）。
    // --disable-features は最後の 1 つしか効かないので、まとめて書く
    '--disable-sync', '--disable-extensions', '--disable-features=msImplicitSignin,msEdgeStartupBoost',
    '--disable-background-mode', '--window-size=1280,860',
  ], { windowsHide: false, stdio: 'ignore', detached: false });
  child.on('error', (e) => log(`Edge を開けません: ${e.message}`));
  return child;
}

/* ---------------- 起動中・失敗の画面（Node-RED が動くまで、ここで答える） ---------------- */

const state = { app: '', title: '', phase: '起動しています…', ready: false, error: null, notice: null, dashboard: '/dashboard' };
let skipNotice = false; // 「このまま開く」が押された

function loadingPage() {
  return `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><title>${state.title.replace(/</g, '&lt;')}</title>
<style>body{margin:0;font-family:"Segoe UI","Yu Gothic UI",sans-serif;background:#f6f7f9;color:#222;display:flex;align-items:center;justify-content:center;height:100vh}
.box{max-width:560px;padding:32px;text-align:center}.t{font-size:20px;margin-bottom:14px}.p{color:#555}.e{color:#b00020;white-space:pre-wrap;text-align:left;font-size:13px;margin-top:16px;background:#fff;border:1px solid #f0c0c0;padding:12px;border-radius:6px}
.n{white-space:pre-wrap;text-align:left;font-size:14px;line-height:1.7;margin-top:16px;background:#fff8e6;border:1px solid #f0d48a;padding:14px;border-radius:6px}.n button{display:block;margin:12px 0 0 auto;padding:6px 12px;font-size:13px}
.spin{width:28px;height:28px;border:3px solid #cfd6df;border-top-color:#0d74ce;border-radius:50%;margin:0 auto 18px;animation:s 1s linear infinite}@keyframes s{to{transform:rotate(360deg)}}</style></head>
<body><div class="box"><div class="spin" id="spin"></div><div class="t" id="t"></div><div class="p" id="p">起動しています…</div><div class="n" id="n" hidden><span id="nt"></span><button id="nb">このまま開く</button></div><div class="e" id="e" hidden></div></div>
<script>
document.getElementById('t').textContent = ${JSON.stringify(state.title)};
document.getElementById('nb').onclick = () => fetch('/__busdojo/continue', { method: 'POST' });
async function poll(){
  try{
    const s = await (await fetch('/__busdojo/state',{cache:'no-store'})).json();
    if (s.ready) { location.replace(s.dashboard); return; }
    document.getElementById('p').textContent = s.phase;
    document.getElementById('n').hidden = !s.notice;
    document.getElementById('nt').textContent = s.notice || '';
    if (s.error) { const e = document.getElementById('e'); e.hidden = false; e.textContent = s.error; document.getElementById('spin').hidden = true; return; }
  }catch(e){}
  setTimeout(poll, 500);
}
poll();
</script></body></html>`;
}

function stateJson(res) {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(state));
}

/* ---------------- BusDojo が動いていないか（NUCLEO・USB-CAN の取り合い） ---------------- */

/** 入っているフローが NUCLEO か USB-CAN を使うか */
function usesHardware(appDir) {
  try {
    const flows = JSON.parse(fs.readFileSync(path.join(appDir, 'flows.json'), 'utf8'));
    return flows.some((n) => /^busdojo-nucleo-/.test(n.type) || (n.type === 'busdojo-can-bus' && n.iface === 'gs_usb'));
  } catch { return false; }
}

/** この PC で BusDojo（start.cmd）が動いているか */
async function busDojoRunning() {
  const p = Number(process.env.BUSDOJO_NR_PORT) || 1880;
  try {
    const r = await fetch(`http://127.0.0.1:${p}/api/version`, { signal: AbortSignal.timeout(1000) });
    const j = await r.json();
    return !!j && j.app === 'busdojo';
  } catch { return false; }
}

/** BusDojo が動いていたら、閉じてもらうまで待つ（画面の「このまま開く」でも進む） */
async function waitBusDojoClosed() {
  if (!(await busDojoRunning())) return;
  log('BusDojo が動いています。NUCLEO・USB-CAN を取り合うので、閉じるのを待ちます');
  state.phase = '';
  state.notice = 'BusDojo（start.cmd の画面）が動いています。\nNUCLEO と USB-CAN は同時に使えないので、BusDojo を閉じてください。閉じると自動で始まります。';
  while (!skipNotice && (await busDojoRunning())) await new Promise((r) => setTimeout(r, 700));
  state.notice = null;
  if (skipNotice) { log('BusDojo が動いたまま開きます（画面で選ばれた）'); return; }
  state.phase = 'BusDojo が閉じました。始めます…';
  await new Promise((r) => setTimeout(r, 2000)); // COM ポートが空くまで少し待つ
}

/* ---------------- 本体 ---------------- */

async function main() {
  // exe の中で、引数つきで起動されたとき（何かが「node <スクリプト>」のつもりでこの exe を起動した）は、
  // アプリを起動しないで終わる。ダブルクリックでは引数は付かない
  try {
    const sea = require('node:sea');
    if (sea.isSea && sea.isSea() && process.argv.length > 2) process.exit(1);
  } catch {}
  const { manifest, openPack } = loadAssets();
  Object.assign(state, { app: manifest.name, title: manifest.title || manifest.name, dashboard: manifest.dashboard || '/dashboard' });
  const logFile = startLogFile(manifest.name);

  // もう動いていれば、その画面を開くだけ
  const other = await runningInstance(manifest.name);
  if (other) {
    log(`もう動いています（${other}）。その画面を開きます`);
    openWindow(other, manifest.name);
    setTimeout(() => process.exit(0), 3000);
    return;
  }

  // 先にサーバーを立て、画面を開く（Node-RED が動くまでは「準備しています…」を返す）
  let nodeRedApp = null;
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/__busdojo/state')) return stateJson(res);
    if (req.method === 'POST' && req.url === '/__busdojo/continue') { skipNotice = true; return stateJson(res); }
    if (nodeRedApp) return nodeRedApp(req, res);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(loadingPage());
  });
  const port = Number(process.env.BUSDOJO_APP_PORT) || 0;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  const base = `http://127.0.0.1:${server.address().port}/`;
  fs.writeFileSync(lockFile(manifest.name), JSON.stringify({ pid: process.pid, port: server.address().port }));
  log(`画面: ${base}`);

  let RED = null;
  let stopping = false;
  const stop = (why) => {
    if (stopping) return;
    stopping = true;
    log(`止めています（${why}）…`);
    try { fs.unlinkSync(lockFile(manifest.name)); } catch {}
    Promise.resolve(RED && RED.stop()).catch(() => {}).finally(() => { server.close(); process.exit(0); });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));

  // 画面を閉じたら止める：画面とのつながり（WebSocket と問い合わせ）が 15 秒途切れたら止める
  let lastSeen = 0;
  let sockets = 0;
  server.on('request', () => { lastSeen = Date.now(); });
  server.on('upgrade', (rq, socket) => {
    sockets += 1;
    lastSeen = Date.now();
    socket.once('close', () => { sockets -= 1; lastSeen = Date.now(); });
  });
  const startedAt = Date.now();
  const win = openWindow(base, manifest.name);
  if (IS_WIN || process.env.BUSDOJO_APP_WATCH === '1') {
    setInterval(() => {
      const now = Date.now();
      if (!lastSeen && now - startedAt > 120000) stop('画面が開かれなかった（2 分）');
      else if (lastSeen && sockets === 0 && now - lastSeen > 15000) stop('画面を閉じた');
    }, 2000).unref();
  }

  try {
    state.phase = '初回の準備をしています（中身を展開します）…';
    const dir = await ensureExtracted(manifest, openPack);
    const appDir = path.join(dir, 'app');
    noTranslate(appDir);
    if (usesHardware(appDir)) await waitBusDojoClosed();
    state.phase = 'Node-RED を起動しています…';

    // USB-CAN 用の Python（同梱していれば使う）
    const py = path.join(dir, 'python', IS_WIN ? 'python.exe' : 'bin/python3');
    if (fs.existsSync(py)) process.env.BUSDOJO_PYTHON = py;

    // file ノードの保存先：ドキュメント\BusDojo\<アプリ名>
    const dataDir = path.join(os.homedir(), 'Documents', 'BusDojo', safe(manifest.name));
    fs.mkdirSync(dataDir, { recursive: true });
    // 自由配置パネル：画面で保存した配置はドキュメントの側に置く（無ければ exe に入れた配置を使う）
    process.env.BUSDOJO_PANEL_DIR = path.join(dataDir, 'panels');
    process.env.BUSDOJO_PANEL_EDIT = manifest.panelEdit === false ? '0' : '1';
    // exe はいつも通信する（BusDojo の「シミュレーション」ボタンは無いので、始めから ON）
    process.env.BUSDOJO_SIM = '1';

    const req = Module.createRequire(path.join(appDir, 'package.json'));
    const express = req('express');
    RED = req('node-red');

    const app = express();
    const settings = {
      userDir: appDir,
      // 絶対パスで渡す。'flows.json' だけだと、Node-RED は先に「起動した場所」の flows.json を探すので、
      // BusDojo のフォルダなどから起動したとき、exe に入れたフローではない方を読んでしまう
      flowFile: path.join(appDir, 'flows.json'),
      credentialSecret: false,
      httpAdminRoot: false, // エディタと管理 API は出さない
      httpNodeRoot: '/',
      disableEditor: true,
      fileWorkingDirectory: dataDir,
      functionExternalModules: false,
      functionGlobalContext: {},
      logging: { console: { level: 'info', metrics: false, audit: false } },
      // palette.editable: false … Node-RED が起動時に `process.execPath npm-cli.js -v` を走らせない。
      // exe の中では process.execPath はこの exe 自身なので、走らせるとアプリがもう 1 つ起動してしまう
      editorTheme: { projects: { enabled: false }, palette: { editable: false } },
      telemetry: { enabled: false },
      diagnostics: { enabled: false, ui: false },
      runtimeState: { enabled: false, ui: false },
    };
    app.get('/', (rq, rs) => rs.redirect(state.dashboard));
    RED.init(server, settings);
    app.use(settings.httpNodeRoot, RED.httpNode);
    await RED.start();
    nodeRedApp = app;
    // RED.start() が終わっても、ダッシュボードはフローの起動（その後）でできる。
    // 開いたら「Cannot GET」にならないよう、ダッシュボードが実際に返事をするまで待ってから画面を切り替える
    state.phase = 'ダッシュボードを準備しています…';
    const dashUrl = `${base}${state.dashboard.replace(/^\//, '')}`;
    if (!(await waitForPage(dashUrl, 60000))) log(`ダッシュボードが 60 秒たっても返事をしません（${dashUrl}）。そのまま開きます`);
    state.ready = true;
    state.phase = '動いています';
    log(`動いています: ${base}${state.dashboard.replace(/^\//, '')}（保存先: ${dataDir}、ログ: ${logFile}）`);
  } catch (e) {
    state.error = `起動できませんでした。\n${e && e.message ? e.message : e}\n\nログ: ${logFile}`;
    state.phase = '起動できませんでした';
    log(`起動できませんでした: ${e && e.stack ? e.stack : e}`);
    if (!win) process.exitCode = 1; // 画面があれば、閉じられるまで理由を出し続ける
  }
}

main().catch((e) => {
  log(`起動できませんでした: ${e && e.stack ? e.stack : e}`);
  process.exit(1);
});
