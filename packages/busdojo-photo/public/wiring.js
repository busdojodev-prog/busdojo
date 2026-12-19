'use strict';
/**
 * 写真ビューの結線図 + モジュール選択メニュー。
 *   - メニューは一度出たら位置を固定（マウスに追従しない）
 *   - ボード / モジュールのオフセットを考慮して線を引く
 */

const WIRE_COLORS = { '3.3V': '#e05252', GND: '#8a96a3', TX: '#35c46a', RX: '#4aa3ff', 'USBCAN-GND': '#8a96a3', 'USB-NUCLEO': '#7f93a8', 'USB-CAN': '#7f93a8', CANH: '#ffb347', CANL: '#5bc8ff' };
/* USB-CAN の GND 線の識別名。モジュールの GND（CN6-6）とは別の線として選択・色変更する */
const ADAPTER_GND_KEY = 'USBCAN-GND';
const COLOR_KEY = 'busdojo.wirecolors';
let wireColors = {};
try { wireColors = JSON.parse(localStorage.getItem(COLOR_KEY) || '{}'); } catch {}
let selectedWire = null;
let pinEditMode = false;

const BOARD_PIN_ORDER = {
  CN6: ['NC', 'IOREF', 'NRST', '3V3', '5V', 'GND', 'GND', 'VIN'],
  CN5: ['D15', 'D14', 'VREFP', 'GND', 'D13', 'D12', 'D11', 'D10', 'D9', 'D8'],
  CN9: ['D7', 'D6', 'D5', 'D4', 'D3', 'D2', 'D1', 'D0'],
};

/* ヘッダの並びが基板の下から上になっているコネクタ（写真の上下と合わせるために反転） */
const REVERSED = { CN5: true, CN9: true };

const modulesCache = [];
let wiringModuleId = null;
let menuTimer = null;
/* CAN モジュールと USB-CAN を結線するか。最初は結線しない（写真の上のメニューで相手を選んで結線する）。
   モジュールを選び直したとき・USB-CAN が USB から消えたときは外す */
let busLinked = false;

/**
 * 結線する・外す。写真タブが USB-CAN で確認フレームを送るのは、結線しているときだけ
 * （app.js の sendHold が busLinked を見る。外したら USB-CAN は Node-RED に戻る）
 */
function setBusLinked(v) {
  v = !!v;
  if (busLinked === v) return;
  busLinked = v;
  if (typeof sendHold === 'function') sendHold(true);
  if (window.updatePinTable) window.updatePinTable();
}

/** CAN バス（CANH / CANL）を持つモジュールか */
function isCanBusModule(mod) {
  return !!mod && mod.id === 'sn65hvd230';
}
/** CAN モジュールと USB-CAN の線を描くか（両方が出ていて、結線を選んである） */
function busOn(mod) {
  return busLinked && isCanBusModule(mod) && adapterPresent;
}
function currentModule() {
  return modulesCache.find((m) => m.id === wiringModuleId) || null;
}

async function loadModuleData() {
  try {
    const idx = await (await fetch(`/modules/index.json?t=${Date.now()}`)).json();
    for (const m of idx.modules || []) {
      try { modulesCache.push(await (await fetch(`${m.file}?t=${Date.now()}`)).json()); } catch {}
    }
  } catch {}
}

function wireColor(name) {
  return wireColors[name] || WIRE_COLORS[name] || '#c8d2dc';
}

function boardOff() {
  return window.__boardOffset || { x: 0, y: 0 };
}

function modOff() {
  return window.__modOffset || { x: 0, y: 0 };
}

/** ボードのピン位置（絶対座標） */
function boardPinXY(boxes, connId, pinNo) {
  const box = boxes.find((b) => b.id === connId);
  if (!box) return null;
  const names = BOARD_PIN_ORDER[connId] || [];
  const n = names.length || (typeof PIN_COUNTS !== 'undefined' ? PIN_COUNTS[connId] : 0) || 1;
  let t = (pinNo - 1 + 0.5) / n;
  if (REVERSED[connId]) t = 1 - t;
  const vertical = box.h >= box.w;
  const o = boardOff();
  return {
    x: o.x + (vertical ? box.x + box.w / 2 : box.x + t * box.w),
    y: o.y + (vertical ? box.y + t * box.h : box.y + box.h / 2),
  };
}

/** モジュールのピン位置（絶対座標） */
const MODBOX_KEY = 'busdojo.modboxes';
let modBoxStore = {};
try { modBoxStore = JSON.parse(localStorage.getItem(MODBOX_KEY) || '{}'); } catch {}

function boxesFor(mod) {
  const saved = modBoxStore[mod.id];
  if (saved && saved.length) return saved.map((b) => ({ ...b, pins: b.pins || [] }));
  return (mod.boxes || []).map((b) => ({ ...b }));
}

function saveModBoxes(mod, boxes) {
  modBoxStore[mod.id] = boxes;
  try { localStorage.setItem(MODBOX_KEY, JSON.stringify(modBoxStore)); } catch {}
}

function modScale(mod) {
  const w = typeof MOD_W !== 'undefined' ? MOD_W : 340;
  return w / (mod.photoW || 527);
}

/** 任意の基点・スケールでピン位置を求める（モジュール用・アダプタ用の共通処理） */
function pinXYIn(mod, name, bx, by, s) {
  for (const b of boxesFor(mod)) {
    const i = (b.pins || []).indexOf(name);
    if (i < 0) continue;
    const n = b.pins.length;
    const t = (i + 0.5) / n;
    const vertical = b.h >= b.w;
    return {
      x: bx + (vertical ? (b.x + b.w / 2) * s : (b.x + t * b.w) * s),
      y: by + (vertical ? (b.y + t * b.h) * s : (b.y + b.h / 2) * s),
    };
  }
  const frac = (mod.pinPos || {})[name];
  if (!frac) return null;
  return { x: bx + frac[0] * (mod.photoW || 900) * s, y: by + frac[1] * (mod.photoH || 409) * s };
}

function boxesSvgFor(mod, bx, by, s, target) {
  return boxesFor(mod).map((b) => `
    <g class="pv-box pv-pin" data-mbox="${b.id}" data-target="${target}">
      <rect class="pv-body" x="${bx + b.x * s}" y="${by + b.y * s}" width="${b.w * s}" height="${b.h * s}" rx="3"/>
      <rect class="pv-handle" data-handle="1" x="${bx + (b.x + b.w) * s - 11}" y="${by + (b.y + b.h) * s - 11}" width="22" height="22" rx="2"/>
      <text class="pv-label" x="${bx + (b.x + b.w / 2) * s}" y="${by + (b.y < 40 ? (b.y + b.h) * s + 22 : b.y * s - 6)}" text-anchor="middle">${b.label || ''}</text>
    </g>`).join('');
}

/** モジュールのピン位置（絶対座標） */
function modulePinXY(mod, name) {
  const o = modOff();
  const x0 = (typeof MOD_X !== 'undefined' ? MOD_X : 1050) + o.x;
  const y0 = (typeof MOD_Y !== 'undefined' ? MOD_Y : 170) + o.y;
  return pinXYIn(mod, name, x0, y0, modScale(mod));
}

function buildWires(boxes, mod) {
  const parts = [];
  for (const w of mod.wire || []) {
    const from = boardPinXY(boxes, w.conn, w.connPin);
    const to = modulePinXY(mod, w.module);
    if (!from || !to) continue;
    parts.push(drawWire({
      key: w.module, from, to, curve: 'auto',
      tagFrom: `${w.conn}-${w.connPin}`, tagTo: w.module,
    }));
  }
  return parts.join('');
}

let fwState = null;

/* 未確認の理由（ファームが観測した事実のみ） */
const WIRE_REASONS = {
  1: { label: 'バスに通信がある', action: '通信が止まってから実行' },
  2: { label: 'エラーを検出', action: 'ボーレートと配線を確認' },
  3: { label: '受信エラーが増えた', action: 'ボーレートと配線を確認' },
  4: { label: 'RX が Low のまま', action: 'トランシーバの電源・配線を確認' },
  5: { label: '実車モードのため実行しない', action: '机上モードに切り替えて実行' },
  6: { label: 'モード切替に失敗', action: 'ボードをリセット' },
  7: { label: '理由不明', action: '配線と電源を確認' },
  8: { label: '未実施', action: '経路テストを押す' },
};

/* 理由 5 は「経路テストをしないモード」。モードの名前（monitor / vehicle-tx など）に、
 * 今のモード（ファームが報告した env）に合わせて出し分ける */
function reason5For(env) {
  if (env === 'vehicle-tx') return { label: '実車・送受信のため実行しない', action: '机上（bench）に切り替えて実行' };
  if (env === 'monitor' || env === 'vehicle') return { label: '実車・受信のみのため実行しない', action: '机上（bench）に切り替えて実行' };
  return { label: '机上以外のモードのため実行しない', action: '机上（bench）に切り替えて実行' };
}

function wireReasonText(code, env) {
  if (Number(code) === 5) return reason5For(env === undefined && fwState ? fwState.env : env).label;
  const r = WIRE_REASONS[code];
  return r ? r.label : '理由不明';
}

function wireReasonAction(code, env) {
  if (Number(code) === 5) return reason5For(env === undefined && fwState ? fwState.env : env).action;
  const r = WIRE_REASONS[code];
  return r ? r.action : '配線と電源を確認';
}

/* USB-CAN の位置（初期位置からのずれ）。モジュール（SN65HVD230）の位置とは独立（それぞれ単独で動かす）。
 * 以前（v1）はモジュールの位置からのずれで保存していたので、初回だけ見た目が変わらないように換算する */
let adapterOffset = { x: 0, y: 0 };
try {
  const v2 = JSON.parse(localStorage.getItem('busdojo.adapteroffset.v2') || 'null');
  if (v2) {
    adapterOffset = v2;
  } else {
    const v1 = JSON.parse(localStorage.getItem('busdojo.adapteroffset') || 'null') || { x: 0, y: 0 };
    const offs = JSON.parse(localStorage.getItem('busdojo.offsets') || 'null');
    const m = (offs && offs.mod) || { x: 0, y: 0 };
    adapterOffset = { x: (v1.x || 0) + (m.x || 0), y: (v1.y || 0) + (m.y || 0) };
    localStorage.setItem('busdojo.adapteroffset.v2', JSON.stringify(adapterOffset));
  }
} catch {}
window.__adapterOffset = adapterOffset;
window.setAdapterOffset = (o) => {
  adapterOffset = o;
  window.__adapterOffset = o;
  try { localStorage.setItem('busdojo.adapteroffset.v2', JSON.stringify(o)); } catch {}
};

async function pollFirmware() {
  try {
    fwState = await (await fetch(`/api/firmware?t=${Date.now()}`)).json();
  } catch {
    fwState = null;
  }
  updateConnBadge();
  // 「写真タブが USB-CAN を使用中」の帯も、サーバーの今の状態に合わせる（ほかのタブが握っている場合も出る）
  if (fwState && fwState.probe && typeof showHold === 'function') showHold(fwState.probe);
}

function updateAdapterBadge() {
  const g = document.querySelector('#photoview .adapter-badge');
  if (!g) return;
  const rect = g.querySelector('rect');
  const text = g.querySelector('text');
  if (!rect || !text) return;
  const rx = (fwState && fwState.rxCount) || 0;
  const rxRecent = !!(fwState && fwState.lastRxTs && (Date.now() - fwState.lastRxTs) < 5000);
  /* USB-CAN 自身の状態だけを出す（NUCLEO の経路テストの理由は出さない）。
   * USB で見えたことは事実だが、バスにつながっている証明ではないので OK にはしない（判定の正直さ） */
  const env = fwState ? fwState.env : null;
  const pt = probeText();
  if (!adapterPresent) {
    rect.setAttribute('class', 'badge-ng');
    text.textContent = '未接続（USB に見えない）';
  } else if (!busLinked) {
    /* 結線していないときは確認しない（確認フレームも送らない） */
    rect.setAttribute('class', 'badge-idle');
    text.textContent = '未結線（確認しない）';
  } else if (pt) {
    /* 机上：確認フレームの結果 */
    rect.setAttribute('class', pt.cls);
    text.textContent = pt.text;
  } else if (rx > 0 && rxRecent) {
    rect.setAttribute('class', 'badge-ok');
    text.textContent = `通信OK（${rx} フレーム）`;
  } else if (env === 'monitor' || env === 'vehicle') {
    rect.setAttribute('class', 'badge-warn');
    text.textContent = 'USB 検出（受信のみ：USB-CAN は開かない）';
  } else {
    rect.setAttribute('class', 'badge-warn');
    text.textContent = 'USB 検出・バスは未確認';
  }
}

/**
 * 机上の確認フレームの結果を、バッジの文言にする。机上で確認していないときは null。
 * 届いたことだけを OK にする（送れた・USB に見えた、だけでは OK にしない）。
 */
function probeText() {
  const p = fwState && fwState.probe;
  if (!p || !fwState || fwState.env !== 'bench') return null;
  if (p.status === 'ok' && typeof p.ageMs === 'number' && p.ageMs < 3500) {
    return { cls: 'badge-ok', text: '届いた（USB-CAN → NUCLEO）', ok: true };
  }
  if (p.status === 'ok' || p.status === 'lost') {
    return { cls: 'badge-ng', text: '届かない（配線・電源・終端を確認）', lost: true };
  }
  if (p.status === 'send-failed') return { cls: 'badge-warn', text: `確認フレームを送れない（${p.lastError || '理由不明'}）` };
  if (p.status === 'waiting') return { cls: 'badge-warn', text: '確認中…' };
  return null;
}

function updateConnBadge() {
  updateAdapterBadge();
  const g = document.querySelector('#photoview .module-badge');
  if (!g) return;
  const rect = g.querySelector('rect');
  const text = g.querySelector('text');
  if (!rect || !text) return;

  /* 前回の title を消す（増え続けるのを防ぐ） */
  rect.querySelectorAll('title').forEach((t) => t.remove());

  const fw = fwState;
  if (!fw || !fw.fwVersion) {
    rect.setAttribute('class', 'badge-ng');
    text.textContent = '未確認（ファーム未検出）';
    return;
  }
  if (!fw.can) {
    rect.setAttribute('class', 'badge-ng');
    text.textContent = '未確認（CAN 非対応ファーム）';
    return;
  }
  /* CAN バスの確認（フレームの受信・確認フレーム）は、USB-CAN と結線しているときだけ。
     結線していないときは、NUCLEO とモジュールの間（TX→RX の経路）だけを見る */
  if (busLinked && (fw.rxCount || 0) > 0 && fw.lastRxTs && (Date.now() - fw.lastRxTs) < 5000) {
    rect.setAttribute('class', 'badge-ok');
    text.textContent = '通信OK（フレーム受信）';
    return;
  }
  /* 机上で確認フレームが届かない。受信が途切れたことは事実として出す */
  const pt = busLinked ? probeText() : null;
  if (pt && pt.lost) {
    rect.setAttribute('class', 'badge-ng');
    text.textContent = '受信できない（確認フレームが届かない）';
    return;
  }
  if (fw.flap) {
    rect.setAttribute('class', 'badge-warn');
    text.textContent = '結線異常（不安定）';
    return;
  }
  const st = (fw && typeof fw.wireState === 'number') ? fw.wireState : ((fw && fw.wireOk) ? 1 : 0);
  if (st === 1) {
    const age = (typeof fw.wireAge === 'number') ? fw.wireAge : null;
    rect.setAttribute('class', 'badge-warn');
    text.textContent = age === null ? '経路OK（TX→RX）' : `経路OK（TX→RX / ${age} tick 前）`;
    const tip = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    tip.textContent = 'TX→RX の経路が閉じていることの確認です。電源（+V）や相手ノードの存在は証明しません。';
    rect.appendChild(tip);
    return;
  }
  if (st === 2) {
    rect.setAttribute('class', 'badge-warn');
    text.textContent = `未確認（${wireReasonText(fw.wireReason)}）`;
    const tip = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    tip.textContent = `次にやること: ${wireReasonAction(fw.wireReason)}`;
    rect.appendChild(tip);
    return;
  }
  rect.setAttribute('class', 'badge-ng');
  text.textContent = '未接続（配線不良）';
}

setInterval(pollFirmware, 1000);

let adapterPresent = false;
let adapterChecked = 0;

async function pollAdapter() {
  if (Date.now() - adapterChecked < 5000) return;
  adapterChecked = Date.now();
  try {
    const d = await (await fetch('/api/devices', { cache: 'no-store' })).json();
    const cans = (d.snapshot && d.snapshot.can) || [];
    applyAdapterPresent(cans.some((c) => String(c.vid || '').toUpperCase() === '1D50'));
  } catch {}
}

/** USB-CAN が USB に見えるか（変わったら描き直す。app.js のスナップショットからも呼ぶ） */
function applyAdapterPresent(next) {
  window.__adapterPresent = next;
  if (next === adapterPresent) return;
  adapterPresent = next;
  if (!next) setBusLinked(false); // USB-CAN が消えたら結線も外す（次に出たときは結線していない状態から）
  // モジュールを選んでいなくても描き直す（USB-CAN は USB で見えたら出す）
  refreshWiringAll();
}
window.applyAdapterPresent = applyAdapterPresent;
setInterval(pollAdapter, 2000);

/**
 * USB-CAN の写真・名前・バッジ。NUCLEO と同じく、USB で見えたら（モジュールの選択に関係なく）描く。
 * 位置は adapterRect()（ドラッグで動かせる）。
 */
function adapterSvg() {
  if (!adapterPresent) return '';
  const { x: ax, y: ay, w: A_W, h: A_H } = adapterRect();
  return `<g class="conn-badge adapter-badge">`
    + `<rect x="${ax}" y="${ay - 96}" width="${A_W}" height="34" rx="8" class="badge-warn"/>`
    + `<text x="${ax + A_W / 2}" y="${ay - 96 + 23}" text-anchor="middle">確認中…</text>`
    + `</g>`
    + `<image class="mod-img adapter-img" href="/modules/candlelight.jpg" x="${ax}" y="${ay}" width="${A_W}" height="${A_H}"/>`
    + `<text class="pv-label" x="${ax + A_W / 2}" y="${ay - 10}" text-anchor="middle">USB-CAN (candleLight)</text>`;
}

/* モジュールと USB-CAN アダプタをバスで結ぶ */
function buildBusWires(mod, boxes) {
  const o = modOff();
  const s = modScale(mod);
  const { x: ax, y: ay, w: A_W, h: A_H } = adapterRect();

  const adapter = (typeof modulesCache !== 'undefined')
    ? modulesCache.find((m) => m.id === 'candlelight')
    : null;
  const as = adapter ? A_W / (adapter.photoW || 900) : A_W / 900;

  const fromH = pinXYIn(mod, 'CANH', MOD_X + o.x, MOD_Y + o.y, s) || { x: ax, y: ay };
  const fromL = pinXYIn(mod, 'CANL', MOD_X + o.x, MOD_Y + o.y, s) || { x: ax, y: ay };
  const toH = adapter ? pinXYIn(adapter, 'H', ax, ay, as) : null;
  const toL = adapter ? pinXYIn(adapter, 'L', ax, ay, as) : null;
  /* GND は NUCLEO と共通にする（定義は modules/candlelight.json の groundWire。既定 CN6-7） */
  const gw = adapter && adapter.groundWire;
  const fromG = (gw && boxes) ? boardPinXY(boxes, gw.conn, gw.connPin) : null;
  const toG = gw ? pinXYIn(adapter, gw.module, ax, ay, as) : null;

  /* CANH / CANL も凡例で選択・色変更・端のドラッグができる（drawWire） */
  const bus = (key, from, to, pin) => ((from && to) ? drawWire({
    key, from, to, curve: 'auto', mid: key, midColor: true,
    tagFrom: `${mod.name} ${key}`, tagTo: `USB-CAN ${pin}`,
  }) : '');

  /* USB-CAN の写真・バッジは adapterSvg()（写真ビューが USB で見えたら描く）。ここは線だけ */
  return ((adapter && pinEditMode) ? boxesSvgFor(adapter, ax, ay, as, 'adapter') : '')
    + bus('CANH', fromH, toH, 'H')
    + bus('CANL', fromL, toL, 'L')
    + adapterGroundWire(fromG, toG, gw);
}

function renderWiringSvg(boxes, mod, container) {
  const svg = container.querySelector('svg');
  if (!svg) return;
  const existing = svg.querySelector('.wiring-layer');
  if (existing) existing.remove();

  const o = modOff();
  const mh = Math.round(MOD_W * (mod.photoH || 900) / (mod.photoW || 527));
  const badgeY = MOD_Y + o.y - 96;
  const badge = `<g class="conn-badge module-badge">`
    + `<rect x="${MOD_X + o.x}" y="${badgeY}" width="${MOD_W}" height="34" rx="8" class="badge-ng"/>`
    + `<text x="${MOD_X + o.x + MOD_W / 2}" y="${badgeY + 23}" text-anchor="middle">未確認</text>`
    + `</g>`;

  const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  g.setAttribute('class', 'wiring-layer');
  const boxSvg = pinEditMode ? boxesSvgFor(mod, MOD_X + o.x, MOD_Y + o.y, modScale(mod), 'module') : '';

  g.innerHTML = badge
    + `<image class="mod-img" href="${mod.photo}?v=${Date.now()}" x="${MOD_X + o.x}" y="${MOD_Y + o.y}" width="${MOD_W}" height="${mh}"/>`
    + `<text class="pv-label" x="${MOD_X + o.x + MOD_W / 2}" y="${MOD_Y + o.y - 10}" text-anchor="middle">${mod.name}</text>`
    + boxSvg
    + buildWires(boxes, mod)
    + (busOn(mod) ? buildBusWires(mod, boxes) : '');
  svg.appendChild(g);

  renderWireLegend(mod);
  updateConnBadge();
  bindModuleBoxes(mod, svg);
  if (window.updatePinTable) window.updatePinTable();
}

/** ドラッグ中に線だけ描き直す */
function refreshWires() {
  const svg = document.querySelector('#photoview svg');
  if (!svg) return;
  const g = svg.querySelector('.wiring-layer');
  if (!g) return;
  const mod = modulesCache.find((m) => m.id === wiringModuleId);
  if (!mod || !window.__photoBoxes) return;
  g.innerHTML = buildWires(window.__photoBoxes, mod);
}

function refreshModuleView(mod) {
  if (typeof renderPhotoView === 'function') {
    renderPhotoView(document.getElementById('photoview'), null, mod);
  }
}

/** モジュール写真の上に置いたピン枠をドラッグ／リサイズできるようにする */
function bindModuleBoxes(mod, svg) {
  const img = svg.querySelector('image.mod-img:not(.adapter-img)');
  if (!img) return;

  const start = (ev, g, resize, boxMod, target) => {
    ev.preventDefault();
    ev.stopPropagation();
    window.__dragging = true;

    const imgSel = target === 'adapter' ? 'image.adapter-img' : 'image.mod-img:not(.adapter-img)';
    const targetImg = svg.querySelector(imgSel);
    if (!targetImg) return;
    const r0 = targetImg.getBoundingClientRect();
    const sx = (boxMod.photoW || 527) / r0.width;
    const sy = (boxMod.photoH || 900) / r0.height;
    const boxes = boxesFor(boxMod);
    const box = boxes.find((b) => b.id === g.dataset.mbox);
    if (!box) return;
    const base = { ...box };
    const x0 = ev.clientX;
    const y0 = ev.clientY;

    const onMove = (e) => {
      const dx = (e.clientX - x0) * sx;
      const dy = (e.clientY - y0) * sy;
      if (resize) {
        box.w = Math.max(24, Math.round(base.w + dx));
        box.h = Math.max(24, Math.round(base.h + dy));
      } else {
        box.x = Math.round(base.x + dx);
        box.y = Math.round(base.y + dy);
      }
      saveModBoxes(boxMod, boxes);
      refreshModuleView(mod);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.__dragging = false;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  svg.querySelectorAll('.pv-box[data-mbox]').forEach((g) => {
    const target = g.dataset.target === 'adapter' ? 'adapter' : 'module';
    const boxMod = target === 'adapter'
      ? (typeof modulesCache !== 'undefined' ? modulesCache.find((m) => m.id === 'candlelight') : null)
      : mod;
    if (!boxMod) return;
    const handle = g.querySelector('.pv-handle');
    if (handle) handle.addEventListener('mousedown', (ev) => start(ev, g, true, boxMod, target));
    g.addEventListener('mousedown', (ev) => {
      if (ev.target && ev.target.classList && ev.target.classList.contains('pv-handle')) return;
      start(ev, g, false, boxMod, target);
    });
  });
}

/** USB-CAN の GND 線。凡例で選ぶと単体で強調し、色も個別に変えられる（他の結線と同じ扱い） */
function adapterGroundWire(from, to, gw) {
  if (!from || !to || !gw) return '';
  return drawWire({
    key: ADAPTER_GND_KEY, from, to, curve: 'auto',
    tagFrom: `${gw.conn}-${gw.connPin}`, tagTo: `${gw.module}（GND）`,
  });
}

/** USB-CAN の GND 線の凡例（SN65HVD230 とアダプタが両方出ているときだけ） */
function adapterGroundLegend(mod) {
  if (!busOn(mod)) return '';
  const adapter = modulesCache.find((m) => m.id === 'candlelight');
  const gw = adapter && adapter.groundWire;
  if (!gw) return '';
  return legendItem(ADAPTER_GND_KEY, `GND → ${gw.conn}-${gw.connPin} (USB-CAN)`);
}

/** 凡例の 1 項目。選択中は色の変更と（動かしていれば）「位置を戻す」を出す */
function legendItem(key, text) {
  const c = wireColor(key);
  const sel = selectedWire === key;
  const moved = !!wireEnds[key];
  return `<span class="wl-item${sel ? ' sel' : ''}" data-wire="${key}">`
    + `<i style="background:${c}"></i>${text}`
    + (sel ? `<input type="color" class="wl-color" value="${c}" data-wire="${key}">` : '')
    + ((sel && moved) ? `<button type="button" class="wl-reset" data-wire="${key}" title="ドラッグで動かした端の位置を元に戻す">位置を戻す</button>` : '')
    + `</span>`;
}

/** CANH / CANL の凡例（SN65HVD230 と USB-CAN が両方出ているときだけ） */
function busLegend(mod) {
  if (!busOn(mod)) return '';
  return legendItem('CANH', 'CANH → USB-CAN (H)') + legendItem('CANL', 'CANL → USB-CAN (L)');
}

/** USB の線の凡例（写真ビューに出ている線だけ） */
function usbLegend() {
  let out = boardShown() ? legendItem(USB_NUCLEO_KEY, 'USB：PC → NUCLEO') : '';
  if (adapterShown()) out += legendItem(USB_CAN_KEY, 'USB：PC → USB-CAN');
  return out;
}

function renderWireLegend(mod) {
  let box = document.getElementById('wireLegend');
  if (!box) {
    box = document.createElement('div');
    box.id = 'wireLegend';
    box.className = 'wire-legend';
    const tools = document.querySelector('.photo-tools');
    if (tools) tools.parentNode.insertBefore(box, tools.nextSibling);
  }
  box.style.display = '';
  box.innerHTML = ((mod && mod.wire) || []).map((w) =>
    legendItem(w.module, `${w.module} → ${w.conn}-${w.connPin} (${(w.nucleoSignal || '').split(' ')[0]})`)).join('')
    + (mod ? adapterGroundLegend(mod) : '')
    + (mod ? busLegend(mod) : '')
    + usbLegend();

  box.querySelectorAll('.wl-item').forEach((el) => {
    el.addEventListener('click', (ev) => {
      const t = ev.target;
      if (t && t.classList && (t.classList.contains('wl-color') || t.classList.contains('wl-reset'))) return;
      const name = el.dataset.wire;
      selectedWire = selectedWire === name ? null : name;
      refreshWiringAll();
    });
  });

  box.querySelectorAll('.wl-reset').forEach((btn) => {
    btn.addEventListener('click', () => {
      delete wireEnds[btn.dataset.wire];
      saveWireEnds();
      refreshWiringAll();
    });
  });

  box.querySelectorAll('.wl-color').forEach((inp) => {
    inp.addEventListener('input', () => {
      const name = inp.dataset.wire;
      wireColors[name] = inp.value;
      try { localStorage.setItem(COLOR_KEY, JSON.stringify(wireColors)); } catch {}
      const svgEl = document.querySelector('#photoview svg');
      if (svgEl) {
        svgEl.querySelectorAll('path[data-wire="' + name + '"]').forEach((p) => p.setAttribute('stroke', inp.value));
        svgEl.querySelectorAll('circle[data-wire="' + name + '"]').forEach((c) => c.setAttribute('fill', inp.value));
      }
      const sw = document.querySelector('.wl-item.sel i');
      if (sw) sw.style.background = inp.value;
    });
  });
}

function refreshWiringAll() {
  const mod = modulesCache.find((m) => m.id === wiringModuleId);
  if (!mod) {
    if (typeof redrawPhoto === 'function') redrawPhoto();
    return;
  }
  renderPhotoView(document.getElementById('photoview'), null, mod);
  // 再描画後にもう一度選択状態を反映
  const svg = document.querySelector('#photoview svg');
  if (svg) {
    const g = svg.querySelector('.wiring-layer');
    if (g) g.innerHTML = g.innerHTML;
  }
}

/* ---------- menu ---------- */

function openModuleMenu(x, y) {
  let menu = document.getElementById('modMenu');
  if (!menu) {
    menu = document.createElement('div');
    menu.id = 'modMenu';
    menu.className = 'mod-menu';
    document.body.appendChild(menu);
    menu.addEventListener('mouseenter', () => {
      if (menuTimer) { clearTimeout(menuTimer); menuTimer = null; }
    });
    menu.addEventListener('mouseleave', () => {
      menuTimer = setTimeout(hideModuleMenu, 350);
    });
  }
  // 既に開いているなら位置も中身も変えない（クリックできるように）
  if (menu.style.display === 'block') return;

  menu.innerHTML = [
    '<div class="mm-head">接続するモジュール</div>',
    /* USB でつながる機器（USB-CAN）は自動で出すので、メニューには載せない */
    ...modulesCache.filter((m) => m.kind !== 'usb-adapter').map((m) => `<button data-mod="${m.id}">${m.name}<span>${m.title || ''}</span></button>`),
    wiringModuleId ? `<button class="mm-tune" data-act="tune">ピン位置調整${pinEditMode ? '（終了）' : ''}</button>` : '',
    wiringModuleId ? '<button data-mod="" class="mm-clear">結線を消す</button>' : '',
  ].join('');
  menu.style.left = `${Math.min(x + 16, window.innerWidth - 250)}px`;
  menu.style.top = `${Math.min(y + 16, window.innerHeight - 170)}px`;
  menu.style.display = 'block';

  menu.querySelectorAll('button[data-mod]').forEach((b) => {
    b.addEventListener('click', async () => {
      const id = b.dataset.mod || null;
      const mod = modulesCache.find((m) => m.id === id) || null;
      hideModuleMenu();
      if (mod) {
        const ready = await ensureFirmware(mod);
        if (!ready) return;
      }
      if (id !== wiringModuleId) setBusLinked(false); // モジュールを替えたら USB-CAN との結線は外す
      wiringModuleId = id;
      renderPhotoView(document.getElementById('photoview'), null, mod);
      if (window.updatePinTable) window.updatePinTable();
    });
  });

  const tune = menu.querySelector('button[data-act="tune"]');
  if (tune) {
    tune.addEventListener('click', () => {
      pinEditMode = !pinEditMode;
      hideModuleMenu();
      refreshWiringAll();
    });
  }
}

/**
 * CAN モジュール / USB-CAN の写真の上で出す「結線相手」のメニュー。
 * side: 'module'（CAN モジュール）/ 'adapter'（USB-CAN）
 */
function openLinkMenu(side, x, y) {
  let menu = document.getElementById('modMenu');
  if (!menu) { openModuleMenu(x, y); hideModuleMenu(); menu = document.getElementById('modMenu'); }
  if (menu.style.display === 'block') return;

  const mod = currentModule();
  const rows = [];
  if (side === 'module') {
    rows.push(`<div class="mm-head">${mod ? mod.name : 'モジュール'} の結線相手</div>`);
    if (!isCanBusModule(mod)) rows.push('<div class="mm-note">このモジュールには CAN バス（CANH / CANL）がありません</div>');
    else if (!adapterPresent) rows.push('<div class="mm-note">結線できる相手がありません（USB-CAN が USB で見えていません）</div>');
    else rows.push(`<button data-link="on"${busLinked ? ' class="mm-on"' : ''}>${busLinked ? '✓ ' : ''}USB-CAN (candleLight)<span>CANH ↔ H、CANL ↔ L、GND（NUCLEO と共通）</span></button>`);
  } else {
    rows.push('<div class="mm-head">USB-CAN の結線相手</div>');
    if (!isCanBusModule(mod)) rows.push('<div class="mm-note">結線できる相手がありません（NUCLEO の上のメニューで CAN モジュールを選ぶ）</div>');
    else rows.push(`<button data-link="on"${busLinked ? ' class="mm-on"' : ''}>${busLinked ? '✓ ' : ''}${mod.name}<span>H ↔ CANH、L ↔ CANL、GND（NUCLEO と共通）</span></button>`);
  }
  if (busLinked) rows.push('<button data-link="off" class="mm-clear">結線を外す</button>');
  menu.innerHTML = rows.join('');
  menu.style.left = `${Math.min(x + 16, window.innerWidth - 270)}px`;
  menu.style.top = `${Math.min(y + 16, window.innerHeight - 150)}px`;
  menu.style.display = 'block';

  menu.querySelectorAll('button[data-link]').forEach((b) => {
    b.addEventListener('click', () => {
      setBusLinked(b.dataset.link === 'on');
      hideModuleMenu();
      refreshWiringAll();
    });
  });
}

function hideModuleMenu() {
  const menu = document.getElementById('modMenu');
  if (menu) menu.style.display = 'none';
  if (menuTimer) { clearTimeout(menuTimer); menuTimer = null; }
}

/* ---------- 専用ファームの確認と書き込み ---------- */

async function ensureFirmware(mod) {
  const req = mod.requires;
  if (!req || req.firmware !== 'can') return true;

  let fw = null;
  try { fw = await (await fetch('/api/firmware')).json(); } catch {}
  if (fw && fw.can) return true;

  const ok = window.confirm(
    `${mod.name} を使うには、NUCLEO に CAN 対応の専用プログラムが必要です。\n\n`
    + `現在のファーム: ${fw && fw.fwVersion ? fw.fwVersion : '不明'}\n`
    + `CAN 対応: ${fw && fw.can ? 'あり' : 'なし'}\n\n`
    + `今から書き込みますか？（NUCLEO は USB 接続したまま）`
  );
  if (!ok) return false;

  setFirmwareStatus('書き込み中…');
  try {
    const r = await fetch('/api/firmware/flash', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: true }),
    });
    const j = await r.json();
    if (!r.ok) { setFirmwareStatus(`失敗: ${j.message || j.error || r.status}`); return false; }
  } catch (e) {
    setFirmwareStatus(`失敗: ${e.message}`);
    return false;
  }

  for (let i = 0; i < 60; i++) {
    await new Promise((res) => setTimeout(res, 1000));
    let st = null;
    try { st = await (await fetch('/api/firmware/flash')).json(); } catch { continue; }
    if (st.state === 'done') {
      setFirmwareStatus('書き込み完了。再接続を待っています…');
      await waitFirmwareCan(30);
      return true;
    }
    if (st.state === 'failed') {
      setFirmwareStatus(`失敗: ${st.error || 'unknown'}`);
      return false;
    }
  }
  setFirmwareStatus('タイムアウト');
  return false;
}

async function waitFirmwareCan(seconds) {
  for (let i = 0; i < seconds; i++) {
    await new Promise((res) => setTimeout(res, 1000));
    try {
      const fw = await (await fetch('/api/firmware')).json();
      if (fw.can) { setFirmwareStatus('CAN 対応ファームを確認しました'); return true; }
    } catch {}
  }
  return false;
}

function setFirmwareStatus(text) {
  let el = document.getElementById('fwStatus');
  if (!el) {
    el = document.createElement('div');
    el.id = 'fwStatus';
    el.className = 'fw-status';
    const tools = document.querySelector('.photo-tools');
    if (tools) tools.parentNode.insertBefore(el, tools.nextSibling);
  }
  el.textContent = text;
  el.style.display = text ? 'block' : 'none';
}

function bindModuleMenu() {
  const host = document.getElementById('photoview');
  if (!host) return;
  host.addEventListener('mousemove', (ev) => {
    if (window.__dragging) return;
    const menu = document.getElementById('modMenu');
    if (menu && menu.style.display === 'block') return; // 開いていたら何もしない

    // CAN モジュール / USB-CAN の写真の上では「結線相手」のメニュー
    const t = ev.target;
    if (t && t.matches && t.matches('image.adapter-img')) { openLinkMenu('adapter', ev.clientX, ev.clientY); return; }
    if (t && t.matches && t.matches('image.mod-img')) { openLinkMenu('module', ev.clientX, ev.clientY); return; }

    // ボード画像の上だけ「接続するモジュール」のメニューを出す
    const img = host.querySelector('image.board-img');
    if (img) {
      const r = img.getBoundingClientRect();
      if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) {
        return;
      }
    }
    openModuleMenu(ev.clientX, ev.clientY);
  });
  host.addEventListener('mouseleave', () => {
    menuTimer = setTimeout(hideModuleMenu, 600);
  });
  document.addEventListener('mousedown', (ev) => {
    const menu = document.getElementById('modMenu');
    if (menu && menu.style.display === 'block' && !menu.contains(ev.target)) hideModuleMenu();
  });
}

/* 凡例以外をクリックしたら選択解除（全配線を通常表示に戻す） */
document.addEventListener('mousedown', (ev) => {
  if (!selectedWire) return;
  const lg = document.getElementById('wireLegend');
  if (lg && lg.contains(ev.target)) return;
  selectedWire = null;
  if (typeof refreshWiringAll === 'function') refreshWiringAll();
});

/** 接続し直したときは結線とモジュール表示をリセットする */
window.resetWiring = () => {
  wiringModuleId = null;
  setBusLinked(false);
  selectedWire = null;
  const host = document.getElementById('photoview');
  if (host) renderPhotoView(host, null, null);
};

/* ---------------- 結線の共通部品（線の描画・端のドラッグ） ----------------
 * 凡例で線を選ぶと、その線の両端の丸をドラッグで動かせる。
 * 動かした量は「計算した位置からのずれ」として線ごとに保存する（busdojo.wireends）。
 * ずれで持つので、ボードやモジュールを動かしても端は一緒についてくる。 */
const USB_NUCLEO_KEY = 'USB-NUCLEO';
const USB_CAN_KEY = 'USB-CAN';
const WIRE_ENDS_KEY = 'busdojo.wireends';
let wireEnds = {};
try { wireEnds = JSON.parse(localStorage.getItem(WIRE_ENDS_KEY) || '{}') || {}; } catch {}

function saveWireEnds() {
  try { localStorage.setItem(WIRE_ENDS_KEY, JSON.stringify(wireEnds)); } catch {}
}

/** 計算した位置に、保存したずれを足す */
function wireEnd(key, which, pt) {
  const d = wireEnds[key] && wireEnds[key][which];
  return d ? { x: pt.x + d.x, y: pt.y + d.y } : pt;
}

/** 線の形。auto＝ボードとモジュールの結線（横に膨らむ。真上・真下なら縦）、usb＝PC からの USB（縦に膨らむ） */
function curveD(kind, f, t) {
  if (kind === 'usb') {
    const my = (f.y + t.y) / 2;
    return `M ${f.x} ${f.y} C ${f.x} ${my}, ${t.x} ${my}, ${t.x} ${t.y}`;
  }
  if (Math.abs(t.x - f.x) < 40) {
    const dyv = Math.max(70, Math.abs(t.y - f.y) * 0.35);
    const dirY = t.y >= f.y ? 1 : -1;
    return `M ${f.x} ${f.y} C ${f.x} ${f.y + dirY * dyv}, ${t.x} ${t.y - dirY * dyv}, ${t.x} ${t.y}`;
  }
  const dx = Math.max(70, Math.abs(t.x - f.x) * 0.45);
  const dir = t.x >= f.x ? 1 : -1;
  return `M ${f.x} ${f.y} C ${f.x + dir * dx} ${f.y}, ${t.x - dir * dx} ${t.y}, ${t.x} ${t.y}`;
}

/**
 * 1 本の線を描く。選択中は太く、両端の丸がドラッグできる（class="wire-end"）。
 * o: { key, from, to, curve, dash, width, selWidth, r, tagFrom, tagTo, mid }
 */
function drawWire(o) {
  const key = o.key;
  const from = wireEnd(key, 'from', o.from);
  const to = wireEnd(key, 'to', o.to);
  const color = wireColor(key);
  const on = selectedWire === key;
  const dim = selectedWire && !on;
  const width = on ? (o.selWidth || 11) : (o.width || 6);
  const op = dim ? 0.22 : 0.95;
  const r = on ? 13 : (o.r || 8);
  const dash = o.dash ? ` stroke-dasharray="${o.dash}"` : '';
  const curve = o.curve || 'auto';
  const end = (which, p, base) => `<circle class="${on ? 'wire-end' : ''}" data-wire="${key}" data-end="${which}" data-curve="${curve}"`
    + ` data-bx="${base.x}" data-by="${base.y}" cx="${p.x}" cy="${p.y}" r="${r}" fill="${color}" opacity="${op}"`
    + `${on ? ' stroke="#ffffff" stroke-width="2" vector-effect="non-scaling-stroke"' : ''}/>`;
  let out = `<path class="wire${on ? ' sel' : ''}" data-wire="${key}" data-curve="${curve}" d="${curveD(curve, from, to)}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round"${dash} opacity="${op}" vector-effect="non-scaling-stroke"/>`;
  if (o.mid) {
    /* ラベルは始点寄り（30%）に置く。中央だとモジュールの状態表示に重なる */
    out += `<text x="${from.x + (to.x - from.x) * 0.3 + 10}" y="${from.y + (to.y - from.y) * 0.3}" class="${o.midColor ? 'pin-tag' : 'pv-label'}" text-anchor="middle" fill="${o.midColor ? color : '#9db0c4'}" opacity="${op}">${o.mid}</text>`;
  }
  out += end('from', from, o.from) + end('to', to, o.to);
  if (on) {
    if (o.tagFrom) out += `<text x="${from.x}" y="${from.y - 20}" class="pin-tag" text-anchor="middle" fill="${color}">${o.tagFrom}</text>`;
    if (o.tagTo) out += `<text x="${to.x}" y="${to.y - 20}" class="pin-tag" text-anchor="middle" fill="${color}">${o.tagTo}</text>`;
  }
  return out;
}

/** USB-CAN アダプタの写真の位置と大きさ（結線図と写真ビューの USB 線で共通） */
function adapterRect() {
  const w = 420;
  /* モジュールの位置には連動しない（USB-CAN は USB-CAN だけで動かす） */
  return {
    x: MOD_X + MOD_W + 90 + adapterOffset.x,
    y: MOD_Y + 40 + adapterOffset.y,
    w,
    h: Math.round(w * 409 / 900),
  };
}

/** NUCLEO の写真を出すか（ボードが USB で見えている。まだ分からない間は出す） */
function boardShown() {
  return window.__lastBoardPresent !== false;
}

/** アダプタの写真が出ているか（USB-CAN を USB で検出している。モジュールの選択には関係ない） */
function adapterShown() {
  return adapterPresent;
}

/** 選択中の線の端をドラッグで動かす。凡例以外のクリックで選択を外す処理より先に受ける */
document.addEventListener('mousedown', (ev) => {
  const c = ev.target && ev.target.closest ? ev.target.closest('circle.wire-end') : null;
  if (!c) return;
  ev.preventDefault();
  ev.stopPropagation();
  const svg = c.ownerSVGElement;
  if (!svg) return;
  const key = c.dataset.wire;
  const which = c.dataset.end;
  const curve = c.dataset.curve || 'auto';
  const bx = Number(c.dataset.bx);
  const by = Number(c.dataset.by);
  const sel = (k) => '[data-wire="' + k + '"]';
  const path = svg.querySelector('path' + sel(key));
  const other = svg.querySelector('circle' + sel(key) + '[data-end="' + (which === 'from' ? 'to' : 'from') + '"]');
  const toSvg = (e) => {
    const p = svg.createSVGPoint();
    p.x = e.clientX;
    p.y = e.clientY;
    return p.matrixTransform(svg.getScreenCTM().inverse());
  };
  window.__dragging = true;

  const onMove = (e) => {
    const q = toSvg(e);
    c.setAttribute('cx', q.x);
    c.setAttribute('cy', q.y);
    if (path && other) {
      const op = { x: Number(other.getAttribute('cx')), y: Number(other.getAttribute('cy')) };
      path.setAttribute('d', which === 'from' ? curveD(curve, q, op) : curveD(curve, op, q));
    }
    if (!wireEnds[key]) wireEnds[key] = {};
    wireEnds[key][which] = { x: Math.round(q.x - bx), y: Math.round(q.y - by) };
  };
  const onUp = () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    window.__dragging = false;
    saveWireEnds();
    refreshWiringAll();
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}, true);

/* ---------- 右のピンの表の行にマウスを置いたとき、写真の上のピンを光らせる ---------- */

window.clearBoardPin = () => {
  document.querySelectorAll('#photoview svg g.pin-hover').forEach((g) => g.remove());
};

/** 写真の上の NUCLEO のピン（conn-n）に光る輪と名前を出す。写真に無いピンなら false */
window.highlightBoardPin = (conn, n, label) => {
  window.clearBoardPin();
  const svg = document.querySelector('#photoview svg');
  if (!svg || !window.__photoBoxes || !boardShown()) return false;
  const p = boardPinXY(window.__photoBoxes, conn, n);
  return drawPinHover(svg, p, label);
};

/** 写真の上の 1 点に、光る輪と名前を出す（ピンの表の行にマウスを置いたとき） */
function drawPinHover(svg, p, label) {
  if (!svg || !p) return false;
  const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  g.setAttribute('class', 'pin-hover');
  g.innerHTML = `<circle class="ph-ring" cx="${p.x}" cy="${p.y}" r="34"/>`
    + `<circle class="ph-dot" cx="${p.x}" cy="${p.y}" r="13"/>`
    + `<text class="ph-label" x="${p.x + 48}" y="${p.y + 15}"></text>`;
  g.querySelector('text').textContent = label;
  svg.appendChild(g);
  return true;
}

/* ---------- 右側の欄：CAN モジュール・USB-CAN を選んだときの情報とピンの表 ---------- */

const PIN_ALIASES = { '3.3V': ['3V3'], '3V3': ['3.3V'] };

/** 機器（'module' / 'adapter'）の写真の上のピンの位置 */
function devicePinXY(kind, name) {
  const names = [name, ...(PIN_ALIASES[name] || [])];
  if (kind === 'module') {
    const mod = currentModule();
    if (!mod) return null;
    for (const n of names) { const p = modulePinXY(mod, n); if (p) return p; }
    return null;
  }
  const a = modulesCache.find((m) => m.id === 'candlelight');
  if (!a) return null;
  const r = adapterRect();
  for (const n of names) { const p = pinXYIn(a, n, r.x, r.y, r.w / (a.photoW || 900)); if (p) return p; }
  return null;
}

window.highlightDevicePin = (kind, name, label) => {
  window.clearBoardPin();
  return drawPinHover(document.querySelector('#photoview svg'), devicePinXY(kind, name), label);
};

function escHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** 機器の欄の中身（HTML）。行は data-pin に名前を持つ */
function devicePaneHtml(kind) {
  const mod = currentModule();
  const adapter = modulesCache.find((m) => m.id === 'candlelight');
  const dev = kind === 'module' ? mod : adapter;
  if (!dev) return '<div class="hint">機器の情報がありません</div>';
  const linked = busOn(mod);
  const badgeSel = kind === 'module' ? '.module-badge text' : '.adapter-badge text';
  const badge = document.querySelector(`#photoview ${badgeSel}`);
  const rows = [];
  const row = (name, note, to) => rows.push(
    `<tr class="pin-row${to ? ' hl' : ''}" data-pin="${escHtml(name)}"><td>${escHtml(name)}</td><td class="pin-note">${escHtml(note || '')}</td>`
    + `<td class="conn-to">${to ? `→ ${escHtml(to)}` : ''}</td></tr>`);
  if (kind === 'module') {
    for (const p of dev.headerPins || []) {
      const w = (dev.wire || []).find((x) => x.module === p.name);
      row(p.name, p.note || ({ pwr: '電源', in: '入力', out: '出力' }[p.dir] || ''), w ? `NUCLEO ${w.conn}-${w.connPin} ${(w.nucleoSignal || '').split(' ')[0]}` : '');
    }
    const toAdapter = { CANH: 'H', CANL: 'L' };
    for (const p of dev.busPins || []) row(p.name, p.note, linked && toAdapter[p.name] ? `USB-CAN ${toAdapter[p.name]}` : '');
  } else {
    const toModule = { H: 'CANH', L: 'CANL' };
    const gw = dev.groundWire;
    for (const p of dev.busPins || []) {
      let to = '';
      if (linked && toModule[p.name]) to = `${mod.name} ${toModule[p.name]}`;
      else if (linked && gw && p.name === gw.module) to = `NUCLEO ${gw.conn}-${gw.connPin} GND`;
      row(p.name, p.note, to);
    }
  }
  const info = [
    ['種類', dev.title], ['チップ', dev.chipMarking], ['電源', dev.supply], ['速度', dev.bitrate],
    ['状態', badge ? badge.textContent.replace(/\s*\/\s*\d+ tick 前/, '') : ''],
    kind === 'module' ? ['USB-CAN', linked ? '結線している' : '結線していない（写真の上のメニューで結線相手を選ぶ）']
      : ['CAN モジュール', linked ? `${mod.name} と結線している` : '結線していない（写真の上のメニューで結線相手を選ぶ）'],
  ].filter(([, v]) => v);
  return `<div class="dev-head"><b>${escHtml(dev.name)}</b></div>`
    + `<table class="dev-info">${info.map(([k, v]) => `<tr><th>${escHtml(k)}</th><td>${escHtml(v)}</td></tr>`).join('')}</table>`
    + `<div class="conn-head"><b>ピン</b> <span>行にマウスを置くと、写真の上のピンが光ります</span></div>`
    + `<table class="conn-table dev-pins"><thead><tr><th>名前</th><th>説明</th><th>結線</th></tr></thead><tbody>${rows.join('')}</tbody></table>`
    + ((dev.notes || []).length ? `<div class="conn-head"><b>注意</b></div><ul class="dev-notes">${dev.notes.map((n) => `<li>${escHtml(n)}</li>`).join('')}</ul>` : '');
}

/** 右側の欄に機器の情報を出す（photoview.js の選択から呼ぶ）。中身が変わったときだけ描き直す */
window.renderDevicePane = (kind) => {
  const box = document.getElementById('pane-dev');
  if (!box) return;
  const html = (kind === 'module' || kind === 'adapter') ? devicePaneHtml(kind) : '';
  if (box.__html === html) return;
  box.__html = html;
  box.innerHTML = html;
  box.querySelectorAll('tr.pin-row').forEach((tr) => {
    tr.addEventListener('mouseenter', () => {
      const ok = window.highlightDevicePin(kind, tr.dataset.pin, tr.dataset.pin);
      tr.classList.toggle('no-photo', !ok);
    });
    tr.addEventListener('mouseleave', () => window.clearBoardPin());
  });
};
