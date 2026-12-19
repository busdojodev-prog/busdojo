/**
 * busdojo-panel：ダッシュボードの中で、部品（メーター・グラフ・スイッチなど）を自由な位置に置けるパネル。
 *
 * 配置と設定は「パネルのファイル」（JSON）に保存する。
 *   既定の置き場所   <userDir>/panels/<ノードの id>.json（BusDojo のフォルダの panels/）
 *   BUSDOJO_PANEL_DIR があれば、保存はそこ（書き出した exe：ドキュメント\BusDojo\<アプリ名>\panels）。
 *   読むときは、保存先 → <userDir>/panels の順に探す（exe に同梱した配置が最初の形になる）。
 *   BUSDOJO_PANEL_EDIT=0 なら、画面からの編集・保存を許さない。
 *
 * 入力：msg.topic が信号名、msg.payload が値。topic なしで payload がオブジェクトなら、キーを信号名として全部。
 * 出力：画面のスイッチ・ボタン・スライダーを操作したとき { topic, payload }。
 *
 * 画面とのやり取り（socket.io。どれも 1 番目の引数がこのノードの id）
 *   bdp-load            → bdp-init:<id> { layout, values, history, canEdit }
 *   bdp-save (layout)   → bdp-saved:<id> { ok, error, savedAt }、全員に bdp-layout:<id> layout
 *   bdp-action ({topic, payload}) → 出力に送る。全員に msg-input:<id> { topic, payload }
 *   値は、ダッシュボードが入力の msg をそのまま msg-input:<id> で全員に送る
 */
'use strict';

const fs = require('fs');
const path = require('path');

const TYPES = new Set(['gauge', 'chart', 'number', 'led', 'switch', 'button', 'slider', 'label']);
const HISTORY_MAX = 600; // 信号ごとに覚えておく点の数（グラフを開き直したとき用）
const HISTORY_MS = 10 * 60 * 1000;

function defaultLayout() {
  return { version: 1, size: { w: 1000, h: 560 }, grid: 10, items: [] };
}

function num(v, def, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

/** 画面から届いた配置を確かめて、きれいにする（おかしければ Error） */
function cleanLayout(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) throw new Error('配置の形が違います');
  if (raw.items.length > 300) throw new Error('部品が多すぎます（300 まで）');
  const size = raw.size || {};
  const out = {
    version: 1,
    size: { w: Math.round(num(size.w, 1000, 200, 4000)), h: Math.round(num(size.h, 560, 120, 4000)) },
    grid: Math.round(num(raw.grid, 10, 1, 100)),
    items: [],
  };
  const ids = new Set();
  for (const it of raw.items) {
    if (!it || !TYPES.has(it.type)) continue;
    let id = String(it.id || '').replace(/[^\w-]/g, '').slice(0, 32);
    if (!id || ids.has(id)) id = `i${Math.random().toString(36).slice(2, 10)}`;
    ids.add(id);
    const props = {};
    for (const [k, v] of Object.entries(it.props || {})) {
      if (!/^\w{1,32}$/.test(k)) continue;
      if (typeof v === 'string') props[k] = v.slice(0, 500);
      else if (typeof v === 'number' && Number.isFinite(v)) props[k] = v;
      else if (typeof v === 'boolean' || v === null) props[k] = v;
    }
    out.items.push({
      id,
      type: it.type,
      x: Math.round(num(it.x, 0, -2000, 8000)),
      y: Math.round(num(it.y, 0, -2000, 8000)),
      w: Math.round(num(it.w, 100, 10, 4000)),
      h: Math.round(num(it.h, 60, 10, 4000)),
      props,
    });
  }
  return out;
}

module.exports = function (RED) {
  function PanelNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;

    const bundledDir = path.join(RED.settings.userDir || process.cwd(), 'panels');
    const saveDir = process.env.BUSDOJO_PANEL_DIR || bundledDir;
    const saveFile = path.join(saveDir, `${node.id}.json`);
    const bundledFile = path.join(bundledDir, `${node.id}.json`);
    const canEdit = config.editable !== false && process.env.BUSDOJO_PANEL_EDIT !== '0';

    let layout = defaultLayout();
    let loadedFrom = null;
    let nsp = null; // socket.io（どれかの画面がつながったら覚える。全員に送るのに使う）
    let selfWriteAt = 0;
    const values = {}; // topic → { v, t }
    const history = {}; // topic → [[t, v], …]（数値だけ）

    function readLayout() {
      for (const f of [saveFile, bundledFile]) {
        try {
          const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
          layout = cleanLayout(raw);
          loadedFrom = f;
          return true;
        } catch (e) {
          if (e.code !== 'ENOENT') node.warn(`パネルのファイルを読めません（${f}）: ${e.message}`);
        }
      }
      loadedFrom = null;
      return false;
    }
    readLayout();

    function showStatus() {
      const where = loadedFrom ? path.basename(path.dirname(loadedFrom)) + '/' + path.basename(loadedFrom) : '配置なし（画面の「編集」で作る）';
      node.status({ fill: loadedFrom ? 'green' : 'grey', shape: 'dot', text: `部品 ${layout.items.length} 個・${where}${canEdit ? '' : '・編集不可'}` });
    }
    showStatus();

    // AI や人がファイルを直接書き換えたら、読み直して画面にも送る
    const onFileChange = () => {
      if (Date.now() - selfWriteAt < 2000) return;
      if (readLayout()) {
        showStatus();
        if (nsp) nsp.emit(`bdp-layout:${node.id}`, layout);
      }
    };
    fs.watchFile(saveFile, { interval: 1500 }, onFileChange);

    function setValue(topic, v, t) {
      if (topic === undefined || topic === null || topic === '') return;
      const k = String(topic);
      values[k] = { v, t };
      const n = typeof v === 'boolean' ? (v ? 1 : 0) : Number(v);
      if (v !== null && v !== '' && Number.isFinite(n)) {
        const h = history[k] || (history[k] = []);
        h.push([t, n]);
        if (h.length > HISTORY_MAX) h.splice(0, h.length - HISTORY_MAX);
        while (h.length && h[0][0] < t - HISTORY_MS) h.shift();
      }
    }

    function absorb(msg) {
      const t = Date.now();
      const p = msg.payload;
      const isObj = p && typeof p === 'object' && !Array.isArray(p) && !Buffer.isBuffer(p);
      if (msg.topic !== undefined && msg.topic !== null && msg.topic !== '' && !isObj) setValue(msg.topic, p, t);
      else if (isObj) for (const [k, v] of Object.entries(p)) if (v === null || typeof v !== 'object') setValue(k, v, t);
    }

    const evts = {
      onInput(msg) { absorb(msg); }, // そのまま msg-input:<id> で画面に届く（ダッシュボードがする）。先へは流さない
      onSocket: {
        connection(conn) { nsp = conn.nsp; },
        'bdp-load': (conn, id) => {
          if (id !== node.id) return;
          nsp = conn.nsp;
          conn.emit(`bdp-init:${node.id}`, { layout, values, history, canEdit, file: loadedFrom ? path.basename(loadedFrom) : null });
        },
        'bdp-save': (conn, id, raw) => {
          if (id !== node.id) return;
          nsp = conn.nsp;
          let res;
          try {
            if (!canEdit) throw new Error('このパネルは編集できない設定です');
            const clean = cleanLayout(raw);
            const text = `${JSON.stringify(clean, null, 2)}\n`;
            if (text.length > 512 * 1024) throw new Error('配置が大きすぎます');
            fs.mkdirSync(saveDir, { recursive: true });
            const tmp = `${saveFile}.tmp-${process.pid}`;
            selfWriteAt = Date.now();
            fs.writeFileSync(tmp, text);
            fs.renameSync(tmp, saveFile);
            layout = clean;
            loadedFrom = saveFile;
            showStatus();
            res = { ok: true, savedAt: new Date().toISOString(), file: path.basename(saveFile) };
            node.log(`パネルを保存しました: ${saveFile}（部品 ${clean.items.length} 個）`);
            conn.nsp.emit(`bdp-layout:${node.id}`, layout);
          } catch (e) {
            res = { ok: false, error: e.message };
            node.warn(`パネルを保存できません: ${e.message}`);
          }
          conn.emit(`bdp-saved:${node.id}`, res);
        },
        'bdp-action': (conn, id, a) => {
          if (id !== node.id || !a || typeof a !== 'object') return;
          nsp = conn.nsp;
          const topic = String(a.topic || '').slice(0, 100);
          if (!topic) return;
          const payload = a.payload;
          if (payload !== null && typeof payload === 'object') return;
          setValue(topic, payload, Date.now());
          conn.nsp.emit(`msg-input:${node.id}`, { topic, payload });
          node.send({ topic, payload, panel: node.id });
        },
      },
    };

    const group = RED.nodes.getNode(config.group);
    if (group) group.register(node, config, evts);
    else node.error('ダッシュボードのグループが選ばれていません');

    node.on('close', () => { fs.unwatchFile(saveFile, onFileChange); });
  }

  RED.nodes.registerType('busdojo-panel', PanelNode);
};

module.exports.cleanLayout = cleanLayout;
