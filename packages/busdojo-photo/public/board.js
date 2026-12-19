'use strict';
/**
 * ボード略図ビュー
 * public/boards/*.json を読んで SVG でピン配置を描く。
 * ピンにホバーすると詳細、クリックで選択（将来のメニューの土台）。
 */

const BOARD_SPECS = ['nucleo-g474re'];
const boardCache = {};
let activeBoardSpec = null;
let activeTopSpec = null;
let selectedPin = null;

const TYPE_STYLE = {
  power:  { stroke: '#e05252', fill: '#3a1e1e', label: '電源' },
  gnd:    { stroke: '#7d8896', fill: '#1d242c', label: 'GND' },
  uart:   { stroke: '#35c46a', fill: '#16301f', label: 'UART' },
  can:    { stroke: '#4aa3ff', fill: '#12283d', label: 'CAN' },
  analog: { stroke: '#e0a82e', fill: '#332a15', label: 'アナログ' },
  gpio:   { stroke: '#55606e', fill: '#1a2029', label: 'GPIO' },
};

async function loadBoardSpecs() {
  for (const id of BOARD_SPECS) {
    try {
      const r = await fetch(`/boards/${id}.json`);
      if (r.ok) boardCache[id] = await r.json();
    } catch {}
    try {
      const t = await fetch(`/boards/${id}-top.json`);
      if (t.ok) boardCache[`${id}-top`] = await t.json();
    } catch {}
  }
}

/** 上面図の描画 */
function renderBoardTop(spec, container) {
  if (!spec) return;
  const [W, H] = spec.viewBox;
  const b = spec.board;
  let svg = `<svg class="board-svg top-svg" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;
  svg += `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="${b.r}" class="pcb"/>`;

  for (const z of spec.zones) {
    const cls = `zone zone-${z.kind}${z.hot ? ' hot-' + z.hot : ''}`;
    svg += `<g class="${cls}" data-zone="${z.id}">`;
    svg += `<rect x="${z.x}" y="${z.y}" width="${z.w}" height="${z.h}" rx="3"/>`;
    if (z.vertical) {
      const cx = z.x + z.w / 2 + 3;
      const cy = z.y + z.h / 2;
      svg += `<text x="${cx}" y="${cy}" class="zone-label" text-anchor="middle" transform="rotate(-90 ${cx} ${cy})">${svgEsc(z.label)}</text>`;
    } else {
      svg += `<text x="${z.x + z.w / 2}" y="${z.y + z.h / 2 + 3}" class="zone-label" text-anchor="middle">${svgEsc(z.label)}</text>`;
    }
    svg += `</g>`;
  }

  for (const bt of spec.buttons || []) {
    svg += `<rect x="${bt.x}" y="${bt.y}" width="26" height="16" rx="2" class="btn"/>`;
    svg += `<text x="${bt.x + 13}" y="${bt.y - 4}" class="zone-note" text-anchor="middle">${svgEsc(bt.label)}</text>`;
  }

  for (const c of spec.callouts || []) {
    const [tx, ty] = c.target;
    const [fx, fy] = c.from || [c.x, c.y];
    svg += `<path class="callout-line ${c.type}" d="M ${fx} ${fy} L ${tx} ${ty}" />`;
    svg += `<circle cx="${tx}" cy="${ty}" r="4" class="callout-dot ${c.type}"/>`;
    c.lines.forEach((t, i) => {
      svg += `<text x="${c.x}" y="${c.y + i * 14}" class="callout-text ${c.type}">${svgEsc(t)}</text>`;
    });
  }

  const noteY = b.y + b.h + 16;
  svg += `<text x="${b.x + b.w / 2}" y="${noteY}" class="zone-note" text-anchor="middle">${svgEsc(spec.legend || '')}</text>`;
  svg += `<text x="${b.x + b.w / 2}" y="${noteY + 14}" class="zone-note" text-anchor="middle">${svgEsc(spec.note || '')}</text>`;
  svg += `</svg>`;
  container.innerHTML = svg;
  activeTopSpec = spec;
}

/** ボード名からスペックを推定 */
function pickBoardSpec(board) {
  if (!board) return null;
  const key = Object.keys(boardCache).find((k) => {
    const s = boardCache[k];
    return (board.name || '').toUpperCase().includes(s.name.replace('NUCLEO-', '').toUpperCase());
  });
  return key ? boardCache[key] : null;
}

function svgEsc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function renderBoard(spec, container) {
  if (!spec) {
    container.innerHTML = '<div class="board-empty">ボード略図のデータがありません。</div>';
    return;
  }
  activeBoardSpec = spec;

  const ROW = 24;
  const TOP = 56;
  const W = 470;
  const padTop = 46;
  const rows = Math.max(spec.left.length, spec.right.length);
  const H = padTop + rows * ROW + 46;

  const leftX = 96;       // ピン線の外端
  const bodyX = 128;      // 基板の左辺
  const bodyW = 200;
  const bodyRight = bodyX + bodyW;
  const rightX = bodyRight + 32;

  let svg = `<svg class="board-svg" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;

  // 基板
  svg += `<rect x="${bodyX}" y="${padTop - 26}" width="${bodyW}" height="${rows * ROW + 40}" rx="10" class="board-body"/>`;
  svg += `<text x="${bodyX + bodyW / 2}" y="${padTop - 34}" class="board-title">${svgEsc(spec.name)}</text>`;
  svg += `<text x="${bodyX + bodyW / 2}" y="${padTop - 18}" class="board-sub">${svgEsc(spec.mcu)} / ${svgEsc(spec.package)}</text>`;

  // 左側ピン
  spec.left.forEach((p, i) => {
    const y = padTop + i * ROW;
    const st = TYPE_STYLE[p.type] || TYPE_STYLE.gpio;
    svg += `<g class="pin" data-pin="${svgEsc(p.pin)}" data-mcu="${svgEsc(p.mcu)}" data-type="${p.type}">`;
    svg += `<line x1="${leftX}" y1="${y}" x2="${bodyX}" y2="${y}" stroke="${st.stroke}" stroke-width="1.5"/>`;
    svg += `<circle cx="${leftX}" cy="${y}" r="5" fill="${st.fill}" stroke="${st.stroke}" stroke-width="2"/>`;
    svg += `<text x="${leftX - 10}" y="${y + 4}" class="pin-label" text-anchor="end">${svgEsc(p.pin)}</text>`;
    svg += `<text x="${bodyX + 10}" y="${y + 4}" class="pin-mcu">${svgEsc(p.mcu)}</text>`;
    if (p.type === 'can') {
      svg += `<text x="${bodyX + 62}" y="${y + 4}" class="pin-af">${svgEsc(p.af)}</text>`;
    }
    svg += `</g>`;
  });

  // 右側ピン
  spec.right.forEach((p, i) => {
    const y = padTop + i * ROW;
    const st = TYPE_STYLE[p.type] || TYPE_STYLE.gpio;
    svg += `<g class="pin" data-pin="${svgEsc(p.pin)}" data-mcu="${svgEsc(p.mcu)}" data-type="${p.type}">`;
    svg += `<line x1="${bodyRight}" y1="${y}" x2="${rightX}" y2="${y}" stroke="${st.stroke}" stroke-width="1.5"/>`;
    svg += `<circle cx="${rightX}" cy="${y}" r="5" fill="${st.fill}" stroke="${st.stroke}" stroke-width="2"/>`;
    svg += `<text x="${rightX + 10}" y="${y + 4}" class="pin-label">${svgEsc(p.pin)}</text>`;
    svg += `</g>`;
  });

  svg += `</svg>`;
  container.innerHTML = svg;

  bindPinEvents(container, spec);
  renderConnectors(spec);
}

/**
 * 写真タブで今つないでいる NUCLEO のピン（"CN6-4" → ["SN65HVD230 3.3V", …]）。
 * 選んでいるモジュールの結線（modules/<id>.json の wire）と、USB-CAN と結線しているときの USB-CAN の GND
 */
function wiredPins() {
  const out = {};
  const add = (k, v) => { (out[k] = out[k] || []).push(v); };
  const mod = typeof currentModule === 'function' ? currentModule() : null;
  if (!mod) return out;
  for (const w of mod.wire || []) add(`${w.conn}-${w.connPin}`, `${mod.name} ${w.module}`);
  if (typeof busOn === 'function' && busOn(mod) && typeof modulesCache !== 'undefined') {
    const a = modulesCache.find((m) => m.id === 'candlelight');
    const gw = a && a.groundWire;
    if (gw) add(`${gw.conn}-${gw.connPin}`, 'USB-CAN GND');
  }
  return out;
}

let lastConnSpec = null;
function renderConnectors(spec) {
  const box = document.getElementById('board-connectors');
  if (!box) return;
  lastConnSpec = spec;
  if (!spec.connectors) { box.innerHTML = ''; return; }

  const wired = wiredPins();
  box.innerHTML = spec.connectors.map((c) => {
    const rows = c.pins.map((p) => {
      const to = wired[`${c.id}-${p.n}`];
      return `<tr class="pin-row${to ? ' hl' : ''}" data-conn="${svgEsc(c.id)}" data-n="${p.n}" data-name="${svgEsc(p.name)}"><td>${p.n}</td><td>${svgEsc(p.name)}</td><td>${svgEsc(p.mcu)}</td>`
        + `<td class="conn-to">${to ? `→ ${svgEsc(to.join('、'))}` : ''}</td></tr>`;
    }).join('');
    return `<div class="conn-block">
      <div class="conn-head"><b>${svgEsc(c.id)}</b> <span>${svgEsc((c.label || '').replace(/^CN\d+\s*/, ''))}</span></div>
      <table class="conn-table"><thead><tr><th>#</th><th>名前</th><th>MCU</th><th>結線</th></tr></thead><tbody>${rows}</tbody></table>
    </div>`;
  }).join('');

  // 行にマウスを置くと、写真の上の同じピンを光らせる（wiring.js の highlightBoardPin）
  box.querySelectorAll('tr.pin-row').forEach((tr) => {
    tr.addEventListener('mouseenter', () => {
      const ok = window.highlightBoardPin
        && window.highlightBoardPin(tr.dataset.conn, Number(tr.dataset.n), `${tr.dataset.conn}-${tr.dataset.n} ${tr.dataset.name}`);
      tr.classList.toggle('no-photo', !ok);
    });
    tr.addEventListener('mouseleave', () => { if (window.clearBoardPin) window.clearBoardPin(); });
  });
}
/** 写真タブの結線が変わったら、ピンの表の強調も描き直す（wiring.js から呼ぶ） */
window.updatePinTable = () => { if (lastConnSpec) renderConnectors(lastConnSpec); };

function bindPinEvents(container, spec) {
  const tip = document.getElementById('pinTip');
  container.querySelectorAll('g.pin').forEach((g) => {
    const pinId = g.dataset.pin;
    const mcu = g.dataset.mcu;
    const pin = [...spec.left, ...spec.right].find((p) => p.pin === pinId && p.mcu === mcu);

    g.addEventListener('mouseenter', () => {
      if (!tip) return;
      const st = TYPE_STYLE[pin?.type] || TYPE_STYLE.gpio;
      tip.innerHTML = `
        <div class="tip-head"><b>${svgEsc(pinId)}</b><span>${svgEsc(mcu)}</span></div>
        <div class="tip-row"><span class="badge" style="border-color:${st.stroke};color:${st.stroke}">${st.label}</span></div>
        ${pin?.af ? `<div class="tip-row">${svgEsc(pin.af)}</div>` : ''}
        ${pin?.note ? `<div class="tip-row muted">${svgEsc(pin.note)}</div>` : ''}
      `;
      tip.style.display = 'block';
    });
    g.addEventListener('mousemove', (ev) => {
      if (!tip) return;
      const rect = document.body.getBoundingClientRect();
      tip.style.left = `${ev.clientX - rect.left + 14}px`;
      tip.style.top = `${ev.clientY - rect.top + 14}px`;
    });
    g.addEventListener('mouseleave', () => { if (tip) tip.style.display = 'none'; });
    g.addEventListener('click', () => {
      container.querySelectorAll('g.pin.active').forEach((x) => x.classList.remove('active'));
      g.classList.add('active');
      selectedPin = { pin: pinId, mcu, ...pin };
      renderPinDetail(selectedPin);
    });
  });
}

function updateBoardLive(fw) {
  const host = document.getElementById('boardview');
  if (!host) return;

  let strip = host.querySelector('.board-live');
  if (!strip) {
    strip = document.createElement('div');
    strip.className = 'board-live';
    host.insertBefore(strip, host.firstChild);
  }

  const alive = !!(fw && fw.lastSeenAgeMs != null && fw.lastSeenAgeMs < 3000);
  const fwText = fw && fw.fwVersion ? fw.fwVersion : '未検出';
  const tickText = fw && fw.tick != null ? `tick ${fw.tick}` : 'tick —';
  const age = fw && fw.lastSeenAgeMs != null ? `${(fw.lastSeenAgeMs / 1000).toFixed(1)}s` : '—';

  strip.className = `board-live ${alive ? 'on' : 'off'}`;
  strip.innerHTML = [
    '<span class="dot"></span>',
    `<span class="fw">fw ${svgEsc(fwText)}</span>`,
    '<span class="sep">|</span>',
    `<span>${svgEsc(tickText)}</span>`,
    '<span class="sep">|</span>',
    `<span>${alive ? `受信 ${svgEsc(age)} 前` : 'COM 受信なし'}</span>`,
    fw && fw.error ? `<span class="err">${svgEsc(fw.error)}</span>` : '',
  ].join('');

  host.querySelectorAll('g.pin[data-type="uart"]').forEach((g) => {
    g.classList.toggle('live', alive);
  });
}

function renderPinDetail(p) {
  const box = document.getElementById('pin-detail');
  if (!box) return;
  const st = TYPE_STYLE[p.type] || TYPE_STYLE.gpio;
  box.innerHTML = `
    <div class="pd-head"><b>${svgEsc(p.pin)}</b> <span>${svgEsc(p.mcu)}</span></div>
    <div class="pd-row"><span class="badge" style="border-color:${st.stroke};color:${st.stroke}">${st.label}</span></div>
    ${p.conn ? `<div class="pd-row">コネクタ: <code>${svgEsc(p.conn)}-${p.connPin ?? '?'}</code></div>` : ''}
    ${p.af ? `<div class="pd-row">機能: <code>${svgEsc(p.af)}</code></div>` : ''}
    ${p.note ? `<div class="pd-row muted">${svgEsc(p.note)}</div>` : ''}
  `;
}
