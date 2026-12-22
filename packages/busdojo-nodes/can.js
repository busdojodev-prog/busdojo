/**
 * BusDojo の CAN ノード
 *
 *   busdojo-can-bus … 設定ノード。1 つのバス（USB-CAN かデモ）を受け持つ。can in / can out が共有する
 *   busdojo-can-in  … 受信したフレームを 1 つずつ msg にして出す
 *   busdojo-can-out … msg.payload のフレームを送る
 *
 * フレームの形（can in が出す msg.payload、can out が受け取る msg.payload）:
 *   { id: 192, idHex: "0x0C0", ext: false, rtr: false, dlc: 8, data: <Buffer> }
 *   msg.topic は idHex、msg.timestamp は受信時刻（ms）
 *
 * interface:
 *   gs_usb … USB-CAN（candleLight / CANable）。can_bridge.py を python で起動する
 *   demo   … 機器なしで動く仮想バス。エンジンらしい値を周期的に流す（ID は下の DEMO_LAYOUT）
 */
'use strict';

const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const { broker } = require('./usbcan');
const { sim, SIM_OFF_TEXT } = require('./sim');

const BRIDGE = path.join(__dirname, 'can_bridge.py');
const PHOTO_HOLD_TEXT = '写真タブが USB-CAN を使用中（確認フレーム）';
const RESTART_MS = 3000;

function hexId(id, ext) {
  return `0x${Number(id).toString(16).toUpperCase().padStart(ext ? 8 : 3, '0')}`;
}

function findPython(configured) {
  if (configured) return configured;
  if (process.env.BUSDOJO_PYTHON) return process.env.BUSDOJO_PYTHON;
  // python.org のインストーラーと winget の入れ先（自分だけ / 全員）
  const places = [
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Python', 'Python312', 'python.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Python312', 'python.exe'),
  ];
  const found = places.find((f) => f && fs.existsSync(f));
  if (found) return found;
  return process.platform === 'win32' ? 'python' : 'python3';
}

/** 橋渡しが終わったときの出力から、Python の準備が足りないかを見る（足りなければ、何をすればよいかを返す） */
function pythonSetupHint(errText, code) {
  const t = String(errText || '');
  if (/No module named/.test(t)) return 'USB-CAN 用の部品（python-can）が未インストール：はじめかたの手順 3';
  // Microsoft Store の案内用の python.exe（本物の Python が無いとき）は 9009 で終わる
  if (code === 9009 || /Microsoft Store|Python was not found/i.test(t)) return 'Python 3.12 が見つかりません：はじめかたの手順 3';
  return null;
}

/** "0x0C0, 0x3E0 , 192" → Set([192, 992, 192])。空なら null（全部通す） */
function parseIdList(text) {
  const parts = String(text || '').split(/[\s,;]+/).filter(Boolean);
  if (!parts.length) return null;
  const set = new Set();
  for (const p of parts) {
    const n = /^0x/i.test(p) ? parseInt(p, 16) : parseInt(p, 10);
    if (Number.isFinite(n)) set.add(n);
  }
  return set.size ? set : null;
}

function toFrame(input, fallbackTopic) {
  const p = input && typeof input === 'object' && !Buffer.isBuffer(input) ? input : {};
  let id = p.id ?? fallbackTopic;
  if (typeof id === 'string') id = /^0x/i.test(id.trim()) ? parseInt(id, 16) : parseInt(id, 10);
  if (!Number.isInteger(id) || id < 0 || id > 0x1FFFFFFF) throw new Error('payload.id（CAN ID）がありません');
  const ext = p.ext === undefined ? id > 0x7FF : !!p.ext;
  if (!ext && id > 0x7FF) throw new Error('標準 ID は 0x7FF まで（拡張 ID なら payload.ext = true）');
  let data = p.data ?? [];
  if (Buffer.isBuffer(data)) data = [...data];
  if (!Array.isArray(data) || data.length > 8) throw new Error('payload.data は 8 バイトまでの配列か Buffer');
  data = data.map((b) => Number(b) & 0xFF);
  return { id, ext, data };
}

/**
 * 送信のエラーを間引く（100 ms ごとの送信で、同じエラーを毎回 debug に出さない）。
 * 同じ文言は 5 秒に 1 回だけ done(err) にし、ほかは捨てた数だけ数える。
 */
function errorThrottle() {
  let last = '';
  let lastAt = 0;
  let dropped = 0;
  return {
    report(err, done) {
      const m = err && err.message ? err.message : String(err);
      dropped += 1;
      const now = Date.now();
      if (m !== last || now - lastAt > 5000) {
        last = m;
        lastAt = now;
        done(err);
      } else {
        done();
      }
    },
    ok() { last = ''; },
    get dropped() { return dropped; },
    get message() { return last; },
  };
}

/* ---------------- デモの仮想バス ---------------- */

const DEMO_LAYOUT = Object.freeze({
  // 0x0C0（100 ms）: byte0-1 回転数 rpm（符号なし・ビッグエンディアン）、byte2 車速 km/h、byte3 水温 +40 ℃
  // 0x3E0（500 ms）: byte0-1 バッテリー電圧 mV（符号なし・ビッグエンディアン）
  engine: { id: 0x0C0, periodMs: 100 },
  battery: { id: 0x3E0, periodMs: 500 },
});

class DemoBus extends EventEmitter {
  constructor() {
    super();
    this.t0 = Date.now();
    this.timers = [];
  }

  start() {
    this.timers.push(setInterval(() => this.emitEngine(), DEMO_LAYOUT.engine.periodMs));
    this.timers.push(setInterval(() => this.emitBattery(), DEMO_LAYOUT.battery.periodMs));
    setImmediate(() => this.emit('state', { ok: true, text: 'デモバス' }));
  }

  /** 20 秒周期：アイドル → 加速 → 巡航 → 減速 */
  values() {
    const t = ((Date.now() - this.t0) / 1000) % 20;
    let speed;
    if (t < 3) speed = 0;
    else if (t < 8) speed = ((t - 3) / 5) * 80;
    else if (t < 15) speed = 80 + 3 * Math.sin(t * 1.3);
    else speed = 80 * (1 - (t - 15) / 5);
    const rpm = speed < 1 ? 750 + 20 * Math.sin(t * 7) : 1200 + speed * 30 + 150 * Math.sin(t * 2.1);
    const coolant = 85 + 5 * Math.sin(((Date.now() - this.t0) / 1000) / 30);
    const battery = speed < 1 ? 12600 : 14100 + 50 * Math.sin(t);
    return { rpm, speed, coolant, battery };
  }

  emitEngine() {
    const v = this.values();
    const rpm = Math.max(0, Math.min(0xFFFF, Math.round(v.rpm)));
    const data = [rpm >> 8, rpm & 0xFF, Math.round(v.speed) & 0xFF, Math.round(v.coolant + 40) & 0xFF, 0, 0, 0, 0];
    this.emit('frame', { id: DEMO_LAYOUT.engine.id, ext: false, rtr: false, dlc: 8, data, ts: Date.now() / 1000 });
  }

  emitBattery() {
    const mv = Math.round(this.values().battery);
    const data = [mv >> 8, mv & 0xFF];
    this.emit('frame', { id: DEMO_LAYOUT.battery.id, ext: false, rtr: false, dlc: 2, data, ts: Date.now() / 1000 });
  }

  /** デモでは送ったフレームもバスに流す（ほかのノードが受け取れる） */
  send(frame) {
    this.emit('frame', { ...frame, rtr: false, dlc: frame.data.length, ts: Date.now() / 1000 });
  }

  close() {
    this.timers.forEach(clearInterval);
    this.timers = [];
  }
}

/* ---------------- USB-CAN（python の橋渡し） ---------------- */

class BridgeBus extends EventEmitter {
  constructor({ python, bitrate, channel, log }) {
    super();
    this.python = python; // 文字列か、開くたびに探す関数（BusDojo の起動後に Python を入れても見つかるように）
    this.bitrate = bitrate;
    this.channel = channel;
    this.log = log;
    this.child = null;
    this.closed = false;
    this.restartTimer = null;
    this.ready = false;
  }

  start() {
    this.closed = false;
    if (this.child) return;
    this.emit('state', { ok: null, text: '起動中' });
    const python = typeof this.python === 'function' ? this.python() : this.python;
    let child;
    try {
      child = spawn(python, ['-u', BRIDGE, '--bitrate', String(this.bitrate), '--channel', String(this.channel), '--parent-pid', String(process.pid)],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      this.fail(`python を起動できません: ${e.message}`);
      return;
    }
    this.child = child;
    let buf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) this.onLine(line);
      }
    });
    let errText = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { errText = (errText + d).slice(-2000); });
    child.on('error', (e) => {
      if (this.child === child) this.child = null; // 残すと、次の start() が何もしない
      this.fail(e.code === 'ENOENT' ? 'Python 3.12 が見つかりません：はじめかたの手順 3' : `python を起動できません（${python}）: ${e.message}`);
    });
    child.on('exit', (code) => {
      if (this.child === child) this.child = null;
      this.ready = false;
      if (this.closed) return;
      const hint = pythonSetupHint(errText, code);
      if (hint) { this.fail(hint); return; }
      const tail = errText.trim().split('\n').slice(-1)[0];
      this.fail(`橋渡しが終了しました（code ${code}）${tail ? `: ${tail}` : ''}`);
    });
  }

  onLine(line) {
    let ev;
    try { ev = JSON.parse(line); } catch { return; }
    if (ev.ev === 'rx') this.emit('frame', ev);
    else if (ev.ev === 'ready') {
      this.ready = true;
      this.lastWarn = null;
      this.emit('state', { ok: true, text: `USB-CAN ${this.bitrate / 1000}k` });
    } else if (ev.ev === 'error') {
      // 開き直しのたびに同じ警告を並べない
      if (ev.message !== this.lastWarn) this.log.warn(ev.message);
      this.lastWarn = ev.message;
      if (!ev.fatal) this.emit('txerror', ev.message);
      else this.emit('state', { ok: false, text: ev.message });
    }
  }

  fail(text) {
    this.emit('state', { ok: false, text });
    if (this.closed || this.restartTimer) return;
    this.restartTimer = setTimeout(() => { this.restartTimer = null; this.start(); }, RESTART_MS);
  }

  send(frame) {
    if (!this.child || !this.ready) throw Object.assign(new Error('USB-CAN 未接続（開けていない）'), { unavailable: true });
    this.child.stdin.write(`${JSON.stringify({ op: 'send', ...frame })}\n`);
  }

  close() {
    this.closed = true;
    this.ready = false;
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null; }
    const child = this.child;
    this.child = null;
    if (!child) return Promise.resolve();
    return new Promise((resolve) => {
      const kill = setTimeout(() => { try { child.kill(); } catch {} resolve(); }, 2000);
      child.once('exit', () => { clearTimeout(kill); resolve(); });
      try { child.stdin.end(`${JSON.stringify({ op: 'quit' })}\n`); } catch { child.kill(); }
    });
  }
}

module.exports = function (RED) {
  /* ---------- 設定ノード ---------- */
  function CanBusNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;
    node.iface = config.iface || 'demo';
    node.bitrate = Number(config.bitrate) || 500000;
    node.channel = Number(config.channel) || 0;
    node.users = new Set();
    node.lastState = { ok: null, text: '未使用' };

    if (node.iface === 'gs_usb') {
      node.bus = new BridgeBus({
        python: () => findPython(config.python), bitrate: node.bitrate, channel: node.channel, log: node,
      });
    } else {
      node.bus = new DemoBus();
    }
    node.bus.setMaxListeners(0);
    node.bus.on('state', (s) => {
      node.lastState = s;
      node.users.forEach((u) => u.showState(s));
    });
    node.started = false; // バスを開いておくべきか（使うノードがあり、シミュレーション中）

    // USB-CAN は写真タブと取り合うので、受け渡し（usbcan.js）に登録する
    const usb = node.iface === 'gs_usb';
    const showPhotoHold = () => {
      node.lastState = { ok: null, text: PHOTO_HOLD_TEXT };
      node.users.forEach((u) => u.showState(node.lastState));
    };
    const usbUser = {
      pause: () => {
        const p = node.started ? node.bus.close() : Promise.resolve();
        return Promise.resolve(p).then(showPhotoHold);
      },
      resume: () => { if (node.started) node.bus.start(); },
    };
    if (usb) broker().addNodeRedUser(usbUser);

    // シミュレーション（sim.js）：止まっている間はバスを閉じる（USB-CAN はほかのプログラムが使える）
    const showSimOff = () => {
      node.lastState = { ok: null, off: true, text: SIM_OFF_TEXT };
      node.users.forEach((u) => u.showState(node.lastState));
    };
    const startBus = () => {
      node.started = true;
      if (usb && broker().isPhotoHolding()) showPhotoHold();
      else node.bus.start();
    };
    const stopBus = () => {
      const wasOpen = node.started && !(usb && broker().isPhotoHolding());
      node.started = false;
      return Promise.resolve(wasOpen ? node.bus.close() : null).catch(() => {}).then(showSimOff);
    };
    const onSim = (on) => {
      if (on) { if (node.users.size && !node.started) startBus(); } else stopBus();
    };
    sim().on('change', onSim);

    node.register = (user) => {
      node.users.add(user);
      if (!node.started) {
        if (sim().active) startBus(); else node.lastState = { ok: null, off: true, text: SIM_OFF_TEXT };
      }
      user.showState(node.lastState);
    };
    node.deregister = (user) => { node.users.delete(user); };
    node.send = (frame) => {
      if (!sim().active) throw Object.assign(new Error(SIM_OFF_TEXT), { simOff: true });
      if (usb && broker().isPhotoHolding()) throw new Error(`${PHOTO_HOLD_TEXT}。写真タブを離れると使えます`);
      return node.bus.send(frame);
    };

    node.on('close', (done) => {
      sim().off('change', onSim);
      if (usb) broker().removeNodeRedUser(usbUser);
      Promise.resolve(node.bus.close()).then(() => done(), () => done());
    });
  }
  RED.nodes.registerType('busdojo-can-bus', CanBusNode);

  function statusFor(s, extra) {
    if (s.off) return { fill: 'grey', shape: 'ring', text: s.text };
    if (s.ok === true) return { fill: 'green', shape: 'dot', text: extra ? `${s.text} ${extra}` : s.text };
    if (s.ok === false) return { fill: 'red', shape: 'ring', text: String(s.text).slice(0, 60) };
    return { fill: 'yellow', shape: 'ring', text: s.text };
  }

  /* ---------- can in ---------- */
  function CanInNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;
    const bus = RED.nodes.getNode(config.bus);
    const filter = parseIdList(config.ids);
    let count = 0;
    let state = { ok: null, text: '' };
    if (!bus) {
      node.status({ fill: 'red', shape: 'ring', text: 'バスが選ばれていません' });
      return;
    }
    node.showState = (s) => { state = s; node.status(statusFor(s, count ? `rx ${count}` : '')); };
    const timer = setInterval(() => node.status(statusFor(state, `rx ${count}`)), 1000);
    const onFrame = (f) => {
      if (filter && !filter.has(f.id)) return;
      count += 1;
      const idHex = hexId(f.id, f.ext);
      node.send({
        topic: idHex,
        timestamp: Math.round((f.ts || Date.now() / 1000) * 1000),
        payload: { id: f.id, idHex, ext: !!f.ext, rtr: !!f.rtr, dlc: f.dlc, data: Buffer.from(f.data || []) },
      });
    };
    bus.bus.on('frame', onFrame);
    bus.register(node);
    node.on('close', () => {
      clearInterval(timer);
      bus.bus.off('frame', onFrame);
      bus.deregister(node);
    });
  }
  RED.nodes.registerType('busdojo-can-in', CanInNode);

  /* ---------- can out ---------- */
  function CanOutNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;
    const bus = RED.nodes.getNode(config.bus);
    let count = 0;
    let state = { ok: null, text: '' };
    if (!bus) {
      node.status({ fill: 'red', shape: 'ring', text: 'バスが選ばれていません' });
      return;
    }
    node.showState = (s) => { state = s; node.status(statusFor(s, count ? `tx ${count}` : '')); };
    const onTxError = (m) => node.error(m);
    if (bus.bus.on) bus.bus.on('txerror', onTxError);
    const errs = errorThrottle();
    node.on('input', (msg, send, done) => {
      try {
        const frames = Array.isArray(msg.payload) ? msg.payload : [msg.payload];
        for (const p of frames) bus.send(toFrame(p, msg.topic));
        count += frames.length;
        errs.ok();
        node.status(statusFor(state, `tx ${count}`));
        done();
      } catch (e) {
        if (e.simOff) { node.status({ fill: 'grey', shape: 'ring', text: `${SIM_OFF_TEXT}（送らない）` }); done(); return; }
        // 機器が無い（USB-CAN を抜いている）ときは、エラーにせず黙って捨てる（ノードの状態だけ赤）
        if (e.unavailable) { node.status({ fill: 'red', shape: 'ring', text: `${e.message}：送らない` }); done(); return; }
        errs.report(e, done);
        node.status({ fill: 'red', shape: 'ring', text: `送れない（${errs.dropped}）: ${e.message}`.slice(0, 60) });
      }
    });
    bus.register(node);
    node.on('close', () => {
      bus.bus.off('txerror', onTxError);
      bus.deregister(node);
    });
  }
  RED.nodes.registerType('busdojo-can-out', CanOutNode);
};

module.exports.DEMO_LAYOUT = DEMO_LAYOUT;
module.exports.BridgeBus = BridgeBus;
module.exports.findPython = findPython;
module.exports.toFrame = toFrame;
module.exports.hexId = hexId;
module.exports.parseIdList = parseIdList;
module.exports.errorThrottle = errorThrottle;
module.exports._test = { parseIdList, toFrame, hexId, DemoBus, pythonSetupHint };
