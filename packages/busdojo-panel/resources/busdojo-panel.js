/**
 * BusDojo パネル（ダッシュボードの自作部品。ビルド不要の素の JavaScript）
 *
 * ダッシュボードがこのファイルを読み込み、window['busdojo-panel'].BusdojoPanel（Vue の部品）を使う。
 * Vue は入れ物だけ作り、中身（部品の一覧・ドラッグ・メーターなど）は普通の DOM / SVG / canvas で描く。
 *
 * 配置（layout）の形：
 *   { version: 1, size: { w, h }, grid, items: [ { id, type, x, y, w, h, props: {…} } ] }
 *   座標・大きさはパネルの中の px（表示するときに画面の幅に合わせて拡大・縮小する）。
 */
(function () {
  'use strict';

  const WIDGET = 'busdojo-panel';
  const COLORS = ['#1976d2', '#e53935', '#43a047', '#fb8c00', '#8e24aa', '#00897b', '#6d4c41', '#3949ab'];

  /* ---------------- 小物 ---------------- */

  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') e.className = v;
        else if (k === 'style') e.style.cssText = v;
        else if (k === 'text') e.textContent = v;
        else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
        else e.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const k of kids) if (k !== null && k !== undefined) e.appendChild(typeof k === 'string' ? document.createTextNode(k) : k);
    return e;
  }
  const SVGNS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs) {
    const e = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
    return e;
  }
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const isNum = (v) => v !== '' && v !== null && v !== undefined && typeof v !== 'boolean' && Number.isFinite(Number(v));
  const optNum = (v) => (isNum(v) ? Number(v) : null);
  function truthy(v) {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v !== 0;
    if (typeof v === 'string') return ['true', 'on', '1', 'yes'].includes(v.trim().toLowerCase());
    return false;
  }
  function fmt(v, decimals) {
    if (v === undefined || v === null || v === '') return '—';
    if (typeof v === 'boolean') return v ? 'ON' : 'OFF';
    if (isNum(v)) return Number(v).toFixed(Math.max(0, Math.min(6, Number(decimals) || 0)));
    return String(v).slice(0, 40);
  }
  /** ボタンの値："12" → 12、"true" → true、それ以外は文字 */
  function parsePayload(s) {
    if (typeof s !== 'string') return s;
    const t = s.trim();
    if (t === 'true') return true;
    if (t === 'false') return false;
    if (t !== '' && Number.isFinite(Number(t))) return Number(t);
    return s;
  }
  function topicsOf(item) {
    if (item.type === 'chart') return String(item.props.topics || '').split(',').map((s) => s.trim()).filter(Boolean);
    return item.props.topic ? [String(item.props.topic)] : [];
  }

  /* ---------------- 部品の種類 ---------------- */

  // 設定欄：[key, 見出し, 種類, 選択肢]。種類：text / number / numopt（空欄可）/ select / color / check
  const TYPES = {
    gauge: {
      name: 'メーター', icon: '◎', w: 200, h: 170,
      props: { label: 'メーター', topic: '', min: 0, max: 100, unit: '', decimals: 0, style: 'arc', warn: '', alarm: '' },
      fields: [['label', '見出し', 'text'], ['topic', '信号名', 'text'], ['style', '形', 'select', [['arc', '3/4 円'], ['half', '半円']]],
        ['min', '最小', 'number'], ['max', '最大', 'number'], ['unit', '単位', 'text'], ['decimals', '小数の桁', 'number'],
        ['warn', '黄色にする値（空欄でなし）', 'numopt'], ['alarm', '赤にする値（空欄でなし）', 'numopt']],
      build: buildGauge,
    },
    chart: {
      name: 'グラフ', icon: '📈', w: 420, h: 220,
      props: { label: 'グラフ', topics: '', seconds: 30, min: '', max: '' },
      fields: [['label', '見出し', 'text'], ['topics', '信号名（, で区切って複数）', 'text'], ['seconds', '見せる時間（秒）', 'number'],
        ['min', '縦軸の最小（空欄で自動）', 'numopt'], ['max', '縦軸の最大（空欄で自動）', 'numopt']],
      build: buildChart,
    },
    number: {
      name: '数値', icon: '#', w: 160, h: 90,
      props: { label: '数値', topic: '', unit: '', decimals: 0 },
      fields: [['label', '見出し', 'text'], ['topic', '信号名', 'text'], ['unit', '単位', 'text'], ['decimals', '小数の桁', 'number']],
      build: buildNumber,
    },
    led: {
      name: 'LED', icon: '●', w: 160, h: 40,
      props: { label: 'LED', topic: '', color: '#2ecc40', threshold: '' },
      fields: [['label', '見出し', 'text'], ['topic', '信号名', 'text'], ['color', '点いたときの色', 'color'],
        ['threshold', 'この値以上で点く（空欄なら true / 0 以外で点く）', 'numopt']],
      build: buildLed,
    },
    switch: {
      name: 'スイッチ', icon: '⏻', w: 180, h: 44,
      props: { label: 'スイッチ', topic: '' },
      fields: [['label', '見出し', 'text'], ['topic', '信号名（出す msg.topic）', 'text']],
      build: buildSwitch,
    },
    button: {
      name: 'ボタン', icon: '▭', w: 140, h: 44,
      props: { label: 'ボタン', topic: '', payload: '1', color: '#1976d2' },
      fields: [['label', '文字', 'text'], ['topic', '信号名（出す msg.topic）', 'text'], ['payload', '押したときに出す値', 'text'], ['color', '色', 'color']],
      build: buildButton,
    },
    slider: {
      name: 'スライダー', icon: '⇔', w: 260, h: 60,
      props: { label: 'スライダー', topic: '', min: 0, max: 100, step: 1 },
      fields: [['label', '見出し', 'text'], ['topic', '信号名（出す msg.topic）', 'text'], ['min', '最小', 'number'], ['max', '最大', 'number'], ['step', '刻み', 'number']],
      build: buildSlider,
    },
    label: {
      name: '文字', icon: 'A', w: 200, h: 36,
      props: { text: '文字', size: 16, bold: false, align: 'left', color: '' },
      fields: [['text', '文字', 'text'], ['size', '大きさ（px）', 'number'], ['bold', '太字', 'check'],
        ['align', '寄せ', 'select', [['left', '左'], ['center', '中央'], ['right', '右']]], ['color', '色（空欄でふつう）', 'color']],
      build: buildLabel,
    },
  };

  /* --- メーター（SVG） --- */
  function buildGauge(box, item, ctx) {
    const p = item.props;
    const half = p.style === 'half';
    const a0 = half ? 180 : 135;
    const sweep = half ? 180 : 270;
    const min = Number(p.min) || 0;
    const max = Number(p.max) > min ? Number(p.max) : min + 1;
    const warn = optNum(p.warn);
    const alarm = optNum(p.alarm);
    const cx = 100, cy = 100, r = 78;
    const pt = (deg, rr) => [cx + rr * Math.cos((deg * Math.PI) / 180), cy + rr * Math.sin((deg * Math.PI) / 180)];
    const arc = (from, to, rr) => {
      const [x0, y0] = pt(from, rr);
      const [x1, y1] = pt(to, rr);
      return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${rr} ${rr} 0 ${to - from > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
    };
    const ang = (v) => a0 + (sweep * (Math.min(max, Math.max(min, v)) - min)) / (max - min);

    const title = el('div', { class: 'bdp-title', text: p.label || '' });
    const s = svg('svg', { viewBox: half ? '0 0 200 128' : '0 0 200 182', preserveAspectRatio: 'xMidYMid meet', class: 'bdp-gauge-svg' });
    s.appendChild(svg('path', { d: arc(a0, a0 + sweep, r), fill: 'none', stroke: 'rgba(128,128,128,.22)', 'stroke-width': 16 }));
    // 色の帯（外側の細い線）
    const bands = [];
    const w0 = warn !== null ? warn : alarm !== null ? alarm : max;
    bands.push([min, w0, '#43a047']);
    if (warn !== null) bands.push([warn, alarm !== null ? alarm : max, '#f9a825']);
    if (alarm !== null) bands.push([alarm, max, '#e53935']);
    for (const [f, t, c] of bands) {
      if (t > f) s.appendChild(svg('path', { d: arc(ang(f), ang(t), r + 13), fill: 'none', stroke: c, 'stroke-width': 4 }));
    }
    const val = svg('path', { d: '', fill: 'none', stroke: '#1976d2', 'stroke-width': 16 });
    s.appendChild(val);
    const tv = svg('text', { x: cx, y: half ? 88 : 104, 'text-anchor': 'middle', 'font-size': 34, 'font-weight': 700, fill: 'currentColor' });
    const tu = svg('text', { x: cx, y: half ? 108 : 126, 'text-anchor': 'middle', 'font-size': 13, fill: 'currentColor', opacity: 0.7 });
    tu.textContent = p.unit || '';
    s.appendChild(tv);
    s.appendChild(tu);
    const [lx, ly] = pt(a0, r);
    const [rx, ry] = pt(a0 + sweep, r);
    const tmin = svg('text', { x: lx + (half ? 0 : 8), y: ly + (half ? 20 : 22), 'text-anchor': 'middle', 'font-size': 12, fill: 'currentColor', opacity: 0.6 });
    const tmax = svg('text', { x: rx - (half ? 0 : 8), y: ry + (half ? 20 : 22), 'text-anchor': 'middle', 'font-size': 12, fill: 'currentColor', opacity: 0.6 });
    tmin.textContent = String(min);
    tmax.textContent = String(max);
    s.appendChild(tmin);
    s.appendChild(tmax);
    box.appendChild(el('div', { class: 'bdp-col' }, title, s));

    function set(_t, v) {
      tv.textContent = fmt(v, p.decimals);
      if (!isNum(v)) { val.setAttribute('d', ''); return; }
      const n = Number(v);
      const a = ang(n);
      val.setAttribute('d', a > a0 + 0.01 ? arc(a0, a, r) : '');
      val.setAttribute('stroke', alarm !== null && n >= alarm ? '#e53935' : warn !== null && n >= warn ? '#f9a825' : '#1976d2');
    }
    set(null, ctx.value(p.topic));
    return { set };
  }

  /* --- グラフ（canvas。時間の流れ） --- */
  function buildChart(box, item, ctx) {
    const p = item.props;
    const topics = topicsOf(item);
    const canvas = el('canvas', { class: 'bdp-canvas' });
    box.appendChild(canvas);
    let dirty = true;
    function draw() {
      const W = item.w, H = item.h;
      const ratio = (window.devicePixelRatio || 1) * Math.max(1, ctx.scale());
      if (canvas.width !== Math.round(W * ratio) || canvas.height !== Math.round(H * ratio)) {
        canvas.width = Math.round(W * ratio);
        canvas.height = Math.round(H * ratio);
      }
      const g = canvas.getContext('2d');
      g.setTransform(ratio, 0, 0, ratio, 0, 0);
      g.clearRect(0, 0, W, H);
      const color = getComputedStyle(box).color || '#333';
      const secs = Math.max(2, Number(p.seconds) || 30);
      const now = Date.now();
      const t0 = now - secs * 1000;
      const L = 44, R = 8, T = 24, B = 18;
      const pw = W - L - R, ph = H - T - B;
      // 縦軸の範囲
      let lo = optNum(p.min), hi = optNum(p.max);
      if (lo === null || hi === null) {
        let a = Infinity, b = -Infinity;
        for (const tp of topics) for (const [t, v] of ctx.history(tp)) if (t >= t0) { a = Math.min(a, v); b = Math.max(b, v); }
        if (!Number.isFinite(a)) { a = 0; b = 1; }
        if (a === b) { a -= 1; b += 1; }
        const pad = (b - a) * 0.08;
        if (lo === null) lo = a - pad;
        if (hi === null) hi = b + pad;
      }
      if (hi <= lo) hi = lo + 1;
      // 見出しと凡例
      g.fillStyle = color;
      g.font = 'bold 13px sans-serif';
      g.textBaseline = 'top';
      g.fillText(p.label || '', 4, 4);
      g.font = '11px sans-serif';
      let lxp = Math.min(W - 10, 12 + g.measureText(p.label || '').width + 20);
      topics.forEach((tp, i) => {
        g.fillStyle = COLORS[i % COLORS.length];
        g.fillRect(lxp, 8, 10, 3);
        g.fillStyle = color;
        g.fillText(tp, lxp + 13, 4);
        lxp += 13 + g.measureText(tp).width + 12;
      });
      // 目盛り
      g.strokeStyle = 'rgba(128,128,128,.25)';
      g.lineWidth = 1;
      g.textBaseline = 'middle';
      g.textAlign = 'right';
      for (let i = 0; i <= 4; i += 1) {
        const y = T + (ph * i) / 4;
        g.beginPath(); g.moveTo(L, y + 0.5); g.lineTo(L + pw, y + 0.5); g.stroke();
        const v = hi - ((hi - lo) * i) / 4;
        g.globalAlpha = 0.7;
        g.fillText(Math.abs(hi - lo) < 10 ? v.toFixed(1) : Math.round(v).toString(), L - 4, y);
        g.globalAlpha = 1;
      }
      g.textAlign = 'center';
      g.textBaseline = 'top';
      g.globalAlpha = 0.7;
      for (let i = 0; i <= 3; i += 1) {
        const x = L + (pw * i) / 3;
        g.fillText(i === 3 ? '今' : `-${Math.round(secs * (1 - i / 3))}s`, x, T + ph + 4);
      }
      g.globalAlpha = 1;
      g.textAlign = 'left';
      // 線
      g.save();
      g.beginPath(); g.rect(L, T, pw, ph); g.clip();
      topics.forEach((tp, i) => {
        const pts = ctx.history(tp);
        g.strokeStyle = COLORS[i % COLORS.length];
        g.lineWidth = 2;
        g.beginPath();
        let started = false;
        for (let k = 0; k < pts.length; k += 1) {
          const [t, v] = pts[k];
          if (t < t0 && !(k + 1 < pts.length && pts[k + 1][0] >= t0)) continue;
          const x = L + ((t - t0) / (secs * 1000)) * pw;
          const y = T + ((hi - v) / (hi - lo)) * ph;
          if (!started) { g.moveTo(x, y); started = true; } else g.lineTo(x, y);
        }
        g.stroke();
      });
      g.restore();
      dirty = false;
    }
    draw();
    return { set() { dirty = true; }, tick() { draw(); }, resize() { draw(); }, get dirty() { return dirty; } };
  }

  /* --- 数値 --- */
  function buildNumber(box, item, ctx) {
    const p = item.props;
    const title = el('div', { class: 'bdp-title', text: p.label || '' });
    const v = el('span', { class: 'bdp-big' });
    const u = el('span', { class: 'bdp-unit', text: p.unit || '' });
    box.appendChild(el('div', { class: 'bdp-col' }, title, el('div', { class: 'bdp-numrow' }, v, u)));
    function set(_t, val) {
      const s = fmt(val, p.decimals);
      v.textContent = s;
      const room = Math.max(10, item.h - (p.label ? 22 : 4));
      v.style.fontSize = `${Math.max(10, Math.min(room * 0.8, (item.w * 0.85) / Math.max(2, (s.length + (p.unit ? p.unit.length * 0.5 : 0)) * 0.6)))}px`;
    }
    set(null, ctx.value(p.topic));
    return { set };
  }

  /* --- LED --- */
  function buildLed(box, item, ctx) {
    const p = item.props;
    const lamp = el('i');
    const wrap = el('div', { class: 'bdp-led', style: `--led:${p.color || '#2ecc40'}` }, lamp, el('span', { text: p.label || '' }));
    box.appendChild(wrap);
    const th = optNum(p.threshold);
    function set(_t, v) {
      const on = th === null ? truthy(v) : isNum(v) && Number(v) >= th;
      wrap.classList.toggle('on', !!on);
    }
    set(null, ctx.value(p.topic));
    return { set };
  }

  /* --- スイッチ --- */
  function buildSwitch(box, item, ctx) {
    const p = item.props;
    let on = truthy(ctx.value(p.topic));
    const wrap = el('div', { class: 'bdp-sw', role: 'switch' }, el('span', { text: p.label || '' }), el('span', { class: 'track' }));
    wrap.addEventListener('click', () => {
      if (ctx.editing()) return;
      on = !on;
      wrap.classList.toggle('on', on);
      ctx.send(p.topic, on);
    });
    box.appendChild(wrap);
    function set(_t, v) { on = truthy(v); wrap.classList.toggle('on', on); }
    set(null, ctx.value(p.topic));
    return { set };
  }

  /* --- ボタン --- */
  function buildButton(box, item, ctx) {
    const p = item.props;
    const b = el('button', { class: 'bdp-button', style: `background:${p.color || '#1976d2'}`, text: p.label || 'ボタン' });
    b.addEventListener('click', () => { if (!ctx.editing()) ctx.send(p.topic, parsePayload(p.payload)); });
    box.appendChild(b);
    return { set() {} };
  }

  /* --- スライダー --- */
  function buildSlider(box, item, ctx) {
    const p = item.props;
    const min = Number(p.min) || 0;
    const max = Number(p.max) > min ? Number(p.max) : min + 1;
    const step = Number(p.step) > 0 ? Number(p.step) : 1;
    const out = el('span', { class: 'bdp-sl-val' });
    const input = el('input', { type: 'range', min, max, step });
    let dragging = false;
    input.addEventListener('pointerdown', () => { dragging = true; });
    input.addEventListener('input', () => { out.textContent = input.value; });
    input.addEventListener('change', () => {
      dragging = false;
      if (!ctx.editing()) ctx.send(p.topic, Number(input.value));
    });
    box.appendChild(el('div', { class: 'bdp-slider' }, el('div', { class: 'head' }, el('span', { text: p.label || '' }), out), input));
    function set(_t, v) {
      if (dragging || !isNum(v)) return;
      input.value = String(v);
      out.textContent = String(Number(v));
    }
    const v0 = ctx.value(p.topic);
    if (isNum(v0)) set(null, v0); else out.textContent = input.value;
    return { set };
  }

  /* --- 文字 --- */
  function buildLabel(box, item) {
    const p = item.props;
    box.appendChild(el('div', {
      class: 'bdp-label',
      style: `font-size:${Number(p.size) || 16}px;font-weight:${p.bold ? 700 : 400};text-align:${p.align || 'left'};${p.color ? `color:${p.color};` : ''}`,
      text: p.text || '',
    }));
    return { set() {} };
  }

  /* ---------------- パネル本体 ---------------- */

  function createPanel(root, io) {
    let layout = { version: 1, size: { w: 1000, h: 560 }, grid: 10, items: [] };
    let saved = clone(layout);
    let canEdit = false;
    let editing = false;
    let dirty = false;
    let selected = null;
    let scale = 1;
    let fileName = null;
    const values = {};
    const hist = {};
    const views = new Map(); // item id → { item, el, inst }

    const ctx = {
      value: (t) => (t ? values[t] : undefined),
      history: (t) => hist[t] || [],
      send: (topic, payload) => {
        if (!topic) { flash('信号名が空なので送れません（編集で設定）', 'warn'); return; }
        io.action(topic, payload);
      },
      editing: () => editing,
      scale: () => scale,
    };

    root.classList.add('bdp');
    root.tabIndex = 0;
    const msg = el('span', { class: 'bdp-msg' });
    const bar = el('div', { class: 'bdp-bar' });
    const palette = el('div', { class: 'bdp-palette' });
    const stage = el('div', { class: 'bdp-stage' });
    const wrap = el('div', { class: 'bdp-wrap' }, stage);
    const props = el('div', { class: 'bdp-props' });
    root.appendChild(bar);
    root.appendChild(el('div', { class: 'bdp-body' }, palette, wrap, props));

    let msgTimer = null;
    function flash(text, kind) {
      msg.textContent = text || '';
      msg.className = `bdp-msg ${kind || ''}`;
      clearTimeout(msgTimer);
      if (kind === 'ok') msgTimer = setTimeout(() => { msg.textContent = ''; renderBar(); }, 4000);
    }
    function setDirty(v) { dirty = v; renderBar(); }

    /* --- 上の帯 --- */
    function renderBar() {
      bar.textContent = '';
      if (!editing) {
        bar.appendChild(msg);
        if (dirty && !msg.textContent) { msg.textContent = '保存していない変更があります'; msg.className = 'bdp-msg warn'; }
        bar.appendChild(el('span', { class: 'bdp-sp' }));
        if (canEdit) bar.appendChild(el('button', { class: 'bdp-btn', text: '✎ 編集', title: '部品を置く・動かす・設定する', onclick: () => setEditing(true) }));
        bar.style.display = canEdit || msg.textContent ? '' : 'none';
        return;
      }
      bar.style.display = '';
      const num = (val, onchange, title) => {
        const i = el('input', { type: 'number', value: val, title });
        i.addEventListener('change', () => onchange(Number(i.value)));
        return i;
      };
      bar.appendChild(el('b', { text: '編集中' }));
      bar.appendChild(el('label', null, '幅 ', num(layout.size.w, (v) => { if (v >= 200 && v <= 4000) { layout.size.w = Math.round(v); setDirty(true); relayout(); } }, 'パネルの幅（px）')));
      bar.appendChild(el('label', null, '高さ ', num(layout.size.h, (v) => { if (v >= 120 && v <= 4000) { layout.size.h = Math.round(v); setDirty(true); relayout(); } }, 'パネルの高さ（px）')));
      bar.appendChild(el('label', null, '格子 ', num(layout.grid, (v) => { if (v >= 1 && v <= 100) { layout.grid = Math.round(v); setDirty(true); relayout(); } }, '動かすときの刻み（px）')));
      bar.appendChild(el('span', { class: 'bdp-sp' }));
      bar.appendChild(msg);
      if (dirty && !msg.textContent) { msg.textContent = '未保存'; msg.className = 'bdp-msg warn'; }
      bar.appendChild(el('button', { class: 'bdp-btn primary', text: '保存', disabled: !dirty, onclick: doSave }));
      bar.appendChild(el('button', { class: 'bdp-btn', text: '元に戻す', title: '最後に保存した配置に戻す', disabled: !dirty, onclick: revert }));
      bar.appendChild(el('button', { class: 'bdp-btn', text: '編集を終わる', onclick: () => setEditing(false) }));
    }

    /* --- 左の部品一覧 --- */
    function renderPalette() {
      palette.textContent = '';
      palette.appendChild(el('div', { class: 'bdp-pal-head', text: '部品（ドラッグして置く）' }));
      for (const [type, def] of Object.entries(TYPES)) {
        const it = el('div', { class: 'bdp-pal-item', title: `${def.name}：パネルへドラッグ（クリックで左上に追加）` }, el('span', { class: 'ic', text: def.icon }), def.name);
        it.addEventListener('pointerdown', (ev) => startPaletteDrag(ev, type));
        palette.appendChild(it);
      }
    }

    function newItem(type, x, y) {
      const def = TYPES[type];
      const g = layout.grid || 1;
      const snap = (v) => Math.round(v / g) * g;
      const item = {
        id: `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        type,
        x: Math.max(0, Math.min(layout.size.w - def.w, snap(x))),
        y: Math.max(0, Math.min(layout.size.h - def.h, snap(y))),
        w: def.w,
        h: def.h,
        props: clone(def.props),
      };
      layout.items.push(item);
      renderItem(item);
      select(item.id);
      setDirty(true);
      root.focus();
    }

    function startPaletteDrag(ev, type) {
      if (ev.button !== 0) return;
      ev.preventDefault();
      const def = TYPES[type];
      const sx = ev.clientX, sy = ev.clientY;
      let ghost = null;
      const move = (e) => {
        if (!ghost && Math.hypot(e.clientX - sx, e.clientY - sy) > 4) {
          ghost = el('div', { class: 'bdp-ghost', text: `${def.icon} ${def.name}` });
          ghost.style.width = `${def.w * scale}px`;
          ghost.style.height = `${def.h * scale}px`;
          document.body.appendChild(ghost);
        }
        if (ghost) { ghost.style.left = `${e.clientX - 10}px`; ghost.style.top = `${e.clientY - 10}px`; }
      };
      const up = (e) => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        if (!ghost) {
          // クリック：空いていそうな左上に置く
          const n = layout.items.length % 10;
          newItem(type, 20 + n * 20, 20 + n * 20);
          return;
        }
        ghost.remove();
        const r = stage.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
        newItem(type, (e.clientX - r.left) / scale - 10 / scale, (e.clientY - r.top) / scale - 10 / scale);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    }

    /* --- 部品を描く --- */
    function place(v) {
      const { item } = v;
      v.el.style.left = `${item.x}px`;
      v.el.style.top = `${item.y}px`;
      v.el.style.width = `${item.w}px`;
      v.el.style.height = `${item.h}px`;
    }

    function renderItem(item) {
      const old = views.get(item.id);
      const box = el('div', { class: 'bdp-content' });
      const cover = el('div', { class: 'bdp-cover' });
      const handle = el('div', { class: 'bdp-handle', title: '大きさを変える' });
      const node = el('div', { class: `bdp-item bdp-t-${item.type}` }, box, cover, handle);
      if (selected === item.id) node.classList.add('sel');
      let inst;
      try {
        inst = (TYPES[item.type] || TYPES.label).build(box, item, ctx);
      } catch (e) {
        box.textContent = `表示できません: ${e.message}`;
        inst = { set() {} };
      }
      const v = { item, el: node, inst };
      place(v);
      cover.addEventListener('pointerdown', (ev) => startMove(ev, item, 'move'));
      handle.addEventListener('pointerdown', (ev) => startMove(ev, item, 'resize'));
      if (old) stage.replaceChild(node, old.el); else stage.appendChild(node);
      views.set(item.id, v);
    }

    function renderAll() {
      stage.textContent = '';
      views.clear();
      if (selected && !layout.items.some((i) => i.id === selected)) selected = null;
      for (const it of layout.items) renderItem(it);
      if (!layout.items.length && !editing) {
        stage.appendChild(el('div', { class: 'bdp-empty', text: canEdit ? '部品がありません。右上の「✎ 編集」から置いてください。' : '部品がありません。' }));
      }
      relayout();
      renderProps();
    }

    function relayout() {
      const W = wrap.clientWidth || root.clientWidth || layout.size.w;
      scale = Math.max(0.2, Math.min(2, W / layout.size.w));
      stage.style.width = `${layout.size.w}px`;
      stage.style.height = `${layout.size.h}px`;
      stage.style.transform = `scale(${scale})`;
      wrap.style.height = `${Math.ceil(layout.size.h * scale)}px`;
      for (const v of views.values()) if (v.inst.resize) v.inst.resize();
    }

    /* --- 動かす・大きさを変える --- */
    function startMove(ev, item, mode) {
      if (!editing || ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      select(item.id);
      root.focus();
      const sx = ev.clientX, sy = ev.clientY;
      const o = { x: item.x, y: item.y, w: item.w, h: item.h };
      const g = layout.grid || 1;
      const snap = (v) => Math.round(v / g) * g;
      let changed = false;
      const target = ev.currentTarget;
      try { target.setPointerCapture(ev.pointerId); } catch (_) { /* 無視 */ }
      const move = (e) => {
        const dx = (e.clientX - sx) / scale;
        const dy = (e.clientY - sy) / scale;
        if (mode === 'move') {
          item.x = snap(o.x + dx);
          item.y = snap(o.y + dy);
        } else {
          item.w = Math.max(20, snap(o.w + dx));
          item.h = Math.max(20, snap(o.h + dy));
        }
        changed = changed || item.x !== o.x || item.y !== o.y || item.w !== o.w || item.h !== o.h;
        const v = views.get(item.id);
        if (v) place(v);
      };
      const up = () => {
        target.removeEventListener('pointermove', move);
        target.removeEventListener('pointerup', up);
        target.removeEventListener('pointercancel', up);
        if (!changed) return;
        if (mode === 'resize') renderItem(item); // 大きさで描き方が変わる部品があるので描き直す
        setDirty(true);
        renderProps();
      };
      target.addEventListener('pointermove', move);
      target.addEventListener('pointerup', up);
      target.addEventListener('pointercancel', up);
    }

    stage.addEventListener('pointerdown', (ev) => {
      if (editing && ev.target === stage) { select(null); root.focus(); }
    });

    root.addEventListener('keydown', (ev) => {
      if (!editing || !selected) return;
      const tag = (ev.target && ev.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      const item = layout.items.find((i) => i.id === selected);
      if (!item) return;
      const step = ev.shiftKey ? 1 : layout.grid || 1;
      const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (ev.key === 'Delete' || ev.key === 'Backspace') { ev.preventDefault(); removeItem(item.id); return; }
      if (moves[ev.key]) {
        ev.preventDefault();
        item.x += moves[ev.key][0];
        item.y += moves[ev.key][1];
        place(views.get(item.id));
        setDirty(true);
        renderProps();
      }
    });

    function select(id) {
      selected = id;
      for (const [k, v] of views) v.el.classList.toggle('sel', k === id);
      renderProps();
    }

    function removeItem(id) {
      const i = layout.items.findIndex((x) => x.id === id);
      if (i < 0) return;
      layout.items.splice(i, 1);
      const v = views.get(id);
      if (v) v.el.remove();
      views.delete(id);
      selected = null;
      setDirty(true);
      renderProps();
    }

    /* --- 右の設定欄 --- */
    function renderProps() {
      props.textContent = '';
      if (!editing) return;
      const item = layout.items.find((i) => i.id === selected);
      if (!item) {
        props.appendChild(el('div', { class: 'bdp-hint' },
          el('b', { text: '使い方' }),
          el('div', { text: '・左の部品をパネルへドラッグして置く' }),
          el('div', { text: '・部品をドラッグで移動、右下の角で大きさを変える' }),
          el('div', { text: '・部品をクリックすると、ここで設定できる（信号名＝msg.topic）' }),
          el('div', { text: '・Delete で消す、矢印キーで少しずつ動かす（Shift で 1px）' }),
          el('div', { text: '・終わったら上の「保存」' })));
        return;
      }
      const def = TYPES[item.type];
      props.appendChild(el('b', { text: `${def.icon} ${def.name}` }));
      const changed = (rerender) => { setDirty(true); if (rerender) renderItem(item); };
      for (const [key, label, kind, options] of def.fields) {
        let input;
        const cur = item.props[key];
        if (kind === 'select') {
          input = el('select', null, ...options.map(([v, l]) => el('option', { value: v, selected: String(cur) === v, text: l })));
        } else if (kind === 'check') {
          input = el('input', { type: 'checkbox' });
          input.checked = !!cur;
        } else if (kind === 'color') {
          input = el('input', { type: 'text', value: cur || '', placeholder: '#1976d2' });
        } else {
          input = el('input', { type: kind === 'text' ? 'text' : 'number', value: cur === undefined || cur === null ? '' : cur, step: 'any' });
        }
        const apply = () => {
          let v;
          if (kind === 'check') v = input.checked;
          else if (kind === 'number') v = input.value === '' ? 0 : Number(input.value);
          else if (kind === 'numopt') v = input.value === '' ? '' : Number(input.value);
          else v = input.value;
          if (item.props[key] === v) return;
          item.props[key] = v;
          changed(true);
        };
        input.addEventListener(kind === 'check' || kind === 'select' ? 'change' : 'input', apply);
        props.appendChild(kind === 'check' ? el('label', { class: 'chk' }, input, label) : el('label', null, label, input));
      }
      // 位置と大きさ
      const posRow = el('div', { class: 'row' });
      for (const k of ['x', 'y', 'w', 'h']) {
        const i = el('input', { type: 'number', value: item[k], title: { x: '左', y: '上', w: '幅', h: '高さ' }[k] });
        i.addEventListener('change', () => {
          const n = Math.round(Number(i.value));
          if (!Number.isFinite(n)) return;
          item[k] = k === 'w' || k === 'h' ? Math.max(20, n) : n;
          renderItem(item);
          setDirty(true);
        });
        posRow.appendChild(el('label', null, { x: '左', y: '上', w: '幅', h: '高さ' }[k], i));
      }
      props.appendChild(posRow);
      const btns = el('div', { class: 'row' });
      btns.appendChild(el('button', { class: 'bdp-btn', text: '複製', onclick: () => {
        const c = clone(item);
        c.id = `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        c.x += (layout.grid || 10) * 2;
        c.y += (layout.grid || 10) * 2;
        layout.items.push(c);
        renderItem(c);
        select(c.id);
        setDirty(true);
      } }));
      btns.appendChild(el('button', { class: 'bdp-btn', text: '前へ', title: 'いちばん手前に', onclick: () => reorder(item, true) }));
      btns.appendChild(el('button', { class: 'bdp-btn', text: '後ろへ', title: 'いちばん奥に', onclick: () => reorder(item, false) }));
      btns.appendChild(el('button', { class: 'bdp-btn danger', text: '削除', onclick: () => removeItem(item.id) }));
      props.appendChild(btns);
    }

    function reorder(item, front) {
      const i = layout.items.indexOf(item);
      layout.items.splice(i, 1);
      if (front) layout.items.push(item); else layout.items.unshift(item);
      const v = views.get(item.id);
      if (front) stage.appendChild(v.el); else stage.insertBefore(v.el, stage.firstChild);
      setDirty(true);
    }

    /* --- モード・保存 --- */
    function setEditing(on) {
      editing = on && canEdit;
      root.classList.toggle('bdp-editing', editing);
      if (!editing) selected = null;
      msg.textContent = '';
      renderPalette();
      palette.style.display = editing ? '' : 'none';
      props.style.display = editing ? '' : 'none';
      renderBar();
      renderAll();
    }

    function doSave() {
      flash('保存しています…');
      io.save(clone(layout));
    }

    function revert() {
      layout = clone(saved);
      selected = null;
      setDirty(false);
      flash('最後に保存した配置に戻しました', 'ok');
      renderAll();
    }

    /* --- 値 --- */
    function setValue(topic, v, t) {
      if (topic === undefined || topic === null || topic === '') return;
      const k = String(topic);
      values[k] = v;
      const n = typeof v === 'boolean' ? (v ? 1 : 0) : Number(v);
      if (v !== null && v !== '' && Number.isFinite(n)) {
        const h = hist[k] || (hist[k] = []);
        h.push([t, n]);
        if (h.length > 2000) h.splice(0, h.length - 2000);
      }
      for (const view of views.values()) if (topicsOf(view.item).includes(k)) view.inst.set(k, v);
    }

    const ticker = setInterval(() => {
      for (const v of views.values()) if (v.inst.tick) v.inst.tick();
    }, 250);
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => relayout()) : null;
    if (ro) ro.observe(root);

    renderPalette();
    palette.style.display = 'none';
    props.style.display = 'none';
    renderBar();
    renderAll();

    return {
      init(d) {
        if (!d) return;
        canEdit = !!d.canEdit;
        fileName = d.file || null;
        for (const [k, h] of Object.entries(d.history || {})) hist[k] = h.slice();
        for (const [k, o] of Object.entries(d.values || {})) values[k] = o && typeof o === 'object' && 'v' in o ? o.v : o;
        const incoming = d.layout || layout;
        if (dirty) {
          saved = clone(incoming); // 編集中の変更は残す（つながり直したとき）
        } else {
          layout = clone(incoming);
          saved = clone(incoming);
        }
        if (!canEdit && editing) editing = false;
        root.classList.toggle('bdp-editing', editing);
        renderBar();
        renderAll();
      },
      onMsg(m) {
        if (!m || typeof m !== 'object') return;
        const t = Date.now();
        const p = m.payload;
        const isObj = p && typeof p === 'object' && !Array.isArray(p);
        if (m.topic !== undefined && m.topic !== null && m.topic !== '' && !isObj) setValue(m.topic, p, t);
        else if (isObj) for (const [k, v] of Object.entries(p)) if (v === null || typeof v !== 'object') setValue(k, v, t);
      },
      remoteLayout(l) {
        if (!l) return;
        if (JSON.stringify(l) === JSON.stringify(saved) && !dirty) return;
        saved = clone(l);
        if (dirty) {
          flash('ほかの画面（またはファイル）で配置が変わりました。「元に戻す」でそれを読み込みます', 'warn');
          return;
        }
        layout = clone(l);
        renderAll();
      },
      saved(r) {
        if (r && r.ok) {
          saved = clone(layout);
          fileName = r.file || fileName;
          setDirty(false);
          flash(`保存しました（panels/${fileName}）`, 'ok');
        } else {
          flash(`保存できません: ${(r && r.error) || '不明'}`, 'err');
        }
        renderBar();
      },
      destroy() {
        clearInterval(ticker);
        if (ro) ro.disconnect();
        root.textContent = '';
      },
    };
  }

  /* ---------------- 見た目 ---------------- */

  const CSS = `
.bdp{position:relative;width:100%;font-size:14px;color:rgb(var(--v-theme-on-group-background,33,33,33));-webkit-user-select:none;user-select:none;outline:none}
.bdp-bar{display:flex;align-items:center;gap:8px;min-height:30px;flex-wrap:wrap;font-size:12px;margin-bottom:4px}
.bdp-bar label{display:flex;align-items:center;gap:3px}
.bdp-bar input{width:64px;font:inherit;padding:2px 4px;border:1px solid rgba(128,128,128,.5);border-radius:3px;background:transparent;color:inherit}
.bdp-sp{flex:1}
.bdp-btn{border:1px solid rgba(128,128,128,.55);border-radius:4px;background:transparent;color:inherit;padding:3px 10px;cursor:pointer;font-size:12px;line-height:1.4}
.bdp-btn:hover{background:rgba(128,128,128,.12)}
.bdp-btn.primary{background:#1976d2;color:#fff;border-color:#1976d2}
.bdp-btn.danger{color:#d32f2f;border-color:#d32f2f}
.bdp-btn:disabled{opacity:.4;cursor:default}
.bdp-msg{font-size:12px}.bdp-msg.err{color:#d32f2f}.bdp-msg.ok{color:#2e7d32}.bdp-msg.warn{color:#e65100}
.bdp-body{display:flex;gap:8px;align-items:flex-start}
.bdp-palette{width:118px;flex:0 0 118px;display:flex;flex-direction:column;gap:4px}
.bdp-pal-head{font-size:11px;opacity:.7}
.bdp-pal-item{border:1px solid rgba(128,128,128,.45);border-radius:4px;padding:5px 8px;cursor:grab;font-size:13px;background:rgba(128,128,128,.07);touch-action:none}
.bdp-pal-item:hover{background:rgba(25,118,210,.12)}
.bdp-pal-item .ic{display:inline-block;width:20px;text-align:center;margin-right:4px}
.bdp-ghost{position:fixed;z-index:10000;pointer-events:none;border:2px dashed #1976d2;background:rgba(25,118,210,.12);border-radius:4px;display:flex;align-items:center;justify-content:center;font-size:13px;color:#1976d2;min-width:60px;min-height:24px}
.bdp-wrap{flex:1;min-width:0;position:relative;overflow:hidden}
.bdp-stage{position:absolute;left:0;top:0;transform-origin:0 0}
.bdp-editing .bdp-stage{background-color:rgba(128,128,128,.04);background-image:linear-gradient(rgba(128,128,128,.14) 1px,transparent 1px),linear-gradient(90deg,rgba(128,128,128,.14) 1px,transparent 1px);background-size:20px 20px;outline:1px dashed rgba(128,128,128,.7)}
.bdp-item{position:absolute;box-sizing:border-box}
.bdp-content{position:absolute;inset:0;overflow:hidden;padding:2px;box-sizing:border-box}
.bdp-cover{position:absolute;inset:0;display:none;cursor:move;touch-action:none}
.bdp-editing .bdp-cover{display:block}
.bdp-editing .bdp-item{outline:1px dashed rgba(128,128,128,.55)}
.bdp-item.sel{outline:2px solid #1976d2!important;z-index:5}
.bdp-handle{position:absolute;right:-7px;bottom:-7px;width:12px;height:12px;background:#fff;border:2px solid #1976d2;border-radius:2px;cursor:nwse-resize;display:none;touch-action:none}
.bdp-editing .bdp-item.sel .bdp-handle{display:block}
.bdp-props{width:230px;flex:0 0 230px;font-size:12px;display:flex;flex-direction:column;gap:6px}
.bdp-props label{display:flex;flex-direction:column;gap:2px}
.bdp-props label.chk{flex-direction:row;align-items:center;gap:6px}
.bdp-props input,.bdp-props select{font:inherit;padding:3px 5px;border:1px solid rgba(128,128,128,.5);border-radius:3px;background:transparent;color:inherit;min-width:0}
.bdp-props select option{color:#000}
.bdp-props .row{display:flex;gap:4px;flex-wrap:wrap}
.bdp-props .row label{flex:1;min-width:44px}
.bdp-hint{display:flex;flex-direction:column;gap:4px;opacity:.85}
.bdp-empty{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;opacity:.6;font-size:16px}
.bdp-col{display:flex;flex-direction:column;height:100%}
.bdp-title{font-weight:700;text-align:center;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:0 0 auto;line-height:18px}
.bdp-gauge-svg{flex:1;min-height:0;width:100%}
.bdp-canvas{width:100%;height:100%;display:block}
.bdp-numrow{flex:1;display:flex;align-items:center;justify-content:center;gap:4px;min-height:0;overflow:hidden}
.bdp-big{font-weight:700;line-height:1;white-space:nowrap}
.bdp-unit{opacity:.7;font-size:13px}
.bdp-led{display:flex;align-items:center;gap:8px;height:100%}
.bdp-led i{width:18px;height:18px;border-radius:50%;background:#5a2a2a;flex:0 0 auto;box-shadow:inset 0 0 4px rgba(0,0,0,.6)}
.bdp-led.on i{background:var(--led);box-shadow:0 0 10px var(--led)}
.bdp-sw{display:flex;align-items:center;justify-content:space-between;height:100%;gap:8px;cursor:pointer}
.bdp-sw .track{width:42px;height:22px;border-radius:11px;background:rgba(128,128,128,.45);position:relative;transition:background .15s;flex:0 0 auto}
.bdp-sw .track::after{content:'';position:absolute;left:2px;top:2px;width:18px;height:18px;border-radius:50%;background:#fff;transition:left .15s;box-shadow:0 1px 2px rgba(0,0,0,.4)}
.bdp-sw.on .track{background:#1976d2}
.bdp-sw.on .track::after{left:22px}
.bdp-button{width:100%;height:100%;border:none;border-radius:4px;color:#fff;font-size:14px;cursor:pointer;box-shadow:0 1px 3px rgba(0,0,0,.3)}
.bdp-button:active{filter:brightness(.85)}
.bdp-slider{display:flex;flex-direction:column;justify-content:center;height:100%;gap:2px}
.bdp-slider .head{display:flex;justify-content:space-between;gap:8px}
.bdp-slider input{width:100%;margin:0;accent-color:#1976d2}
.bdp-sl-val{font-weight:700}
.bdp-label{height:100%;display:block;overflow:hidden;white-space:pre-wrap;line-height:1.25}
`;
  function injectCss() {
    if (document.getElementById('bdp-css')) return;
    const s = document.createElement('style');
    s.id = 'bdp-css';
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  /* ---------------- ダッシュボードの部品（Vue） ---------------- */

  const BusdojoPanel = {
    name: 'BusdojoPanel',
    inject: ['$socket'],
    props: {
      id: { type: String, required: true },
      props: { type: Object, default: () => ({}) },
      state: { type: Object, default: () => ({}) },
    },
    render() {
      return window.Vue.h('div', { ref: 'root', class: ['bdp-host', this.props && this.props.className].filter(Boolean).join(' ') });
    },
    mounted() {
      injectCss();
      const sock = this.$socket;
      const id = this.id;
      this.panel = createPanel(this.$refs.root, {
        save: (layout) => sock.emit('bdp-save', id, layout),
        action: (topic, payload) => sock.emit('bdp-action', id, { topic, payload }),
      });
      this.handlers = {
        [`bdp-init:${id}`]: (d) => this.panel.init(d),
        [`msg-input:${id}`]: (m) => this.panel.onMsg(m),
        [`bdp-layout:${id}`]: (l) => this.panel.remoteLayout(l),
        [`bdp-saved:${id}`]: (r) => this.panel.saved(r),
        connect: () => sock.emit('bdp-load', id),
      };
      for (const [ev, fn] of Object.entries(this.handlers)) sock.on(ev, fn);
      sock.emit('bdp-load', id);
    },
    unmounted() {
      for (const [ev, fn] of Object.entries(this.handlers || {})) this.$socket.off(ev, fn);
      if (this.panel) this.panel.destroy();
    },
  };

  window[WIDGET] = window[WIDGET] || {};
  window[WIDGET].BusdojoPanel = BusdojoPanel;
})();
