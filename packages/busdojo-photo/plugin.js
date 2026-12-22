/**
 * BusDojo 写真タブのサーバー側（Node-RED のプラグイン）
 *
 *   - USB の検出         scan.ps1 を常駐させ、1.5 秒ごとのスナップショットを持つ
 *   - NUCLEO の状態      serial.ps1 で COM を読み、ハートビート（tick 行）を lib/serial-parse.js で読む
 *                        NUCLEO は電源投入時は monitor で起動するので、見えたら env bench / can join / wire test を送る
 *   - ファーム書き込み    firmware/build.ps1 -Flash
 *   - 写真の枠の保存      public/boards/<id>-photo.json
 *   - NUCLEO の CAN      受信（can rx 行）と送信（can send 命令。ファーム 0.4.0 以降）を、
 *                        Node-RED の nucleo in / nucleo out ノードに渡す（global の busdojo.nucleo）
 *   - 確認フレーム        写真タブが見えている間だけ USB-CAN を握り、0x5BD を約 1 秒ごとに送る。
 *                        NUCLEO の「can rx」に同じ ID が来たら「届いた」。Node-RED の USB-CAN ノードは
 *                        その間止まり、「写真タブが USB-CAN を使用中」と出る（../busdojo-nodes/usbcan.js）
 *
 * HTTP（画面と同じ口。public/*.js がそのまま呼ぶ）:
 *   GET  /api/devices          { snapshot, lastScanAgeMs }
 *   GET  /api/firmware         NUCLEO の状態
 *   GET  /api/firmware/flash   書き込みの進み具合
 *   POST /api/firmware/flash   { confirm: true } で書き込み開始。
 *                              配布用のファーム（firmware/release/latest.json）があれば、NUCLEO の USB ドライブ（D: など）に
 *                              コピーして書き込む（ST-LINK の機能。道具は要らない）。無ければ firmware/build.ps1 -Flash（toolchain が要る）
 *   POST /api/boards/save      写真の枠を保存
 *   POST /api/usbcan/photo     { hold: true|false } 写真タブが見えている間、2 秒ごとに hold:true を送る
 *   GET  /api/version          BusDojo の版 { version, firmware }（BusDojo の package.json と、配布用のファームの版）
 *   GET  /api/sim              シミュレーション（Node-RED の CAN の通信）中か { on, since }
 *   POST /api/sim              { on: true|false } シミュレーションを始める・止める
 *
 * PowerShell を使うので、動くのは Windows だけ（ほかの OS では空のスナップショットを返す）。
 */
'use strict';

const fs = require('fs');
const { EventEmitter } = require('events');
const path = require('path');
const { spawn } = require('child_process');
const serialParse = require('./lib/serial-parse');
// BusDojo の自作ノード。開発中は packages/ の隣、書き出した exe では node_modules の中にある
function nodesModule(name) {
  try { return require(`node-red-contrib-busdojo/${name}`); } catch { return require(`../busdojo-nodes/${name}`); }
}
const { broker } = nodesModule('usbcan');
const { BridgeBus, findPython } = nodesModule('can');
const { sim } = nodesModule('sim');

const ROOT = path.join(__dirname, '..', '..');
const PUBLIC_DIR = path.join(__dirname, 'public');
const IS_WIN = process.platform === 'win32';
const POWERSHELL = IS_WIN
  ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  : 'powershell.exe';
const RESTART_MS = 3000;
const RELEASE_DIR = path.join(ROOT, 'firmware', 'release'); // 配布用のファーム（latest.json と .bin）
const FW_SILENT_MS = 10000; // シリアルを開いてからこれだけ版が来なければ「BusDojo のファームが入っていない」

/** 配布用のファーム { version, file, path, board } （無ければ null。書き出した exe には入っていない） */
function bundledFirmware() {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(RELEASE_DIR, 'latest.json'), 'utf8'));
    const file = path.join(RELEASE_DIR, path.basename(String(m.file || '')));
    if (!m.version || !fs.existsSync(file)) return null;
    return { version: String(m.version), file: path.basename(file), path: file, board: m.board || null, sha256: m.sha256 || null };
  } catch { return null; }
}

/** "BusDojo fw 0.4.0" や "0.3.7" を比べる（a < b なら負） */
function cmpVersion(a, b) {
  const p = (v) => (/(\d+)\.(\d+)\.(\d+)/.exec(String(v || '')) || [0, 0, 0, 0]).slice(1, 4).map(Number);
  const x = p(a); const y = p(b);
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}
const PROBE_ID = 0x5BD; // 「BD」（BusDojo）
const PROBE_WAIT_MS = 600; // 送ってから NUCLEO の受信を待つ時間
const HOLD_TIMEOUT_MS = 6000; // 写真タブからの合図がこれだけ来なければ手放す

/** NUCLEO の CAN の口（nucleo in / nucleo out ノードが使う。プロセスに 1 つ） */
const NUCLEO_KEY = Symbol.for('busdojo.nucleo');
if (!global[NUCLEO_KEY]) {
  const hub = new EventEmitter();
  hub.setMaxListeners(0);
  hub.send = () => { throw new Error('NUCLEO の準備ができていません'); };
  hub.status = () => ({ opened: false });
  global[NUCLEO_KEY] = hub;
}
const nucleo = global[NUCLEO_KEY];

module.exports = function (RED) {
  const log = (m) => RED.log.info(`[busdojo-photo] ${m}`);
  const warn = (m) => RED.log.warn(`[busdojo-photo] ${m}`);
  const children = new Set();
  let stopping = false;

  function run(args, opts = {}) {
    const child = spawn(POWERSHELL, ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...args], { windowsHide: true, ...opts });
    children.add(child);
    child.on('exit', () => children.delete(child));
    child.on('error', () => children.delete(child));
    return child;
  }

  function lines(stream, onLine) {
    let buf = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) onLine(line);
      }
    });
  }

  /* ---------------- USB の検出 ---------------- */

  const scan = { snapshot: null, at: 0, error: null };

  function startScanner() {
    if (stopping || !IS_WIN) return;
    const ps = run(['-File', path.join(__dirname, 'scan.ps1')]);
    lines(ps.stdout, (line) => {
      let snap;
      try { snap = JSON.parse(line); } catch { return; }
      if (snap.error) { scan.error = snap.error; return; }
      scan.snapshot = snap;
      scan.at = Date.now();
      scan.error = null;
      followBoardCom();
    });
    ps.stderr.on('data', () => {});
    ps.on('error', (e) => { scan.error = e.message; });
    ps.on('exit', (code) => {
      if (stopping) return;
      warn(`scan.ps1 が終了しました（code ${code}）。${RESTART_MS / 1000} 秒後に起動し直します`);
      setTimeout(startScanner, RESTART_MS);
    });
  }

  /* ---------------- NUCLEO（シリアル） ---------------- */

  const fw = {
    port: process.env.BUSDOJO_COM || null,
    baud: Number(process.env.BUSDOJO_BAUD || 115200),
    child: null,
    opened: false,
    error: null,
    lastSeen: 0,
    lastTickAt: 0,
    lines: [],
    frames: [],
    st: {},
    benchSentAt: 0,
  };

  /** スキャンで見えた NUCLEO の COM に合わせて、シリアルを開き直す */
  function followBoardCom() {
    if (process.env.BUSDOJO_COM) { if (!fw.child) startSerial(); return; }
    const b = (scan.snapshot && scan.snapshot.boards || [])[0];
    const com = b && b.com ? String(b.com) : null;
    if (com === fw.port && (fw.child || !com)) return;
    if (fw.child) { try { fw.child.kill(); } catch {} }
    fw.port = com;
    fw.opened = false;
    fw.st = {};
    if (com) startSerial();
  }

  function startSerial() {
    if (stopping || !IS_WIN || !fw.port || fw.child) return;
    const port = fw.port;
    const child = run(['-File', path.join(__dirname, 'serial.ps1'), '-PortName', port, '-Baud', String(fw.baud), '-ParentPid', String(process.pid)]);
    fw.child = child;
    lines(child.stdout, (raw) => {
      const ev = serialParse.parseSerialEvent(raw);
      if (ev.kind === 'open') { fw.opened = true; fw.openedAt = Date.now(); fw.error = null; log(`${port} を開きました`); return; }
      if (ev.kind === 'error') { fw.opened = false; fw.error = ev.message; return; }
      if (ev.kind !== 'line') return;
      const now = Date.now();
      fw.lastSeen = now;
      fw.lines.push({ ts: ev.ts || now, line: ev.line });
      if (fw.lines.length > 50) fw.lines.shift();
      const f = serialParse.parseLine(ev.line);
      if (f.fwVersion) fw.st.fwVersion = f.fwVersion;
      if (f.rxFrame) {
        fw.st.lastRxTs = now;
        const id = parseInt(f.rxFrame.id, 16);
        fw.frames.push({ ts: now, id });
        if (fw.frames.length > 50) fw.frames.shift();
        const data = f.rxFrame.data.map((b) => parseInt(b, 16));
        // 写真タブの確認フレーム（0x5BD 'B' 'D' 連番）は、フローには流さない
        const isProbe = probe.bus && id === PROBE_ID && data[0] === 0x42 && data[1] === 0x44;
        if (!isProbe) nucleo.emit('frame', { id, ext: false, rtr: false, dlc: f.rxFrame.dlc, data, ts: now / 1000 });
      }
      if (f.err && f.err.startsWith('send:')) nucleo.emit('txerror', txErrorText(f.err));
      if (f.isTick) {
        fw.lastTickAt = now;
        const s = fw.st;
        if (f.fw !== undefined) s.fwVersion = f.fw;
        for (const k of ['can', 'bitrate', 'bus', 'rxCount', 'powered', 'wireReason', 'wireTrigger', 'wireAge', 'flap', 'env', 'participating']) {
          if (f[k] !== undefined) s[k] = f[k];
        }
        if (f.loop !== undefined) s.loopback = f.loop;
        if (f.wire !== undefined) { s.wireState = f.wire; s.wireOk = f.wire === 1; }
        keepBench(now);
      }
    });
    child.stderr.on('data', () => {});
    child.on('exit', () => {
      if (fw.child === child) { fw.child = null; fw.opened = false; }
      if (stopping) return;
      setTimeout(() => { if (!fw.child) startSerial(); }, RESTART_MS);
    });
  }

  /**
   * ファームの送信エラーを、何をすればよいか分かる言葉にする。
   * tx full：送信の待ちが満杯。CAN は受け手の返事（ACK）が無いと送り終わらないので、ふつうは相手がいないとき
   */
  function txErrorText(err) {
    if (/tx full/.test(err)) return 'CAN の相手から返事がありません（USB-CAN が動いているか・配線・終端抵抗を確認）［send: tx full］';
    return `NUCLEO: ${err}`;
  }

  /** NUCLEO が monitor（電源投入・リセット直後）なら、机上（bench）にして経路テストを 1 回頼む */
  function keepBench(now) {
    if (fw.st.env === 'bench' || !fw.st.env) return;
    if (now - fw.benchSentAt < 5000) return;
    fw.benchSentAt = now;
    try { sendCommands(['env bench', 'can join', 'wire test']); } catch (e) { warn(e.message); return; }
    log(`NUCLEO が ${fw.st.env} で動いていたので、env bench を送りました`);
  }

  /** ファームの版（"0.4.0" や "BusDojo fw 0.4.0"）が min 以上か */
  function fwAtLeast(v, min) {
    const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(v || ''));
    if (!m) return false;
    const a = [Number(m[1]), Number(m[2]), Number(m[3])];
    for (let i = 0; i < 3; i += 1) { if (a[i] !== min[i]) return a[i] > min[i]; }
    return true;
  }

  /** serial.ps1 の標準入力に命令を書く（ポートが開いていなければ捨てられる） */
  function sendCommands(cmds) {
    if (!fw.child || !fw.child.stdin.writable) throw new Error('NUCLEO のシリアルが開いていません');
    fw.child.stdin.write(cmds.map((c) => `${c}\n`).join(''));
  }

  /** nucleo out から：標準 ID・8 バイトまで。ファーム 0.4.0 以降の can send */
  nucleo.send = (frame) => {
    if (!fw.opened) throw Object.assign(new Error('NUCLEO 未接続（シリアルが開いていない）'), { unavailable: true });
    // 開いた直後は、ファームの版とモードをまだ読めていない。少しの間は「確認中」として黙って捨てる
    if ((!fw.st.fwVersion || !fw.st.env) && Date.now() - (fw.openedAt || 0) < 15000) {
      throw Object.assign(new Error('NUCLEO の確認中（ファームの版とモードを読んでいます）'), { notReady: true });
    }
    if (frame.ext || frame.id > 0x7FF) throw new Error('NUCLEO から送れるのは標準 ID（0x7FF まで）だけ');
    if (!fwAtLeast(fw.st.fwVersion, [0, 4, 0])) {
      throw new Error(`NUCLEO のファーム ${fw.st.fwVersion || '不明'} は送信に対応していません（0.4.0 以降を書き込む）`);
    }
    if (fw.st.env !== 'bench' && fw.st.env !== 'vehicle-tx') throw new Error(`NUCLEO が送れないモードです（${fw.st.env || '不明'}）`);
    const hex = (n) => n.toString(16).toUpperCase().padStart(2, '0');
    sendCommands([`can send ${frame.id.toString(16).toUpperCase()}${frame.data.map((b) => ` ${hex(b)}`).join('')}`]);
  };
  nucleo.status = () => firmwareSnapshot();

  function firmwareSnapshot() {
    const s = fw.st;
    return {
      port: fw.port,
      baud: fw.baud,
      opened: fw.opened,
      fwVersion: s.fwVersion || null,
      can: s.can === true,
      bus: s.bus === true,
      loopback: s.loopback === true,
      bitrate: s.bitrate || null,
      rxCount: s.rxCount || 0,
      lastRxTs: s.lastRxTs || null,
      powered: s.powered === true,
      wireOk: s.wireState === 1,
      wireState: s.wireState === undefined ? null : s.wireState,
      wireReason: s.wireReason === undefined ? null : s.wireReason,
      wireTrigger: s.wireTrigger === undefined ? null : s.wireTrigger,
      wireAge: s.wireAge === undefined ? null : s.wireAge,
      flap: s.flap === true,
      env: s.env || null,
      participating: s.participating === true,
      probe: probeState(),
      bundled: (() => { const b = bundledFirmware(); return b ? { version: b.version, file: b.file } : null; })(),
      fwCheck: firmwareCheck(),
      lastSeenAgeMs: fw.lastSeen ? Date.now() - fw.lastSeen : null,
      heartbeatAgeMs: fw.lastTickAt ? Date.now() - fw.lastTickAt : null,
      error: fw.error,
      recent: fw.lines.slice(-20),
    };
  }

  /**
   * NUCLEO に BusDojo のファームが入っているか。
   *   no-board：NUCLEO が USB に見えない / no-serial：シリアルがまだ開いていない / flashing：書き込み中
   *   checking：開いたばかりで、まだ版が届いていない / missing：開いて 10 秒たっても版が届かない（BusDojo のファームではない）
   *   old：配布用より古い版 / ok：同じか新しい版
   */
  function firmwareCheck() {
    const board = (scan.snapshot && scan.snapshot.boards || [])[0];
    if (!board) return 'no-board';
    if (flash.state === 'running') return 'flashing';
    if (!fw.opened) return 'no-serial';
    const b = bundledFirmware();
    if (fw.st.fwVersion) return b && cmpVersion(fw.st.fwVersion, b.version) < 0 ? 'old' : 'ok';
    return Date.now() - (fw.openedAt || Date.now()) > FW_SILENT_MS ? 'missing' : 'checking';
  }

  /* ---------------- ファーム書き込み ---------------- */

  const flash = { state: 'idle', startedAt: null, finishedAt: null, error: null, log: [], method: null };

  function startFlash() {
    if (flash.state === 'running') return { ok: false, error: 'busy', message: '書き込み中です' };
    if (!IS_WIN) return { ok: false, error: 'not_windows', message: '書き込みは Windows だけ' };
    const b = bundledFirmware();
    const board = (scan.snapshot && scan.snapshot.boards || [])[0];
    if (b && board && board.drive) return startCopyFlash(b, board);
    if (b && board && !board.drive) return { ok: false, error: 'no_drive', message: 'NUCLEO の USB ドライブ（D: など）が見えません。USB を挿し直してください' };
    if (!fs.existsSync(path.join(ROOT, 'toolchain', 'gcc', 'bin', 'arm-none-eabi-gcc.exe'))) {
      return { ok: false, error: 'no_firmware', message: '書き込むファームがありません（firmware/release/latest.json も toolchain もない）' };
    }
    Object.assign(flash, { state: 'running', startedAt: Date.now(), finishedAt: null, error: null, log: [], method: 'build' });
    const child = run(['-File', path.join(ROOT, 'firmware', 'build.ps1'), '-Flash'], { cwd: path.join(ROOT, 'firmware') });
    const push = (d) => { flash.log.push(String(d)); if (flash.log.length > 400) flash.log.shift(); };
    child.stdout.on('data', push);
    child.stderr.on('data', push);
    child.on('error', (e) => { Object.assign(flash, { state: 'failed', error: e.message, finishedAt: Date.now() }); });
    child.on('exit', (code) => {
      const ok = code === 0 || flash.log.join('').includes('[flash] done');
      Object.assign(flash, { state: ok ? 'done' : 'failed', error: ok ? null : `exit ${code}`, finishedAt: Date.now() });
      log(`ファーム書き込み: ${flash.state}`);
    });
    return { ok: true, state: 'running' };
  }

  /**
   * 配布用のファームを NUCLEO の USB ドライブにコピーして書き込む（ST-LINK のドラッグ＆ドロップ書き込み）。
   * コピーすると ST-LINK が書き込み、NUCLEO が再起動してドライブが付き直る。
   * 終わりの判定：シリアルから配布用と同じ版が届いたら成功。ドライブに FAIL.TXT ができたら失敗。60 秒で打ち切り
   */
  function startCopyFlash(b, board) {
    const push = (m) => { flash.log.push(`${m}\n`); if (flash.log.length > 400) flash.log.shift(); log(`ファーム書き込み: ${m}`); };
    Object.assign(flash, { state: 'running', startedAt: Date.now(), finishedAt: null, error: null, log: [], method: 'copy' });
    const drive = String(board.drive).replace(/[\\/]+$/, '');
    const dest = `${drive}\\${b.file}`;
    const finish = (ok, error) => {
      Object.assign(flash, { state: ok ? 'done' : 'failed', error: ok ? null : error, finishedAt: Date.now() });
      push(ok ? `[flash] done（${b.version}）` : `[flash] 失敗: ${error}`);
    };
    (async () => {
      try {
        if (board.name && b.board && !String(board.name).includes(b.board)) {
          throw new Error(`ボードが違います（つないでいるのは ${board.name}、ファームは ${b.board} 用）`);
        }
        push(`${b.file}（${b.version}）を ${drive} にコピーします`);
        fw.st.fwVersion = null; // 書き込み後の版を待つ
        const t0 = Date.now();
        await fs.promises.copyFile(b.path, dest);
        push('コピーしました。ST-LINK が書き込んで、NUCLEO が再起動するのを待ちます…');
        for (;;) {
          await new Promise((r) => setTimeout(r, 1000));
          try {
            if (fs.existsSync(`${drive}\\FAIL.TXT`)) {
              const why = fs.readFileSync(`${drive}\\FAIL.TXT`, 'utf8').trim().slice(0, 200);
              throw new Error(`ST-LINK が書き込みに失敗しました: ${why}`);
            }
          } catch (e) { if (e.message.startsWith('ST-LINK')) throw e; }
          if (fw.st.fwVersion && cmpVersion(fw.st.fwVersion, b.version) === 0 && Date.now() - t0 > 2000) return finish(true);
          if (Date.now() - t0 > 60000) {
            throw new Error(fw.st.fwVersion ? `書き込み後の版が ${fw.st.fwVersion} です（${b.version} のはず）` : '60 秒たっても NUCLEO から返事がありません。USB を挿し直してください');
          }
        }
      } catch (e) {
        return finish(false, e.message);
      }
    })();
    return { ok: true, state: 'running', method: 'copy', version: b.version };
  }

  /* ---------------- 確認フレーム（写真タブが見えている間だけ） ---------------- */

  const probe = {
    holdUntil: 0, // 写真タブの合図の期限
    bus: null, // 写真側の USB-CAN（BridgeBus）
    ready: false,
    busy: false,
    seq: 0,
    misses: 0,
    status: 'off', // off / waiting / ok / lost / send-failed / no-adapter / no-nucleo
    lastOkAt: null,
    lastError: null,
    timer: null,
    switching: false,
  };

  function adapterPresent() {
    return !!(scan.snapshot && (scan.snapshot.can || []).some((c) => String(c.vid || '').toUpperCase() === '1D50'));
  }

  function probeState() {
    return {
      status: probe.status,
      id: PROBE_ID,
      holding: broker().isPhotoHolding(),
      lastError: probe.lastError,
      ageMs: probe.lastOkAt === null ? null : Date.now() - probe.lastOkAt,
    };
  }

  async function holdUsbCan() {
    if (probe.bus || probe.switching) return;
    probe.switching = true;
    try {
      await broker().takeForPhoto(); // Node-RED 側の USB-CAN が閉じるまで待つ
      const bus = new BridgeBus({ python: () => findPython(), bitrate: fw.st.bitrate || 500000, channel: 0, log: { warn } });
      bus.on('state', (s) => {
        probe.ready = s.ok === true;
        if (s.ok === false) { probe.status = 'send-failed'; probe.lastError = s.text; }
      });
      probe.bus = bus;
      probe.status = 'waiting';
      probe.misses = 0;
      probe.lastOkAt = null; // 結線し直したときに、前回の「届いた」を引きずらない
      bus.start();
      log('写真タブが USB-CAN を握りました（確認フレームを送ります）');
    } finally {
      probe.switching = false;
    }
  }

  async function releaseUsbCan() {
    if (!probe.bus || probe.switching) return;
    probe.switching = true;
    const bus = probe.bus;
    probe.bus = null;
    probe.ready = false;
    probe.status = 'off';
    try { await bus.close(); } catch {}
    broker().releaseFromPhoto();
    probe.switching = false;
    log('写真タブが USB-CAN を手放しました');
  }

  async function probeTick() {
    const wanted = Date.now() < probe.holdUntil && adapterPresent();
    if (!wanted) { if (probe.bus) await releaseUsbCan(); if (!adapterPresent()) probe.status = 'no-adapter'; return; }
    if (!probe.bus) { await holdUsbCan(); return; }
    if (probe.busy || !probe.ready) return;
    if (!fw.opened || fw.st.env !== 'bench') { probe.status = fw.opened ? 'off' : 'no-nucleo'; return; }
    probe.busy = true;
    try {
      probe.seq = (probe.seq + 1) & 0xff;
      const sentAt = Date.now();
      try {
        probe.bus.send({ id: PROBE_ID, ext: false, data: [0x42, 0x44, probe.seq] }); // 'B' 'D' 連番
      } catch (e) {
        probe.status = 'send-failed';
        probe.lastError = e.message;
        return;
      }
      let got = false;
      for (let waited = 0; waited <= PROBE_WAIT_MS && !got; waited += 100) {
        got = fw.frames.some((fr) => fr.ts >= sentAt && fr.id === PROBE_ID);
        if (!got) await new Promise((r) => setTimeout(r, 100));
      }
      if (got) {
        probe.misses = 0;
        probe.status = 'ok';
        probe.lastOkAt = Date.now();
        probe.lastError = null;
      } else {
        probe.misses += 1;
        // 一度でも届いていたら 2 回続けて届かないとき、まだ届いたことがなければすぐ「届かない」
        if (probe.misses >= 2 || probe.status !== 'ok') probe.status = 'lost';
      }
    } finally {
      probe.busy = false;
    }
  }

  /* ---------------- HTTP ---------------- */

  function readJson(req) {
    return new Promise((resolve) => {
      if (req.body && typeof req.body === 'object') { resolve(req.body); return; }
      let s = '';
      req.setEncoding('utf8');
      req.on('data', (c) => { s += c; if (s.length > 1e6) req.destroy(); });
      req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch { resolve({}); } });
      req.on('error', () => resolve({}));
    });
  }

  /** 状態を変える口は、同じ画面（Origin がこの Node-RED）からだけ受ける */
  function sameOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return true;
    try { return new URL(origin).host === req.headers.host; } catch { return false; }
  }

  const app = RED.httpNode;
  app.get('/api/devices', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const empty = { boards: [], can: [], ports: [] };
    res.json({
      snapshot: scan.snapshot || empty,
      lastScanAgeMs: scan.at ? Date.now() - scan.at : null,
      scannerError: IS_WIN ? scan.error : 'USB の検出は Windows だけ',
    });
  });
  app.get('/api/firmware', (req, res) => { res.set('Cache-Control', 'no-store'); res.json(firmwareSnapshot()); });
  app.get('/api/firmware/flash', (req, res) => {
    res.json({ state: flash.state, startedAt: flash.startedAt, finishedAt: flash.finishedAt, error: flash.error, log: flash.log.join('').slice(-4000) });
  });
  app.post('/api/firmware/flash', async (req, res) => {
    if (!sameOrigin(req)) return res.status(403).json({ ok: false, error: 'forbidden' });
    const body = await readJson(req);
    if (body.confirm !== true) return res.status(400).json({ ok: false, error: 'confirm_required', message: '{ "confirm": true } が必要です' });
    const r = startFlash();
    return res.status(r.ok ? 202 : 409).json(r);
  });
  app.post('/api/boards/save', async (req, res) => {
    if (!sameOrigin(req)) return res.status(403).json({ ok: false, error: 'forbidden' });
    const body = await readJson(req);
    const id = String(body.id || '').replace(/[^a-z0-9-]/gi, '');
    if (!id) return res.status(400).json({ ok: false, error: 'bad id' });
    const file = path.join(PUBLIC_DIR, 'boards', `${id}-photo.json`);
    const payload = { id, src: body.src || `/boards/${id}-photo.jpg`, w: body.w, h: body.h, boxes: Array.isArray(body.boxes) ? body.boxes : [], savedAt: new Date().toISOString() };
    try {
      fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
      return res.json({ ok: true, file: path.basename(file), boxes: payload.boxes.length });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  });

  // モジュール（CAN モジュール・USB-CAN）のピン位置を public/modules/<id>.json の boxes に書く
  app.post('/api/modules/save', async (req, res) => {
    if (!sameOrigin(req)) return res.status(403).json({ ok: false, error: 'forbidden' });
    const body = await readJson(req);
    const id = String(body.id || '').replace(/[^a-z0-9-]/gi, '');
    const file = path.join(PUBLIC_DIR, 'modules', `${id}.json`);
    if (!id || !fs.existsSync(file)) return res.status(400).json({ ok: false, error: 'bad id' });
    if (!Array.isArray(body.boxes) || !body.boxes.length) return res.status(400).json({ ok: false, error: 'boxes がない' });
    const num = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 10) / 10 : 0);
    const boxes = body.boxes.slice(0, 50).map((b) => {
      const out = { ...b, x: num(b.x), y: num(b.y), w: num(b.w), h: num(b.h) };
      out.pins = Array.isArray(b.pins) ? b.pins.map((p) => String(p).slice(0, 40)) : [];
      return out;
    });
    try {
      const text = fs.readFileSync(file, 'utf8');
      const nl = text.includes('\r\n') ? '\r\n' : '\n';
      const mod = JSON.parse(text);
      mod.boxes = boxes;
      fs.writeFileSync(file, `${JSON.stringify(mod, null, 2).replace(/\n/g, nl)}${nl}`, 'utf8');
      return res.json({ ok: true, file: `modules/${id}.json`, boxes: boxes.length });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  });

  app.get('/api/version', (req, res) => {
    let version = null;
    try { version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || null; } catch {}
    const b = bundledFirmware();
    res.set('Cache-Control', 'no-store');
    res.json({ app: 'busdojo', version, firmware: b ? b.version : null, dir: ROOT });
  });

  app.get('/api/sim', (req, res) => { res.set('Cache-Control', 'no-store'); res.json(sim().snapshot()); });
  app.post('/api/sim', async (req, res) => {
    if (!sameOrigin(req)) return res.status(403).json({ ok: false, error: 'forbidden' });
    const body = await readJson(req);
    if (typeof body.on !== 'boolean') return res.status(400).json({ ok: false, error: 'on には true / false を入れる' });
    if (sim().set(body.on)) log(body.on ? 'シミュレーションを始めました（Node-RED の CAN の通信を始めます）' : 'シミュレーションを止めました（Node-RED の CAN の通信を止めます）');
    return res.json({ ok: true, ...sim().snapshot() });
  });

  app.post('/api/usbcan/photo', async (req, res) => {
    if (!sameOrigin(req)) return res.status(403).json({ ok: false, error: 'forbidden' });
    const body = await readJson(req);
    probe.holdUntil = body.hold === true ? Date.now() + HOLD_TIMEOUT_MS : 0;
    if (!probe.holdUntil) releaseUsbCan();
    return res.json({ ok: true, probe: probeState() });
  });

  function stopAll() {
    stopping = true;
    for (const c of children) { try { c.kill(); } catch {} }
    if (probe.bus) { try { probe.bus.close(); } catch {} }
  }
  process.once('exit', stopAll);
  process.once('SIGINT', () => { stopAll(); });

  RED.plugins.registerPlugin('busdojo-photo', { type: 'busdojo' });
  probe.timer = setInterval(() => { probeTick().catch((e) => warn(`確認フレーム: ${e.message}`)); }, 1000);
  if (IS_WIN) {
    startScanner();
    if (process.env.BUSDOJO_COM) startSerial();
  } else {
    warn('Windows 以外では USB の検出とシリアルは動きません（画面だけ出ます）');
  }
};
