'use strict';
/**
 * 実機写真の上にコネクタ枠を重ねるビュー。
 * 枠はドラッグで動かせて、位置は localStorage に保存される。
 */

const PHOTO_SRC = '/boards/nucleo-g474re-photo.jpg';
const PHOTO_W = 1000;
const PHOTO_H = 1266;
const PHOTO_KEY = 'busdojo.photomap.v4';
const MOD_X = 1050, MOD_Y = 170, MOD_W = 340;
let boardOffset = { x: 0, y: 0 };
let modOffset = { x: 0, y: 0 };
let pcOffset = { x: 0, y: 0 };
try {
  const saved = JSON.parse(localStorage.getItem('busdojo.offsets') || 'null');
  if (saved && saved.board) boardOffset = saved.board;
  if (saved && saved.mod) modOffset = saved.mod;
  if (saved && saved.pc) pcOffset = saved.pc;
} catch {}
window.__boardOffset = boardOffset;
window.__modOffset = modOffset;

const PHOTO_DEFAULT = [  { id: 'CN7',  label: 'CN7',  x: 2,   y: 505, w: 60, h: 745, kind: 'morpho' },
  { id: 'CN10', label: 'CN10', x: 872, y: 500, w: 62, h: 745, kind: 'morpho' },
  { id: 'CN6',  label: 'CN6',  x: 148, y: 795, w: 28, h: 215, kind: 'power' },
  { id: 'CN8',  label: 'CN8',  x: 148, y: 1005, w: 28, h: 235, kind: 'analog' },
  { id: 'CN5',  label: 'CN5',  x: 798, y: 515, w: 30, h: 235, kind: 'can' },
  { id: 'CN9',  label: 'CN9',  x: 798, y: 755, w: 30, h: 290, kind: 'uart' }
];

const PIN_COUNTS = { CN7: 38, CN10: 38, CN6: 8, CN8: 6, CN9: 8, CN5: 10 };
let showPins = true;

function pinLayout(box) {
  const n = PIN_COUNTS[box.id] || 0;
  if (!n) return [];
  const out = [];
  const vertical = box.h >= box.w;
  const double = box.id === 'CN7' || box.id === 'CN10';

  if (double) {
    const rows = Math.ceil(n / 2);
    for (let i = 0; i < rows; i++) {
      const t = rows === 1 ? 0.5 : (i + 0.5) / rows;
      const y = box.y + t * box.h;
      out.push({ x: box.x + box.w * 0.32, y });
      out.push({ x: box.x + box.w * 0.68, y });
    }
  } else {
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      out.push({
        x: vertical ? box.x + box.w / 2 : box.x + t * box.w,
        y: vertical ? box.y + t * box.h : box.y + box.h / 2,
      });
    }
  }
  return out.slice(0, n);
}

function loadPhotoMap() {
  try {
    const saved = JSON.parse(localStorage.getItem(PHOTO_KEY) || '{}');
    return PHOTO_DEFAULT.map((d) => ({ ...d, ...(saved[d.id] || {}) }));
  } catch {
    return PHOTO_DEFAULT.slice();
  }
}

function savePhotoMap(boxes) {
  const obj = {};
  for (const b of boxes) obj[b.id] = { x: b.x, y: b.y, w: b.w, h: b.h };
  try { localStorage.setItem(PHOTO_KEY, JSON.stringify(obj)); } catch {}
}

async function loadPhotoProfile() {
  try {
    const r = await fetch('/boards/nucleo-g474re-photo.json?t=' + Date.now());
    if (r.ok) {
      const p = await r.json();
      if (Array.isArray(p.boxes) && p.boxes.length) return p;
    }
  } catch {}
  return null;
}

function renderPhotoView(container, profileBoxes, mod) {
  if (!container) return;
  const boxes = (profileBoxes || loadPhotoMap()).map((b) => ({ ...b }));
  /* NUCLEO が USB に見えないときは、ボードの写真・枠・モジュールの結線を出さない（USB-CAN だけのときも PC と USB-CAN は出す） */
  const board = typeof boardShown === 'function' ? boardShown() : true;
  if (!board) mod = null;
  const pad = 60;
  /* 表示範囲：PC の箱は必ず入れる。ボードは出すときだけ */
  const pcX = 300 + boardOffset.x + pcOffset.x;
  const pcY = -290 + boardOffset.y + pcOffset.y;
  let minX = pcX;
  let minY = pcY - 70;
  let maxX = pcX + 340;
  let maxY = pcY + 170;
  if (board) {
    minX = Math.min(minX, boardOffset.x);
    minY = Math.min(minY, boardOffset.y);
    maxX = Math.max(maxX, boardOffset.x + PHOTO_W);
    maxY = Math.max(maxY, boardOffset.y + PHOTO_H);
  }
  if (mod) {
    const mh = Math.round(MOD_W * (mod.photoH || 900) / (mod.photoW || 527));
    minX = Math.min(minX, MOD_X + modOffset.x);
    minY = Math.min(minY, MOD_Y + modOffset.y);
    maxX = Math.max(maxX, MOD_X + modOffset.x + MOD_W);
    maxY = Math.max(maxY, MOD_Y + modOffset.y + mh);
  }
  /* USB-CAN は USB で見えたら出す（モジュールの選択に関係なく）。バッジの分（上 96）も入れる */
  if (window.__adapterPresent && typeof adapterRect === 'function') {
    const a = adapterRect();
    minX = Math.min(minX, a.x);
    minY = Math.min(minY, a.y - 100);
    maxX = Math.max(maxX, a.x + a.w + 40);
    maxY = Math.max(maxY, a.y + a.h + 40);
  }
  /* 線の端をドラッグで外側へ動かしたときに切れないよう、動かした量だけ表示範囲を広げる */
  if (typeof wireEnds === 'object' && wireEnds) {
    let extra = 0;
    for (const k of Object.keys(wireEnds)) {
      for (const e of Object.values(wireEnds[k] || {})) extra = Math.max(extra, Math.abs(e.x || 0), Math.abs(e.y || 0));
    }
    minX -= extra; minY -= extra; maxX += extra; maxY += extra;
  }
  const vb = window.__freezeVB || `${minX - pad} ${minY - pad} ${maxX - minX + pad * 2} ${maxY - minY + pad * 2}`;

  let svg = `<svg class="board-svg photo-svg" viewBox="${vb}" xmlns="http://www.w3.org/2000/svg">`;
  if (board) svg += `<image class="board-img" href="${PHOTO_SRC}?v=${Date.now()}" x="${boardOffset.x}" y="${boardOffset.y}" width="${PHOTO_W}" height="${PHOTO_H}"/>`;

  for (const b of (board ? boxes : [])) {
    const ox = b.x + boardOffset.x;
    const oy = b.y + boardOffset.y;
    svg += `<g class="pv-box pv-${b.kind}" data-id="${b.id}">`;
    svg += `<rect class="pv-body" x="${ox}" y="${oy}" width="${b.w}" height="${b.h}" rx="3"/>`;
    const hx = Math.min(ox + b.w - 11, PHOTO_W - 24);
    const hy = Math.min(oy + b.h - 11, PHOTO_H - 24);
    svg += `<rect class="pv-handle" data-handle="1" x="${hx}" y="${hy}" width="22" height="22" rx="2"/>`;
    svg += `<text class="pv-label" x="${ox + b.w / 2}" y="${oy - 6}" text-anchor="middle">${b.label}</text>`;
    if (showPins) {
      for (const p of pinLayout(b)) {
        svg += `<circle class="pv-pin" cx="${(p.x + boardOffset.x).toFixed(1)}" cy="${(p.y + boardOffset.y).toFixed(1)}" r="5"/>`;
      }
    }
    svg += `</g>`;
  }

  if (board) svg += `<text class="pv-hint" x="8" y="${PHOTO_H - 8}">枠はドラッグで移動できます。「配置を保存」で確定。</text>`;
  if (typeof adapterSvg === 'function') svg += adapterSvg();
  svg += pcAndUsbSvg();
  svg += `</svg>`;

  container.innerHTML = svg;
  const svgEl = container.querySelector('svg');
  if (svgEl) {
    const wpx = maxX - minX + pad * 2;
    const hpx = maxY - minY + pad * 2;
    const k = 0.42 * (typeof pvZoom === 'number' ? pvZoom : 1);
    svgEl.style.width = Math.round(wpx * k) + 'px';
    svgEl.style.height = Math.round(hpx * k) + 'px';
    svgEl.style.maxWidth = 'none';
  }
  bindPhotoDrag(container, boxes);
  window.__photoBoxes = boxes;
  if (mod && typeof renderWiringSvg === 'function') {
    renderWiringSvg(boxes, mod, container);
  } else if (typeof renderWireLegend === 'function') {
    renderWireLegend(null); /* モジュールが無くても USB の線の凡例は出す */
  }
  /* USB の線はアダプタの写真より手前に出す（端の丸をつかめるように） */
  const usbWires = svgEl && svgEl.querySelector('.usb-wires');
  if (usbWires) svgEl.appendChild(usbWires);
  bindImageDrag(container, mod);
}

function redrawPhoto() {
  const host = document.getElementById('photoview');
  if (!host) return;
  const mod = (typeof modulesCache !== 'undefined' && wiringModuleId)
    ? modulesCache.find((m) => m.id === wiringModuleId)
    : null;
  renderPhotoView(host, null, mod);
}

function bindImageDrag(container, mod) {
  const svg = container.querySelector('svg');
  if (!svg) return;

  const startDrag = (ev, kind) => {
    ev.preventDefault();
    window.__dragging = true;
    const rect = svg.getBoundingClientRect();
    const vbb = svg.viewBox.baseVal;
    window.__freezeVB = `${vbb.x} ${vbb.y} ${vbb.width} ${vbb.height}`;
    const sx = vbb.width / rect.width;
    const sy = vbb.height / rect.height;
    const x0 = ev.clientX;
    const y0 = ev.clientY;
    const base = kind === 'board' ? { ...boardOffset }
      : kind === 'module' ? { ...modOffset }
      : kind === 'pc' ? { ...pcOffset }
      : { ...(window.__adapterOffset || { x: 0, y: 0 }) };

    const onMove = (e) => {
      const dx = (e.clientX - x0) * sx;
      const dy = (e.clientY - y0) * sy;
      if (kind === 'board') {
        boardOffset = { x: Math.round(base.x + dx), y: Math.round(base.y + dy) };
        window.__boardOffset = boardOffset;
      } else if (kind === 'module') {
        modOffset = { x: Math.round(base.x + dx), y: Math.round(base.y + dy) };
        window.__modOffset = modOffset;
      } else if (kind === 'pc') {
        pcOffset = { x: Math.round(base.x + dx), y: Math.round(base.y + dy) };
      } else if (typeof setAdapterOffset === 'function') {
        setAdapterOffset({ x: Math.round(base.x + dx), y: Math.round(base.y + dy) });
      }
      redrawPhoto();
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.__dragging = false;
      window.__freezeVB = null;
      redrawPhoto();
      try { localStorage.setItem('busdojo.offsets', JSON.stringify({ board: boardOffset, mod: modOffset, pc: pcOffset })); } catch {}
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const boardImg = svg.querySelector('image.board-img');
  if (boardImg) boardImg.addEventListener('mousedown', (ev) => startDrag(ev, 'board'));
  /* USB-CAN の写真も mod-img を持つので除く（取り違えると、USB-CAN をつかんだときにモジュールも動く） */
  const modImg = svg.querySelector('image.mod-img:not(.adapter-img)');
  if (modImg) modImg.addEventListener('mousedown', (ev) => startDrag(ev, 'module'));
  const pcBox = svg.querySelector('.pc-block');
  if (pcBox) pcBox.addEventListener('mousedown', (ev) => startDrag(ev, 'pc'));
  const adapterImg = svg.querySelector('image.adapter-img');
  if (adapterImg) adapterImg.addEventListener('mousedown', (ev) => startDrag(ev, 'adapter'));
}

/* NUCLEO の USB コネクタ（CN1・ST-LINK）の位置。写真座標（1000×1266）で、コネクタの口の上端 */
const NUCLEO_USB_XY = { x: 470, y: 90 };

function pcAndUsbSvg() {
  const px = 300 + boardOffset.x + pcOffset.x;
  const py = -290 + boardOffset.y + pcOffset.y;
  const pw = 340;
  const ph = 170;

  /* PC の箱。暗い背景でも目立つよう、明るい縁・画面の色・大きめの文字にする */
  let out = `<g class="pc-block">`
    + `<rect x="${px}" y="${py}" width="${pw}" height="${ph}" rx="14" fill="#223244" stroke="#9fb6cc" stroke-width="3" vector-effect="non-scaling-stroke"/>`
    + `<rect x="${px + 24}" y="${py + 20}" width="${pw - 48}" height="${ph - 74}" rx="6" fill="#123a5e" stroke="#5fb0ff" stroke-width="2" vector-effect="non-scaling-stroke"/>`
    + `<text x="${px + pw / 2}" y="${py + 20 + (ph - 74) / 2 + 9}" text-anchor="middle" font-size="26" font-weight="700" fill="#cfe6ff" style="font-family: var(--mono)">BusDojo</text>`
    + `<text x="${px + pw / 2}" y="${py + ph - 20}" text-anchor="middle" font-size="30" font-weight="700" fill="#ffffff" style="font-family: var(--mono)">PC</text>`
    + `</g>`;

  /* USB の線は凡例で選ぶと強調でき、両端をドラッグで動かせる（wiring.js の drawWire） */
  const usb = (key, from, to) => drawWire({
    key, from, to, curve: 'usb', dash: '16 10', width: 6, selWidth: 11, r: 7, mid: 'USB',
  });
  let wires = '';

  /* PC → NUCLEO（USB）。NUCLEO が見えているときだけ */
  if (boardShown()) wires += usb(USB_NUCLEO_KEY, { x: px + 20, y: py + ph },
    { x: NUCLEO_USB_XY.x + boardOffset.x, y: NUCLEO_USB_XY.y + boardOffset.y });

  /* PC → USB-CAN（アダプタの写真が出ているときだけ。USB の口は candlelight.json の usbPos） */
  if (adapterShown()) {
    const a = adapterRect();
    const adapter = modulesCache.find((m) => m.id === 'candlelight');
    const f = (adapter && adapter.usbPos) || [0.98, 0.51];
    wires += usb(USB_CAN_KEY, { x: px + pw - 20, y: py + ph }, { x: a.x + f[0] * a.w, y: a.y + f[1] * a.h });
  }

  return out + `<g class="usb-wires">${wires}</g>`;
}

function bindPhotoDrag(container, boxes) {
  const svg = container.querySelector('svg');
  if (!svg) return;

  svg.querySelectorAll('g.pv-box').forEach((g) => {
    const box = boxes.find((b) => b.id === g.dataset.id);
    const rect = g.querySelector('rect.pv-body');
    const handle = g.querySelector('rect.pv-handle');
    const label = g.querySelector('text');
    if (!box || !rect || !handle) return;

    const begin = (ev, isResize) => {
      ev.preventDefault();
      window.__dragging = true;
      const vbb = svg.viewBox.baseVal;
      const sx = vbb.width / svg.getBoundingClientRect().width;
      const sy = vbb.height / svg.getBoundingClientRect().height;
      const startX = ev.clientX;
      const startY = ev.clientY;
      const b0 = { x: box.x, y: box.y, w: box.w, h: box.h };

      const onMove = (e) => {
        const dx = (e.clientX - startX) * sx;
        const dy = (e.clientY - startY) * sy;
        if (isResize) {
          box.w = Math.max(8, Math.round(b0.w + dx));
          box.h = Math.max(8, Math.round(b0.h + dy));
        } else {
          box.x = Math.round(b0.x + dx);
          box.y = Math.round(b0.y + dy);
        }
        rect.setAttribute('x', box.x);
        rect.setAttribute('y', box.y);
        rect.setAttribute('width', box.w);
        rect.setAttribute('height', box.h);
        handle.setAttribute('x', Math.min(box.x + box.w - 11, PHOTO_W - 24));
        handle.setAttribute('y', Math.min(box.y + box.h - 11, PHOTO_H - 24));
        label.setAttribute('x', box.x + box.w / 2);
        label.setAttribute('y', box.y - 6);
      };

      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        window.__dragging = false;
        savePhotoMap(boxes);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    };

    rect.addEventListener('mousedown', (ev) => begin(ev, false));
    handle.addEventListener('mousedown', (ev) => { ev.stopPropagation(); begin(ev, true); });
  });
}
/* ---- zoom ---- */
let pvZoom = 1;

function applyZoom(container, factor, clientX, clientY) {
  const svg = container.querySelector('svg');
  if (!svg) return;
  if (!svg.dataset.baseW) {
    svg.dataset.baseW = String(svg.getBoundingClientRect().width);
  }
  const baseW = Number(svg.dataset.baseW);
  const next = Math.min(6, Math.max(0.5, pvZoom * factor));
  if (Math.abs(next - pvZoom) < 0.001) return;

  const stage = document.getElementById('stage');
  const rect = svg.getBoundingClientRect();
  const relX = clientX ? (clientX - rect.left) / rect.width : 0.5;
  const relY = clientY ? (clientY - rect.top) / rect.height : 0.5;

  pvZoom = next;
  svg.style.width = `${Math.round(baseW * pvZoom)}px`;
  svg.style.height = 'auto';
  svg.style.maxWidth = 'none';

  requestAnimationFrame(() => {
    const nr = svg.getBoundingClientRect();
    stage.scrollLeft += (nr.left - rect.left) + relX * (nr.width - rect.width);
    stage.scrollTop += (nr.top - rect.top) + relY * (nr.height - rect.height);
  });

  const label = document.getElementById('photoZoomLabel');
  if (label) label.textContent = `${Math.round(pvZoom * 100)}%`;
}

window.photoZoomIn = () => {
  const host = document.getElementById('photoview');
  if (host) applyZoom(host, 1.25);
};
window.photoZoomOut = () => {
  const host = document.getElementById('photoview');
  if (host) applyZoom(host, 0.8);
};
window.photoZoomReset = () => {
  const host = document.getElementById('photoview');
  const svg = host && host.querySelector('svg');
  if (!svg) return;
  pvZoom = 1;
  svg.style.width = '';
  svg.style.height = '';
  svg.style.maxWidth = '';
  const label = document.getElementById('photoZoomLabel');
  if (label) label.textContent = '100%';
};

document.addEventListener('DOMContentLoaded', () => {
  const host = document.getElementById('photoview');
  if (!host) return;
  host.addEventListener('wheel', (ev) => {
    if (!ev.ctrlKey && !ev.shiftKey) {
      // 通常のホイールでもズーム（写真ビュー内のみ）
      ev.preventDefault();
      applyZoom(host, ev.deltaY < 0 ? 1.12 : 0.9, ev.clientX, ev.clientY);
    }
  }, { passive: false });
});
/* ---- keyboard nudge ---- */
let selectedBoxId = null;

function refreshBoxNode(container, box) {
  const g = container.querySelector(`g.pv-box[data-id="${box.id}"]`);
  if (!g) return;
  const rect = g.querySelector('rect.pv-body');
  const handle = g.querySelector('rect.pv-handle');
  const label = g.querySelector('text');
  if (rect) {
    rect.setAttribute('x', box.x);
    rect.setAttribute('y', box.y);
    rect.setAttribute('width', box.w);
    rect.setAttribute('height', box.h);
  }
  if (handle) {
    handle.setAttribute('x', Math.min(box.x + box.w - 11, PHOTO_W - 24));
    handle.setAttribute('y', Math.min(box.y + box.h - 11, PHOTO_H - 24));
  }
  if (label) {
    label.setAttribute('x', box.x + box.w / 2);
    label.setAttribute('y', box.y - 6);
  }
}

function markSelected(container, id) {
  selectedBoxId = id;
  container.querySelectorAll('g.pv-box').forEach((g) => {
    g.classList.toggle('sel', g.dataset.id === id);
  });
}

document.addEventListener('mousedown', (ev) => {
  const t = ev.target;
  const g = t && t.closest ? t.closest('g.pv-box') : null;
  const host = document.getElementById('photoview');
  if (g && host) markSelected(host, g.dataset.id);
});

document.addEventListener('keydown', (ev) => {
  if (!selectedBoxId) return;
  const stage = document.getElementById('stage');
  if (!stage || stage.dataset.view !== 'photo') return;
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(ev.key)) return;
  const host = document.getElementById('photoview');
  const boxes = window.__photoBoxes || [];
  const box = boxes.find((b) => b.id === selectedBoxId);
  if (!host || !box) return;

  ev.preventDefault();
  const step = ev.shiftKey ? 10 : 1;
  if (ev.key === 'ArrowLeft') box.x -= step;
  if (ev.key === 'ArrowRight') box.x += step;
  if (ev.key === 'ArrowUp') box.y -= step;
  if (ev.key === 'ArrowDown') box.y += step;
  refreshBoxNode(host, box);
  savePhotoMap(boxes);
});
window.resetLayout = () => {
  boardOffset = { x: 0, y: 0 };
  modOffset = { x: 0, y: 0 };
  pcOffset = { x: 0, y: 0 };
  window.__boardOffset = boardOffset;
  window.__modOffset = modOffset;
  /* docs/03 のとおり、PC と USB-CAN の位置も初期位置に戻す */
  if (typeof window.setAdapterOffset === 'function') window.setAdapterOffset({ x: 0, y: 0 });
  try { localStorage.removeItem('busdojo.offsets'); } catch {}
  redrawPhoto();
};

/* ---------- 写真の上の機器（NUCLEO・CAN モジュール・USB-CAN）をクリックで選ぶ ----------
 * 選んだ写真は明るくして青く光らせる。右側の欄（ピン・NUCLEO・JSON）は、NUCLEO を選んでいるときだけ出す。
 * ドラッグで動かす操作と分けるため、押してから 4px 以上動かさずに離したときだけ「クリック」とみなす。
 * 何もないところをクリックすると選択を外す。選んだ機器の写真が消えた（USB を抜いた）ら選択も外す。 */
let photoSelected = null; // 'board' | 'module' | 'adapter' | null
const PHOTO_SEL_TARGETS = {
  board: 'image.board-img',
  module: 'image.mod-img:not(.adapter-img)',
  adapter: 'image.adapter-img',
};
const PHOTO_SEL_NAMES = { board: 'NUCLEO', module: 'CAN モジュール', adapter: 'USB-CAN' };

function photoKindOf(el) {
  if (!el || !el.matches) return null;
  for (const [k, s] of Object.entries(PHOTO_SEL_TARGETS)) if (el.matches(s)) return k;
  return null;
}

function applyPhotoSelection() {
  const svg = document.querySelector('#photoview svg');
  if (photoSelected && (!svg || !svg.querySelector(PHOTO_SEL_TARGETS[photoSelected]))) photoSelected = null;
  if (svg) {
    for (const [k, s] of Object.entries(PHOTO_SEL_TARGETS)) {
      svg.querySelectorAll(s).forEach((img) => img.classList.toggle('pv-selected', k === photoSelected));
    }
    // 選んでいる写真のまわりに太い枠（明滅）。同じ位置の枠がもうあれば触らない（描き直しの繰り返しを防ぐ）
    const img = photoSelected ? svg.querySelector(PHOTO_SEL_TARGETS[photoSelected]) : null;
    const old = svg.querySelector('rect.pv-sel-frame');
    let key = '';
    let bb = null;
    if (img) { bb = img.getBBox(); key = `${photoSelected}:${Math.round(bb.x)},${Math.round(bb.y)},${Math.round(bb.width)},${Math.round(bb.height)}`; }
    if (!old || old.dataset.key !== key) {
      if (old) old.remove();
      if (img && bb) {
        const pad = 10;
        const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        r.setAttribute('class', 'pv-sel-frame');
        r.setAttribute('x', bb.x - pad); r.setAttribute('y', bb.y - pad);
        r.setAttribute('width', bb.width + pad * 2); r.setAttribute('height', bb.height + pad * 2);
        r.setAttribute('rx', 12);
        r.dataset.key = key;
        img.parentNode.insertBefore(r, img.nextSibling);
      }
    }
  }
  document.body.classList.toggle('side-board', photoSelected === 'board');
  document.body.classList.toggle('side-dev', photoSelected === 'module' || photoSelected === 'adapter');
  if (window.renderDevicePane) window.renderDevicePane(photoSelected);
  const hint = document.getElementById('photoSelHint');
  if (hint) {
    hint.textContent = photoSelected
      ? `選択中：${PHOTO_SEL_NAMES[photoSelected]}（右に情報とピンの一覧）`
      : '写真の NUCLEO・CAN モジュール・USB-CAN をクリックすると、右に情報とピンの一覧が出ます';
  }
}
window.selectPhotoItem = (kind) => { photoSelected = kind || null; applyPhotoSelection(); };
window.photoSelected = () => photoSelected;

document.addEventListener('DOMContentLoaded', () => {
  const host = document.getElementById('photoview');
  if (!host) return;
  let down = null;
  host.addEventListener('mousedown', (ev) => {
    if (ev.button !== 0) return;
    const t = ev.target;
    down = { x: ev.clientX, y: ev.clientY, kind: photoKindOf(t), bg: t === host || (t && t.tagName && t.tagName.toLowerCase() === 'svg') };
  }, true); // 写真のドラッグ（mousedown）より先に受ける
  window.addEventListener('mouseup', (ev) => {
    if (!down) return;
    const d = down;
    down = null;
    if (Math.hypot(ev.clientX - d.x, ev.clientY - d.y) > 4) return; // 動かした＝ドラッグ
    if (d.kind) window.selectPhotoItem(d.kind);
    else if (d.bg) window.selectPhotoItem(null);
  });
  // 写真は描き直されることが多い（ドラッグ・結線の変更・USB の抜き差し）ので、そのたびに選択の見た目を当て直す
  new MutationObserver(() => applyPhotoSelection()).observe(host, { childList: true, subtree: true });
  applyPhotoSelection();
});
