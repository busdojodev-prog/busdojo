#!/usr/bin/env node
/**
 * BusDojo Node-RED MCP サーバー（標準入出力。依存パッケージなし）
 *
 * AI（Claude Code / Claude Desktop など）が、動いている Node-RED のフローを読み書きするための口。
 * Node-RED の管理 API（http://127.0.0.1:1880/editor）だけを使う。
 *
 *   NODE_RED_URL  既定 http://127.0.0.1:1880/editor（管理 API の場所）
 *
 * ツール:
 *   nr_get_flows       フローを読む（タブで絞れる）
 *   nr_set_function    Function ノードのコード等を書き換えてデプロイ
 *   nr_update_nodes    ノードを足す・書き換える・消して、デプロイ（線の付け替えもこれ）
 *   nr_list_node_types 使えるノードの種類
 *   nr_inject          inject ノードを押す
 *   nr_debug           debug ノードの出力を数秒集める
 *   nr_layout_guide    BusDojo の決まり（AI 向けの手引き）を読む
 *   nr_screenshot      ダッシュボードの画面を撮って画像で返す（Edge / Chrome をヘッドレスで使う）
 *   nr_simulation      シミュレーション（CAN の通信）の状態を見る・始める・止める
 *   nr_export          選んだタブを単体の exe に書き出し始める（数分かかる）
 *   nr_export_status   書き出しの進み具合。終わったら exe を BusDojo の dist/ に置き、その場所を返す
 *
 *   BUSDOJO_BROWSER    画面を撮るブラウザの場所（省略時は Edge → Chrome の順に探す）
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

// 管理 API は /editor の下（settings.js の httpAdminRoot）
const BASE = (process.env.NODE_RED_URL || 'http://127.0.0.1:1880/editor').replace(/\/+$/, '');
const GUIDE = path.join(__dirname, '..', 'AI-GUIDE.md');
const SERVER_INFO = { name: 'busdojo-nodered', version: '0.2.0' };

/* ---------------- Node-RED 管理 API ---------------- */

async function api(method, p, body, headers = {}) {
  let res;
  try {
    res = await fetch(BASE + p, {
      method,
      headers: { 'Content-Type': 'application/json', 'Node-RED-API-Version': 'v2', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    throw new Error(`Node-RED（${BASE}）につながりません。start.cmd で起動しているか確かめてください: ${e.message}`);
  }
  const text = await res.text();
  let data = text;
  try { data = text ? JSON.parse(text) : null; } catch {}
  if (!res.ok) {
    const msg = data && data.message ? data.message : text;
    const err = new Error(`${method} ${p} → ${res.status}: ${msg}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function getFlows() {
  const d = await api('GET', '/flows');
  return { rev: d.rev, flows: d.flows };
}

async function deploy(rev, flows) {
  const d = await api('POST', '/flows', { rev, flows }, { 'Node-RED-Deployment-Type': 'nodes' });
  return d && d.rev;
}

/** 読み直し → 変更 → デプロイ。ほかで変わっていたら（409）1 回だけやり直す */
async function modifyFlows(fn) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { rev, flows } = await getFlows();
    const result = fn(flows);
    try {
      const newRev = await deploy(rev, flows);
      return { rev: newRev, ...result };
    } catch (e) {
      if (e.status !== 409 || attempt === 1) throw e;
    }
  }
  throw new Error('unreachable');
}

/* ---------------- 画面を撮る（ヘッドレスのブラウザを DevTools プロトコルで動かす） ---------------- */

function findBrowser() {
  const list = [];
  if (process.env.BUSDOJO_BROWSER) list.push(process.env.BUSDOJO_BROWSER);
  if (process.platform === 'win32') {
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const local = process.env.LOCALAPPDATA || '';
    list.push(
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    );
  } else if (process.platform === 'darwin') {
    list.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  } else {
    for (const dir of (process.env.PATH || '').split(':')) {
      for (const n of ['microsoft-edge', 'google-chrome', 'chromium', 'chromium-browser']) list.push(path.join(dir, n));
    }
  }
  return list.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** DevTools プロトコルの 1 本の接続。send は結果を待つ。イベントは on で受ける */
function cdpConnect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0;
    const waiting = new Map();
    const handlers = [];
    ws.onerror = () => reject(new Error('ブラウザの DevTools につながりません'));
    ws.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (m.id && waiting.has(m.id)) {
        const { ok, ng } = waiting.get(m.id);
        waiting.delete(m.id);
        if (m.error) ng(new Error(`${m.error.message}`)); else ok(m.result);
      } else if (m.method) {
        for (const h of handlers) h(m.method, m.params);
      }
    };
    ws.onopen = () => resolve({
      send(method, params = {}) {
        seq += 1;
        const id = seq;
        ws.send(JSON.stringify({ id, method, params }));
        return new Promise((ok, ng) => waiting.set(id, { ok, ng }));
      },
      on(fn) { handlers.push(fn); },
      close() { try { ws.close(); } catch {} },
    });
  });
}

async function screenshot({ url, width, height, wait, fullPage }) {
  if (typeof WebSocket !== 'function') throw new Error('この Node.js には WebSocket がありません（Node 22 以上が必要）');
  const exe = findBrowser();
  if (!exe) throw new Error('画面を撮るブラウザ（Edge / Chrome）が見つかりません。BUSDOJO_BROWSER で場所を指定してください');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'busdojo-shot-'));
  const child = spawn(exe, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync',
    '--hide-scrollbars', '--mute-audio', `--window-size=${width},${height}`, 'about:blank',
  ], { stdio: 'ignore', windowsHide: true });
  let cdp;
  try {
    // ブラウザが DevTools の番号を書くのを待つ
    let port;
    for (let i = 0; i < 150 && !port; i += 1) {
      try { port = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0]) || undefined; } catch {}
      if (!port) await sleep(100);
    }
    if (!port) throw new Error(`ブラウザが起動しません: ${exe}`);
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
    const page = targets.find((x) => x.type === 'page');
    if (!page) throw new Error('ブラウザのページが見つかりません');
    cdp = await cdpConnect(page.webSocketDebuggerUrl);

    const problems = [];
    let loaded = false;
    cdp.on((method, p) => {
      if (method === 'Page.loadEventFired') loaded = true;
      if (method === 'Runtime.exceptionThrown') problems.push(`例外: ${(p.exceptionDetails.exception && p.exceptionDetails.exception.description) || p.exceptionDetails.text}`);
      if (method === 'Runtime.consoleAPICalled' && p.type === 'error') problems.push(`console.error: ${p.args.map((a) => a.value !== undefined ? a.value : a.description).join(' ')}`);
      if (method === 'Log.entryAdded' && p.entry.level === 'error') problems.push(`${p.entry.source}: ${p.entry.text}${p.entry.url ? ` (${p.entry.url})` : ''}`);
    });
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    const nav = await cdp.send('Page.navigate', { url });
    if (nav.errorText) throw new Error(`${url} を開けません: ${nav.errorText}`);
    for (let i = 0; i < 150 && !loaded; i += 1) await sleep(100);
    await sleep(wait * 1000); // 部品が値を受け取って描き終わるのを待つ

    let shotHeight = height;
    if (fullPage) {
      // ダッシュボードは中の要素がスクロールするので、いちばん長い中身の高さに合わせて画面を伸ばす
      const r = await cdp.send('Runtime.evaluate', {
        returnByValue: true,
        expression: 'Math.max(document.documentElement.scrollHeight, ...Array.from(document.querySelectorAll("*"), (e) => e.scrollHeight + e.getBoundingClientRect().top))',
      });
      shotHeight = Math.min(8000, Math.max(height, Math.ceil(Number(r.result.value) || height)));
      if (shotHeight > height) {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: shotHeight, deviceScaleFactor: 1, mobile: false });
        await sleep(1000);
      }
    }
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    return { png: shot.data, width, height: shotHeight, problems: [...new Set(problems)].slice(0, 20) };
  } finally {
    if (cdp) cdp.close();
    try { child.kill(); } catch {}
    await sleep(500);
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
  }
}

/* ---------------- ツール ---------------- */

const TOOLS = [
  {
    name: 'nr_get_flows',
    description: 'Node-RED のフローを読む。tab（タブの id か名前）を指定するとそのタブのノードと、使っている設定ノードだけを返す。Function ノードは func（コード）と info（説明＝仕様）を含む。',
    inputSchema: { type: 'object', properties: { tab: { type: 'string' } } },
    async run({ tab }) {
      const { rev, flows } = await getFlows();
      const tabs = flows.filter((n) => n.type === 'tab').map((t) => ({ id: t.id, label: t.label, info: t.info || '' }));
      let nodes = flows.filter((n) => n.type !== 'tab');
      if (tab) {
        const t = tabs.find((x) => x.id === tab || x.label === tab);
        if (!t) throw new Error(`タブ ${tab} がありません。あるのは: ${tabs.map((x) => x.label).join(', ')}`);
        const inTab = nodes.filter((n) => n.z === t.id);
        const refs = new Set();
        const json = JSON.stringify(inTab);
        nodes.filter((n) => !n.z).forEach((c) => { if (json.includes(`"${c.id}"`)) refs.add(c.id); });
        // 設定ノードが参照している設定ノード（ui-group → ui-page → ui-base など）もたどる
        let grew = true;
        while (grew) {
          grew = false;
          const cj = JSON.stringify(nodes.filter((n) => refs.has(n.id)));
          nodes.filter((n) => !n.z && !refs.has(n.id)).forEach((c) => {
            if (cj.includes(`"${c.id}"`)) { refs.add(c.id); grew = true; }
          });
        }
        nodes = [...inTab, ...nodes.filter((n) => refs.has(n.id))];
        return { rev, tab: t, nodes };
      }
      return { rev, tabs, nodes };
    },
  },
  {
    name: 'nr_set_function',
    description: 'Function ノード 1 つを書き換えてデプロイする。func は本体のコード（msg を受けて return する）。outputs を変えると出力の数が変わる（線は今のまま。足りない出力の線は空になる）。info（説明）は仕様なので、ユーザーに頼まれたときだけ変える。',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string' },
        func: { type: 'string' },
        outputs: { type: 'integer', minimum: 0 },
        initialize: { type: 'string', description: '開始時に 1 回だけ動くコード' },
        finalize: { type: 'string', description: '停止時に動くコード' },
        name: { type: 'string' },
        info: { type: 'string' },
      },
    },
    async run(a) {
      return modifyFlows((flows) => {
        const n = flows.find((x) => x.id === a.id);
        if (!n) throw new Error(`ノード ${a.id} がありません`);
        if (n.type !== 'function') throw new Error(`ノード ${a.id} は function ではありません（${n.type}）`);
        for (const k of ['func', 'initialize', 'finalize', 'name', 'info']) if (typeof a[k] === 'string') n[k] = a[k];
        if (Number.isInteger(a.outputs)) {
          n.outputs = a.outputs;
          const w = Array.isArray(n.wires) ? n.wires : [];
          n.wires = Array.from({ length: a.outputs }, (_, i) => w[i] || []);
        }
        return { updated: n.id };
      });
    },
  },
  {
    name: 'nr_update_nodes',
    description: 'ノードをまとめて足す・置き換える・消して、デプロイする。nodes は Node-RED のノード JSON の配列（id が同じなら置き換え、無ければ追加。タブの中のノードは z にタブの id）。remove は消すノードの id。線（wires）の付け替えもこれで行う。新しい id は 16 桁の 16 進にする。',
    inputSchema: {
      type: 'object',
      properties: {
        nodes: { type: 'array', items: { type: 'object' } },
        remove: { type: 'array', items: { type: 'string' } },
      },
    },
    async run({ nodes = [], remove = [] }) {
      return modifyFlows((flows) => {
        const added = [];
        const replaced = [];
        for (const nn of nodes) {
          if (!nn || typeof nn.id !== 'string' || typeof nn.type !== 'string') throw new Error('各ノードに id と type が必要です');
          const i = flows.findIndex((x) => x.id === nn.id);
          if (i >= 0) { flows[i] = nn; replaced.push(nn.id); } else { flows.push(nn); added.push(nn.id); }
        }
        const rm = new Set(remove);
        const removed = flows.filter((x) => rm.has(x.id)).map((x) => x.id);
        for (let i = flows.length - 1; i >= 0; i -= 1) if (rm.has(flows[i].id)) flows.splice(i, 1);
        // 消したノードへの線を外す
        if (rm.size) flows.forEach((n) => { if (Array.isArray(n.wires)) n.wires = n.wires.map((w) => w.filter((t) => !rm.has(t))); });
        return { added, replaced, removed };
      });
    },
  },
  {
    name: 'nr_list_node_types',
    description: 'この Node-RED で使えるノードの種類（モジュールごと）。',
    inputSchema: { type: 'object', properties: {} },
    async run() {
      const list = await api('GET', '/nodes', undefined, { Accept: 'application/json' });
      return list.filter((s) => s.enabled !== false).map((s) => ({ module: s.module, types: s.types }));
    },
  },
  {
    name: 'nr_simulation',
    description: 'シミュレーション（Node-RED の CAN の通信）の状態を見る・始める・止める。BusDojo は起動したときは止まっていて、止まっている間は can in / nucleo in が何も出さず、can out / nucleo out は送らない（ノードの状態に「シミュレーション停止中」）。on を省くと今の状態だけ返す。CAN の動きを nr_debug で確かめる前に on: true にし、終わったら元の状態に戻す（ユーザーが止めていたなら止める）。',
    inputSchema: { type: 'object', properties: { on: { type: 'boolean' } } },
    async run({ on } = {}) {
      const url = `${BASE.replace(/\/editor$/, '')}/api/sim`;
      let res;
      try {
        res = typeof on === 'boolean'
          ? await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on }) })
          : await fetch(url, { cache: 'no-store' });
      } catch (e) {
        throw new Error(`${url} につながりません: ${e.message}`);
      }
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || j.message || `HTTP ${res.status}`);
      return { simulation: j.on ? 'ON（通信している）' : 'OFF（通信していない）', on: j.on, since: new Date(j.since).toISOString() };
    },
  },
  {
    name: 'nr_export',
    description: '選んだタブ（の動きとダッシュボード）を、単体で動く Windows の exe に書き出し始める。Node.js も Python も無い PC で動き、ダブルクリックでダッシュボードだけの画面が開く。書き出すのはデプロイ済みのフロー。tabs はタブの名前か id の配列（例 ["エンジン表示"]）。name は exe のファイル名（英数字と . _ -。例 "engine-view"）、title は画面に出す名前（日本語可）。panelEdit は自由配置パネルを exe の画面でも編集できるようにするか（既定 true）。数分かかる（初回は Python の用意でさらに数分）ので、すぐ返る。nr_export_status で終わるまで確かめる。',
    inputSchema: {
      type: 'object',
      required: ['tabs', 'name'],
      properties: {
        tabs: { type: 'array', items: { type: 'string' } },
        name: { type: 'string' },
        title: { type: 'string' },
        panelEdit: { type: 'boolean' },
      },
    },
    async run({ tabs, name, title, panelEdit = true }) {
      const origin = BASE.replace(/\/editor$/, '');
      const list = await fetch(`${origin}/api/export/tabs`).then((r) => r.json());
      const all = list.tabs || [];
      const ids = [];
      for (const t of tabs || []) {
        const hit = all.find((x) => x.id === t) || all.find((x) => x.label === t);
        if (!hit) throw new Error(`タブ「${t}」がありません。書き出せるタブ: ${all.map((x) => x.label).join('、')}`);
        ids.push(hit.id);
      }
      if (!ids.length) throw new Error('tabs にタブを 1 つ以上入れる');
      const r = await fetch(`${origin}/api/export`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tabs: ids, name, title: title || name, panelEdit }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.message || j.error || `HTTP ${r.status}`);
      return { started: true, name: j.name, next: 'nr_export_status で、state が done になるまで 20〜30 秒おきに確かめる' };
    },
  },
  {
    name: 'nr_export_status',
    description: 'exe の書き出しの進み具合（state: idle / running / done / failed と、最後のログ）。done なら、できた exe を BusDojo のフォルダの dist/ にコピーして、その場所を返す（ユーザーにはその場所を伝える）。wait 秒（既定 20、最大 90）まで、終わるのを待ってから返す。',
    inputSchema: { type: 'object', properties: { wait: { type: 'number', minimum: 0, maximum: 90 } } },
    async run({ wait = 20 } = {}) {
      const origin = BASE.replace(/\/editor$/, '');
      const until = Date.now() + wait * 1000;
      let s;
      for (;;) {
        s = await fetch(`${origin}/api/export/status`, { cache: 'no-store' }).then((r) => r.json());
        if (s.state !== 'running' || Date.now() >= until) break;
        await new Promise((res) => setTimeout(res, 3000));
      }
      const out = { state: s.state, error: s.error || null, log: (s.log || []).slice(-8) };
      if (s.state === 'done' && s.result && s.result.exePath && fs.existsSync(s.result.exePath)) {
        const distDir = path.join(__dirname, '..', 'dist');
        fs.mkdirSync(distDir, { recursive: true });
        const dest = path.join(distDir, s.result.fileName);
        fs.copyFileSync(s.result.exePath, dest);
        out.exe = dest;
        out.bytes = s.result.bytes;
        out.howToUse = 'exe をダブルクリックすると、Edge のアプリ表示でダッシュボードが開く。ほかの PC へはこの exe 1 つをコピーすればよい（Node.js・Python は不要。Windows と Edge が要る）。初回は展開に 30 秒ほどかかる。保存したデータは ドキュメント\\BusDojo\\<名前>';
      }
      return out;
    },
  },
  {
    name: 'nr_inject',
    description: 'inject ノードを押す（テスト用の入力を流す）。',
    inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
    async run({ id }) {
      await api('POST', `/inject/${encodeURIComponent(id)}`);
      return { injected: id };
    },
  },
  {
    name: 'nr_debug',
    description: 'debug ノード（とノードの警告・エラー）の出力を seconds 秒だけ集めて返す。nodeId で絞れる。動作確認に使う。',
    inputSchema: {
      type: 'object',
      properties: {
        seconds: { type: 'number', minimum: 0.5, maximum: 30 },
        max: { type: 'integer', minimum: 1, maximum: 200 },
        nodeId: { type: 'string' },
      },
    },
    async run({ seconds = 3, max = 30, nodeId }) {
      if (typeof WebSocket !== 'function') throw new Error('この Node.js には WebSocket がありません（Node 22 以上が必要）');
      const url = `${BASE.replace(/^http/, 'ws')}/comms`;
      const out = [];
      await new Promise((resolve, reject) => {
        const ws = new WebSocket(url);
        const timer = setTimeout(() => { try { ws.close(); } catch {} resolve(); }, seconds * 1000);
        ws.onopen = () => ws.send(JSON.stringify({ subscribe: 'debug' }));
        ws.onerror = () => { clearTimeout(timer); reject(new Error(`${url} につながりません`)); };
        ws.onmessage = (ev) => {
          let arr;
          try { arr = JSON.parse(ev.data); } catch { return; }
          for (const m of Array.isArray(arr) ? arr : [arr]) {
            if (m.topic !== 'debug' || !m.data) continue;
            const d = m.data;
            if (nodeId && d.id !== nodeId) continue;
            if (out.length >= max) continue;
            let msg = d.msg;
            if (typeof msg === 'string' && msg.length > 2000) msg = `${msg.slice(0, 2000)}…`;
            out.push({ node: d.id, name: d.name, level: d.level, topic: d.topic, format: d.format, msg });
          }
          if (out.length >= max) { clearTimeout(timer); try { ws.close(); } catch {} resolve(); }
        };
      });
      return { count: out.length, messages: out };
    },
  },
  {
    name: 'nr_screenshot',
    description: 'ダッシュボードの画面を撮って画像で返す（配置や見た目を変えたあとの確認に使う）。page はダッシュボードのページの path（例 "/ecu-panel"。省略でダッシュボードの最初のページ）。width は画面の幅（px、既定 1280。狭くすると列の数が変わる：576 未満 3 列、576〜 6 列、768〜 9 列、1024〜 12 列）。fullPage が true（既定）なら下までまとめて撮る。wait は開いてから撮るまでの秒数（既定 4。値が届くのを待つ）。画面のエラーも返す。',
    inputSchema: {
      type: 'object',
      properties: {
        page: { type: 'string' },
        width: { type: 'integer', minimum: 320, maximum: 2560 },
        height: { type: 'integer', minimum: 300, maximum: 2000 },
        fullPage: { type: 'boolean' },
        wait: { type: 'number', minimum: 0, maximum: 30 },
      },
    },
    async run({ page = '', width = 1280, height = 800, fullPage = true, wait = 4 }) {
      const origin = BASE.replace(/\/editor$/, '');
      const p = String(page || '').replace(/^\/?dashboard/, '');
      const url = `${origin}/dashboard${p && !p.startsWith('/') ? '/' : ''}${p}`;
      const r = await screenshot({ url, width, height, wait, fullPage });
      const note = `${url}（${r.width}×${r.height}px）` + (r.problems.length ? `\n画面のエラー:\n- ${r.problems.join('\n- ')}` : '\n画面のエラーなし');
      return { mcpContent: [{ type: 'image', data: r.png, mimeType: 'image/png' }, { type: 'text', text: note }] };
    },
  },
  {
    name: 'nr_layout_guide',
    description: 'BusDojo で Node-RED のフローを作るときの決まり（AI-GUIDE.md）を返す。最初に読む。',
    inputSchema: { type: 'object', properties: {} },
    async run() { return fs.readFileSync(GUIDE, 'utf8'); },
  },
];

/* ---------------- MCP（JSON-RPC 2.0、1 行 1 メッセージ） ---------------- */

function write(obj) { process.stdout.write(`${JSON.stringify(obj)}\n`); }

async function handle(req) {
  const { id, method, params } = req;
  if (method === 'initialize') {
    return {
      protocolVersion: (params && params.protocolVersion) || '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
      instructions: 'BusDojo の Node-RED を操作する。最初に nr_layout_guide を読み、Function ノードは info（説明）を仕様として func を書く。ダッシュボードの配置や見た目を変えたら nr_screenshot で画面を撮って確かめる。',
    };
  }
  if (method === 'ping') return {};
  if (method === 'tools/list') {
    return { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) };
  }
  if (method === 'tools/call') {
    const tool = TOOLS.find((t) => t.name === params.name);
    if (!tool) throw Object.assign(new Error(`知らないツール: ${params.name}`), { code: -32602 });
    try {
      const r = await tool.run(params.arguments || {});
      if (r && Array.isArray(r.mcpContent)) return { content: r.mcpContent };
      const text = typeof r === 'string' ? r : JSON.stringify(r, null, 2);
      return { content: [{ type: 'text', text }] };
    } catch (e) {
      return { content: [{ type: 'text', text: e.message }], isError: true };
    }
  }
  if (id === undefined) return undefined; // 通知
  throw Object.assign(new Error(`知らないメソッド: ${method}`), { code: -32601 });
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let req;
    try { req = JSON.parse(line); } catch { write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); continue; }
    handle(req).then((result) => {
      if (req.id !== undefined && result !== undefined) write({ jsonrpc: '2.0', id: req.id, result });
    }, (e) => {
      if (req.id !== undefined) write({ jsonrpc: '2.0', id: req.id, error: { code: e.code || -32603, message: e.message } });
    });
  }
});
process.stdin.on('end', () => process.exit(0));
