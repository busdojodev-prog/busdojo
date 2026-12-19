'use strict';
/**
 * 基板上面図（物理レイアウト）の描画。
 * boards/<id>-top.json の connectors/blocks/callouts を SVG にする。
 */

function tEsc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function pinPos(conn, pinNo) {
  const n = Math.max(1, conn.count || 1);
  const t = n === 1 ? 0.5 : (pinNo - 1) / (n - 1);
  return {
    x: conn.x + conn.w / 2,
    y: conn.y + 6 + t * (conn.h - 12),
  };
}

const HOT_PIN = { D0: 'uart', D1: 'uart', D14: 'can', D15: 'can' };

function renderTopView(spec, container) {
  if (!spec) return;
  const [W, H] = spec.viewBox;
  const b = spec.board;

  let svg = `<svg class="board-svg top-svg" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;
  svg += `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="${b.r}" class="pcb"/>`;

  // ブロック（USB / ST-LINK / MCU / ボタン）
  for (const blk of spec.blocks || []) {
    const cls = `blk blk-${blk.kind}`;
    svg += `<g class="${cls}">`;
    svg += `<rect x="${blk.x}" y="${blk.y}" width="${blk.w}" height="${blk.h}" rx="3"/>`;
    const cx = blk.x + blk.w / 2;
    const cy = blk.y + blk.h / 2;
    if (blk.kind === 'button') {
      svg += `<text x="${cx}" y="${blk.y - 4}" class="blk-sub" text-anchor="middle">${tEsc(blk.label)}</text>`;
    } else {
      svg += `<text x="${cx}" y="${cy - (blk.sub ? 3 : -3)}" class="blk-label" text-anchor="middle">${tEsc(blk.label)}</text>`;
      if (blk.sub) {
        svg += `<text x="${cx}" y="${cy + 10}" class="blk-sub" text-anchor="middle">${tEsc(blk.sub)}</text>`;
      }
    }
    svg += `</g>`;
  }

  // コネクタ（ピン付き）
  for (const c of spec.connectors || []) {
    const hot = c.hot ? ` hot-${c.hot}` : '';
    svg += `<g class="conn${hot}" data-conn="${c.id}">`;
    svg += `<rect x="${c.x}" y="${c.y}" width="${c.w}" height="${c.h}" rx="3"/>`;

    for (let i = 1; i <= c.count; i++) {
      if (c.dense) continue;
      const p = pinPos(c, i);
      const name = c.pins ? c.pins[i - 1] : '';
      const kind = HOT_PIN[name];
      svg += `<rect x="${p.x - 3}" y="${p.y - 3}" width="6" height="6" class="pin-dot${kind ? ' pd-' + kind : ''}"/>`;
      if (name && !c.dense && !c.noPinNames) {
        const lx = c.labelSide === 'right' ? c.x + c.w + 5 : c.x - 5;
        const anchor = c.labelSide === 'right' ? 'start' : 'end';
        svg += `<text x="${lx}" y="${p.y + 3}" class="pin-name${kind ? ' pn-' + kind : ''}" text-anchor="${anchor}">${tEsc(name)}</text>`;
      }
    }

    if (c.dense) {
      const rows = Math.ceil(c.count / 2);
      for (let r = 0; r < rows; r++) {
        const t = rows === 1 ? 0.5 : r / (rows - 1);
        const y = c.y + 6 + t * (c.h - 12);
        svg += `<rect x="${c.x + 6}" y="${y - 2.5}" width="5" height="5" class="pin-dot"/>`;
        if (r * 2 + 2 <= c.count) {
          svg += `<rect x="${c.x + 17}" y="${y - 2.5}" width="5" height="5" class="pin-dot"/>`;
        }
      }
    }

    // コネクタ名
    const lx = c.labelSide === 'right' ? c.x + c.w + 5 : c.x - 5;
    const anchor = c.labelSide === 'right' ? 'start' : 'end';
    svg += `<text x="${lx}" y="${c.y - 5}" class="conn-label" text-anchor="${anchor}">${tEsc(c.id)}</text>`;
    if (c.note && !c.dense) {
      svg += `<text x="${lx}" y="${c.y + c.h + 11}" class="blk-sub" text-anchor="${anchor}">${tEsc(c.note)}</text>`;
    }
    svg += `</g>`;
  }

  // 呼び出し線（実際のピンへ）
  for (const co of spec.callouts || []) {
    const conn = (spec.connectors || []).find((c) => c.id === co.target.conn);
    if (!conn) continue;
    const tp = pinPos(conn, co.target.pin);
    const [fx, fy] = co.from || [co.x, co.y];
    svg += `<path class="callout-line ${co.type}" d="M ${fx} ${fy} L ${tp.x} ${tp.y}" />`;
    svg += `<circle cx="${tp.x}" cy="${tp.y}" r="5" class="callout-dot ${co.type}"/>`;
    co.lines.forEach((t, i) => {
      svg += `<text x="${co.x}" y="${co.y + i * 15}" class="callout-text ${co.type}">${tEsc(t)}</text>`;
    });
  }

  const noteY = b.y + b.h + 20;
  svg += `<text x="${b.x + b.w / 2}" y="${noteY}" class="blk-sub" text-anchor="middle">${tEsc(spec.note || '')}</text>`;
  svg += `</svg>`;

  container.innerHTML = svg;
  activeTopSpec = spec;
}
