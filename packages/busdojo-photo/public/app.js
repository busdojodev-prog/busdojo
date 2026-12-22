'use strict';
/**
 * BusDojo の画面（写真 / プログラム / ダッシュボード）
 *
 *   写真        … USB で見えた NUCLEO・USB-CAN と、モジュールの結線（photoview.js / wiring.js）
 *   プログラム  … Node-RED のエディタ（/editor/）
 *   ダッシュボード … FlowFuse Dashboard（/dashboard）
 *
 * サーバー側は packages/busdojo-photo/plugin.js（/api/devices・/api/firmware など）
 */

let snapshot = null;
let lastScanAgeMs = null;

function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/* ---------------- 表示の切り替え ---------------- */

const FRAMES = { program: '/editor/', dashboard: '/dashboard' };

function showView(v) {
  if (!['photo', 'program', 'dashboard'].includes(v)) v = 'photo';
  document.querySelectorAll('#viewSeg button').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
  document.getElementById('stage').dataset.view = v;
  const pop = document.getElementById('btnPopDash');
  if (pop) pop.hidden = v !== 'dashboard'; // ダッシュボードを見ているときだけ「このページを別タブで」
  const f = document.getElementById(`frame-${v}`);
  if (f && !f.getAttribute('src')) f.setAttribute('src', FRAMES[v]); // 初めて開いたときに読む
  if (v === 'photo') ensurePhotoView();
  if (location.hash !== `#${v}`) history.replaceState(null, '', `#${v}`);
}
document.querySelectorAll('#viewSeg button').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));

document.querySelectorAll('#side .tabs button').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('#side .tabs button').forEach((x) => x.classList.toggle('active', x === b));
    document.querySelectorAll('#side .pane').forEach((x) => x.classList.toggle('active', x.id === b.dataset.pane));
  });
});

/* ---------------- 写真 ---------------- */

function ensurePhotoView() {
  const host = document.getElementById('photoview');
  if (!host || typeof renderPhotoView !== 'function' || host.dataset.ready) return;
  host.dataset.ready = '1';
  const load = typeof loadPhotoProfile === 'function' ? loadPhotoProfile() : Promise.resolve(null);
  load.then((p) => renderPhotoView(host, p && p.boxes));
}

function bind(id, fn) {
  const el = document.getElementById(id);
  if (el) el.addEventListener('click', fn);
}
bind('btnResetLayout', () => window.resetLayout && window.resetLayout());
bind('btnZoomIn', () => window.photoZoomIn && window.photoZoomIn());
bind('btnZoomOut', () => window.photoZoomOut && window.photoZoomOut());
bind('photoZoomLabel', () => window.photoZoomReset && window.photoZoomReset());
bind('btnSavePhoto', async () => {
  const status = document.getElementById('photoSaveStatus');
  try {
    const r = await fetch('/api/boards/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'nucleo-g474re', src: '/boards/nucleo-g474re-photo.jpg', w: 1000, h: 1266, boxes: window.__photoBoxes || [] }),
    });
    const j = await r.json();
    if (!j.ok) { status.textContent = `失敗: ${j.error}`; return; }
    // CAN モジュール・USB-CAN のピン位置（この画面で調整したもの）もファイルに書く。書けたらブラウザの中の分は消す
    const saved = [`NUCLEO ${j.boxes}件`];
    for (const [id, boxes] of Object.entries(typeof modBoxStore === 'object' && modBoxStore ? modBoxStore : {})) {
      if (!Array.isArray(boxes) || !boxes.length) continue;
      const mr = await fetch('/api/modules/save', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, boxes }),
      });
      const mj = await mr.json();
      if (!mj.ok) { status.textContent = `失敗（${id}）: ${mj.error}`; return; }
      const m = (typeof modulesCache !== 'undefined') ? modulesCache.find((x) => x.id === id) : null;
      if (m) m.boxes = boxes.map((b) => ({ ...b }));
      delete modBoxStore[id];
      saved.push(`${m ? m.name : id} ${mj.boxes}件`);
    }
    try { localStorage.setItem('busdojo.modboxes', JSON.stringify(modBoxStore)); } catch {}
    status.textContent = `保存しました（${saved.join('、')}）`;
  } catch (e) {
    status.textContent = `失敗: ${e.message}`;
  }
});

function ensureTopView() {
  const host = document.getElementById('topview');
  const b = (snapshot?.boards || [])[0];
  if (!host) return;
  if (!b) {
    if (activeTopSpec) { activeTopSpec = null; host.innerHTML = ''; }
    return;
  }
  const key = Object.keys(boardCache).find((k) => k.endsWith('-top'));
  if (key && !activeTopSpec) renderTopView(boardCache[key], host);
}

function updateBoardView() {
  const b = (snapshot?.boards || [])[0];
  const meta = document.getElementById('board-meta');
  const warn = document.getElementById('board-warnings');
  const photoHost = document.getElementById('photoview');
  const photoEmpty = document.getElementById('photoEmpty');
  const present = !!b;
  // USB-CAN も USB で見えたら写真に出す（NUCLEO と USB-CAN は別々に出し入れする）
  const adapter = (snapshot?.can || []).some((c) => String(c.vid || '').toUpperCase() === '1D50');
  if (typeof window.applyAdapterPresent === 'function') window.applyAdapterPresent(adapter);
  if (present !== window.__lastBoardPresent) {
    window.__lastBoardPresent = present;
    if (typeof window.resetWiring === 'function') window.resetWiring();
  }
  const anything = present || adapter;
  photoHost.style.display = anything ? '' : 'none';
  photoEmpty.style.display = anything ? 'none' : 'block';

  if (!b) {
    if (activeBoardSpec !== null) activeBoardSpec = null;
    meta.textContent = 'ボード未接続（USB を刺すとここに出ます）';
    return;
  }
  const spec = typeof pickBoardSpec === 'function' ? pickBoardSpec(b) : null;
  if (!spec) { meta.textContent = `${b.name}（ボード定義データ未登録）`; return; }
  if (spec !== activeBoardSpec) {
    renderBoard(spec, document.getElementById('boardview'));
    warn.innerHTML = (spec.warnings || []).map((w) => `<li>${esc(w)}</li>`).join('');
  }
  meta.textContent = `${b.name} / ${b.drive || '—'} / ${b.com || '—'} / FW ${b.firmware?.version || '—'}`;
  ensureTopView();
}

/* ---------------- 状態の取得 ---------------- */

async function pollDevices() {
  try {
    const d = await (await fetch('/api/devices', { cache: 'no-store' })).json();
    snapshot = d.snapshot;
    lastScanAgeMs = d.lastScanAgeMs;
    // USB検出：最後に調べてからの時間で 緑（6 秒未満）・黄（15 秒未満）・赤（それ以上、または検出できない）
    const age = lastScanAgeMs;
    const state = d.scannerError || age == null ? 'bad' : age < 6000 ? 'ok' : age < 15000 ? 'slow' : 'bad';
    setUsbState(state, d.scannerError
      ? `USB の検出が動いていません（${d.scannerError}）`
      : state === 'ok' ? `USB の検出は動いています（${(age / 1000).toFixed(1)} 秒前に調べた）`
        : state === 'slow' ? `USB の検出が遅れています（${(age / 1000).toFixed(1)} 秒前に調べたきり）`
          : `USB の検出が止まっています（${age == null ? 'まだ一度も' : `${Math.round(age / 1000)} 秒前に調べたきり`}）`);
    document.getElementById('scanAge').textContent = d.scannerError ? '止まっている' : (age == null ? '—' : `${(age / 1000).toFixed(1)}s`);
    const n = (k) => (snapshot?.[k] || []).length;
    document.getElementById('counts').textContent = `BOARD ${n('boards')} / CAN ${n('can')} / COM ${n('ports')}`;
    document.getElementById('json').textContent = JSON.stringify(d, null, 2);
    updateBoardView();
  } catch {
    setUsbState('bad', 'BusDojo（Node-RED）に つながりません。start.cmd が動いているか確かめてください');
    document.getElementById('scanAge').textContent = '応答なし';
  }
}

function setUsbState(state, tip) {
  const pill = document.getElementById('live');
  pill.classList.remove('ok', 'slow', 'bad', 'live', 'dead');
  pill.classList.add(state);
  pill.title = `${tip}\n緑：動いている　黄：遅れている（6 秒以上）　赤：止まっている（15 秒以上）`;
}

/** NUCLEO タブの表示（wiring.js の pollFirmware とは別。名前を同じにすると上書きしてしまう） */
async function pollNucleoPane() {
  try {
    const f = await (await fetch('/api/firmware', { cache: 'no-store' })).json();
    const age = f.heartbeatAgeMs == null ? '—' : `${(f.heartbeatAgeMs / 1000).toFixed(1)}s 前`;
    document.getElementById('fwInfo').textContent = [
      `COM        ${f.port || '—'}${f.opened ? '（開いている）' : ''}`,
      `ファーム    ${f.fwVersion || '—'}`,
      `CAN        ${f.can ? `対応 ${f.bitrate ? `${f.bitrate / 1000}k` : ''}` : '—'}`,
      `環境        ${f.env || '—'}${f.participating ? ' / 参加（ACK）' : ''}`,
      `受信数      ${f.rxCount}`,
      `ハートビート ${age}`,
      f.error ? `エラー      ${f.error}` : '',
    ].filter(Boolean).join('\n');
    document.getElementById('fwLines').textContent = (f.recent || []).map((r) => r.line).join('\n');
  } catch {}
}

if (typeof loadBoardSpecs === 'function') {
  loadBoardSpecs().then(() => { updateBoardView(); ensureTopView(); ensurePhotoView(); });
}
/* ---------------- USB-CAN の確認フレーム ----------------
 * 写真タブが見えている間は、2 秒ごとにサーバーへ「握る」と伝える（来なくなれば 6 秒で手放す）。
 * その間は写真タブが USB-CAN で確認フレームを送り、Node-RED の USB-CAN ノードは止まる。 */

function photoVisible() {
  return document.visibilityState === 'visible' && document.getElementById('stage').dataset.view === 'photo';
}

let lastHold = null;
async function sendHold(force) {
  // 写真タブで CAN モジュールと USB-CAN を結線しているときだけ、USB-CAN を握って確認フレームを送る
  const hold = photoVisible() && typeof busLinked !== 'undefined' && busLinked === true;
  if (!force && !hold && lastHold === false) return;
  lastHold = hold;
  try {
    const r = await fetch('/api/usbcan/photo', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hold }),
    });
    showHold((await r.json()).probe);
  } catch {}
}

const PROBE_TEXT = {
  waiting: '確認中…', ok: 'NUCLEO に届いています', lost: 'NUCLEO に届いていません（配線・電源・終端）',
  'send-failed': '送れません', 'no-nucleo': 'NUCLEO が見えません', off: '止めています（NUCLEO が机上モードではない）',
};

function showHold(p) {
  const el = document.getElementById('usbcanHold');
  if (!el || !p) return;
  el.hidden = !p.holding;
  if (p.holding) {
    const why = PROBE_TEXT[p.status] || p.status;
    el.textContent = `USB-CAN：写真タブが使用中（確認フレーム 0x5BD を 1 秒ごとに送信）— ${why}${p.lastError ? `：${p.lastError}` : ''}。`
      + 'この間、Node-RED の USB-CAN ノードは止まっています（デモバスは動きます）';
  }
}

setInterval(() => sendHold(false), 2000);
document.addEventListener('visibilitychange', () => sendHold(true));
document.querySelectorAll('#viewSeg button').forEach((b) => b.addEventListener('click', () => sendHold(true)));
window.addEventListener('pagehide', () => {
  navigator.sendBeacon('/api/usbcan/photo', new Blob([JSON.stringify({ hold: false })], { type: 'application/json' }));
});

/* ---------------- exe に書き出す（packages/busdojo-export） ---------------- */

const xp = (id) => document.getElementById(id);
let xpTimer = null;

async function openExport() {
  xp('exportDlg').hidden = false;
  xp('xpTabs').textContent = '読み込み中…';
  try {
    const j = await (await fetch('/api/export/tabs', { cache: 'no-store' })).json();
    if (j.error) throw new Error(j.error);
    xp('xpTabs').innerHTML = j.tabs.map((t) => {
      const uses = [t.dashboard ? 'ダッシュボード' : '', t.usbcan ? 'USB-CAN' : '', t.nucleo ? 'NUCLEO' : ''].filter(Boolean).join('・');
      return `<label><input type="checkbox" value="${esc(t.id)}" data-label="${esc(t.label)}"> ${esc(t.label)} <small>${t.nodes} ノード${uses ? `／${uses}` : ''}</small></label>`;
    }).join('') || '（タブがありません）';
    xp('xpTabs').querySelectorAll('input').forEach((c) => c.addEventListener('change', suggestNames));
  } catch (e) {
    xp('xpTabs').textContent = `読めません: ${e.message}`;
  }
  pollExport();
}

function suggestNames() {
  const picked = [...xp('xpTabs').querySelectorAll('input:checked')].map((c) => c.dataset.label);
  if (!xp('xpTitleIn').dataset.touched) xp('xpTitleIn').value = picked.join('・');
  if (!xp('xpName').dataset.touched) {
    const ascii = picked.join('-').replace(/[^A-Za-z0-9._-]/g, '');
    xp('xpName').value = ascii || 'busdojo-app';
  }
}
['xpTitleIn', 'xpName'].forEach((id) => xp(id).addEventListener('input', () => { xp(id).dataset.touched = '1'; }));

async function startExport() {
  const tabs = [...xp('xpTabs').querySelectorAll('input:checked')].map((c) => c.value);
  const name = xp('xpName').value.trim();
  if (!tabs.length) { xp('xpStatus').textContent = 'タブを 1 つ以上選んでください'; return; }
  if (!/^[A-Za-z0-9._-]+$/.test(name)) { xp('xpStatus').textContent = 'ファイル名は英数字と . _ - だけ'; return; }
  const r = await fetch('/api/export', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tabs, name, title: xp('xpTitleIn').value.trim() || name, panelEdit: xp('xpPanelEdit').checked }),
  });
  const j = await r.json();
  if (!r.ok) { xp('xpStatus').textContent = j.message || j.error; return; }
  pollExport();
}

async function pollExport() {
  clearTimeout(xpTimer);
  let s;
  try { s = await (await fetch('/api/export/status', { cache: 'no-store' })).json(); } catch { return; }
  const log = xp('xpLog');
  log.hidden = !s.log.length;
  log.textContent = s.log.join('\n');
  log.scrollTop = log.scrollHeight;
  xp('xpGo').disabled = s.state === 'running';
  xp('xpSave').hidden = s.state !== 'done';
  xp('xpStatus').textContent = {
    running: '書き出し中…（初回は Python の用意もあるので数分かかります）',
    done: s.result ? `できました：${s.result.fileName}（${(s.result.bytes / 1e6).toFixed(0)} MB）` : '',
    failed: `失敗しました：${s.error || ''}`,
    idle: '',
  }[s.state] || '';
  if (s.state === 'running' && !xp('exportDlg').hidden) xpTimer = setTimeout(pollExport, 1000);
}

async function saveExport() {
  const s = await (await fetch('/api/export/status', { cache: 'no-store' })).json();
  const fileName = (s.result && s.result.fileName) || 'app.exe';
  // 保存先を選べるブラウザでは選ばせる。選べなければ普通のダウンロード
  if (window.showSaveFilePicker) {
    try {
      const h = await window.showSaveFilePicker({ suggestedName: fileName, types: [{ description: 'アプリ', accept: { 'application/octet-stream': ['.exe'] } }] });
      xp('xpStatus').textContent = '保存しています…';
      const res = await fetch('/api/export/file');
      const w = await h.createWritable();
      await res.body.pipeTo(w);
      xp('xpStatus').textContent = `保存しました：${h.name}（初めて開くと Windows の SmartScreen が出たら「詳細情報」→「実行」）`;
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
  }
  const a = document.createElement('a');
  a.href = '/api/export/file';
  a.download = fileName;
  a.click();
}

xp('btnExport').addEventListener('click', openExport);
xp('xpClose').addEventListener('click', () => { xp('exportDlg').hidden = true; clearTimeout(xpTimer); });
xp('xpGo').addEventListener('click', startExport);
xp('xpSave').addEventListener('click', saveExport);

// 写真の上のモジュール選択メニュー（wiring.js）。モジュールの定義を読んでから取り付ける
if (typeof loadModuleData === 'function') {
  loadModuleData().then(() => bindModuleMenu());
}
showView((location.hash || '#photo').slice(1));
pollDevices();
sendHold(true);
pollNucleoPane();
setInterval(pollDevices, 1500);
setInterval(pollNucleoPane, 2000);

/* ---------- シミュレーション（Node-RED の CAN の通信を始める・止める） ---------- */

let simOn = null;
function showSim(on) {
  simOn = !!on;
  const b = document.getElementById('btnSim');
  if (!b) return;
  b.classList.toggle('on', simOn);
  b.textContent = simOn ? '● シミュレーション中' : '▶ シミュレーション';
  b.title = simOn
    ? 'シミュレーション中：Node-RED のフローが CAN（USB-CAN・NUCLEO・デモバス）で通信しています。押すと止めます'
    : '押すとシミュレーションを始めます。シミュレーション中だけ、Node-RED のフローが CAN（USB-CAN・NUCLEO・デモバス）で通信します';
  document.body.classList.toggle('sim-on', simOn);
}
async function pollSim() {
  try { showSim((await (await fetch('/api/sim', { cache: 'no-store' })).json()).on); } catch {}
}
document.getElementById('btnSim').addEventListener('click', async () => {
  const b = document.getElementById('btnSim');
  b.disabled = true;
  try {
    const r = await fetch('/api/sim', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on: !simOn }),
    });
    showSim((await r.json()).on);
  } catch {}
  b.disabled = false;
});
pollSim();
setInterval(pollSim, 2000);

/* ダッシュボードで今見ているページを別のタブで開く（同じオリジンなので iframe の今の URL が読める） */
document.getElementById('btnPopDash').addEventListener('click', () => {
  const f = document.getElementById('frame-dashboard');
  let url = '/dashboard';
  try { const l = f.contentWindow.location; if (l && l.pathname.startsWith('/dashboard')) url = l.pathname + l.search + l.hash; } catch {}
  window.open(url, '_blank', 'noopener');
});

/* ---------- NUCLEO のファームの確認と書き込み ----------
 * NUCLEO をつないだとき、BusDojo のファームが入っていない（missing）・古い（old）なら、書き込むか聞く。
 * 「書き込む」を押したら（＝承認）、配布用のファームを NUCLEO の USB ドライブにコピーして書き込む。
 * 「あとで」を押したら、その NUCLEO を抜くまで聞かない。 */
const fwPrompt = { declinedFor: null, open: false, running: false };

function fwBoardKey() {
  const b = (snapshot?.boards || [])[0];
  return b ? `${b.serial || ''}|${b.drive || ''}|${b.com || ''}` : null;
}

function showFwDialog(f) {
  const dlg = document.getElementById('fwDlg');
  const b = (snapshot?.boards || [])[0];
  const want = f.bundled ? f.bundled.version : '?';
  document.getElementById('fwDlgDrive').textContent = (b && b.drive) || '（不明）';
  document.getElementById('fwDlgTitle').textContent = f.fwCheck === 'old' ? 'NUCLEO のファームを新しくしますか？' : 'NUCLEO にファームを書き込みますか？';
  document.getElementById('fwDlgMsg').textContent = f.fwCheck === 'old'
    ? `つないだ NUCLEO の BusDojo ファームは古い版（${String(f.fwVersion || '').replace(/^.*?(\d+\.\d+\.\d+).*$/, '$1')}）です。新しい版（${want}）を書き込みますか？`
    : `つないだ NUCLEO（${(b && b.name) || 'NUCLEO'}）に、BusDojo のファームが入っていないようです（BusDojo のファームから返事がありません）。BusDojo で使うには、BusDojo のファーム（版 ${want}）を書き込む必要があります。`;
  document.getElementById('fwDlgStatus').textContent = '';
  document.getElementById('fwDlgLog').hidden = true;
  document.getElementById('fwDlgGo').hidden = false;
  document.getElementById('fwDlgGo').disabled = false;
  document.getElementById('fwDlgLater').textContent = 'あとで';
  dlg.hidden = false;
  fwPrompt.open = true;
}

function closeFwDialog() {
  document.getElementById('fwDlg').hidden = true;
  fwPrompt.open = false;
}

async function runFwFlash() {
  const st = document.getElementById('fwDlgStatus');
  const logEl = document.getElementById('fwDlgLog');
  document.getElementById('fwDlgGo').disabled = true;
  fwPrompt.running = true;
  st.textContent = '書き込みを始めます…';
  try {
    const r = await fetch('/api/firmware/flash', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.message || j.error || r.status);
    logEl.hidden = false;
    for (let i = 0; i < 90; i += 1) {
      await new Promise((res) => setTimeout(res, 1000));
      let s;
      try { s = await (await fetch('/api/firmware/flash', { cache: 'no-store' })).json(); } catch { continue; }
      logEl.textContent = s.log || '';
      logEl.scrollTop = logEl.scrollHeight;
      if (s.state === 'running') { st.textContent = `書き込み中…（${i + 1} 秒）`; continue; }
      if (s.state === 'done') {
        st.textContent = '書き込みました。NUCLEO は BusDojo のファームで動いています。';
        document.getElementById('fwDlgGo').hidden = true;
        document.getElementById('fwDlgLater').textContent = '閉じる';
        return;
      }
      throw new Error(s.error || '失敗しました');
    }
    throw new Error('時間がかかりすぎています。NUCLEO の USB を挿し直して、もう一度試してください');
  } catch (e) {
    st.textContent = `書き込めませんでした：${e.message}`;
    document.getElementById('fwDlgGo').disabled = false;
    document.getElementById('fwDlgGo').textContent = 'もう一度';
  } finally {
    fwPrompt.running = false;
  }
}

async function checkFirmwarePrompt() {
  let f;
  try { f = await (await fetch('/api/firmware', { cache: 'no-store' })).json(); } catch { return; }
  const key = fwBoardKey();
  if (f.fwCheck === 'no-board') fwPrompt.declinedFor = null; // 抜いたら、次に挿したときはまた聞く
  if (fwPrompt.open || fwPrompt.running) return;
  if (!f.bundled) return; // 書き込むファームが無い（書き出した exe など）
  if ((f.fwCheck === 'missing' || f.fwCheck === 'old') && key && fwPrompt.declinedFor !== key) showFwDialog(f);
}

document.getElementById('fwDlgGo').addEventListener('click', runFwFlash);
// 右側の欄（NUCLEO タブ）の「ファームを書き込む」：入っていても書き込み直せる
document.getElementById('btnFwReflash').addEventListener('click', async () => {
  let f;
  try { f = await (await fetch('/api/firmware', { cache: 'no-store' })).json(); } catch { return; }
  if (!f.bundled) { alert('書き込むファームがありません（firmware/release/latest.json）'); return; }
  showFwDialog({ ...f, fwCheck: f.fwCheck === 'old' ? 'old' : 'reflash' });
  if (f.fwCheck !== 'old') {
    document.getElementById('fwDlgTitle').textContent = 'NUCLEO にファームを書き込み直しますか？';
    document.getElementById('fwDlgMsg').textContent = `今の NUCLEO のファーム：${f.fwVersion || '（返事なし）'}。配布用の BusDojo ファーム（版 ${f.bundled.version}）を書き込み直します。`;
  }
});
document.getElementById('fwDlgLater').addEventListener('click', () => {
  if (fwPrompt.running) return;
  if (document.getElementById('fwDlgLater').textContent === 'あとで') fwPrompt.declinedFor = fwBoardKey();
  closeFwDialog();
});
setInterval(checkFirmwarePrompt, 3000);
checkFirmwarePrompt();

/* BusDojo の版（左上。/api/version は BusDojo の package.json の version） */
fetch('/api/version', { cache: 'no-store' }).then((r) => r.json()).then((v) => {
  const el = document.getElementById('appVersion');
  if (el && v && v.version) el.textContent = `v${v.version}`;
  if (v && v.dir) document.getElementById('askDir').textContent = v.dir;
}).catch(() => {});

/* ---------- AI への頼み方 ----------
 * 例文を変えるときは、README と docs/GETTING-STARTED（どれも日本語・英語）の例文も合わせる */
const ASK_EXAMPLES = [
  ['まず試す（機器は要りません）', 'サンプルの ① の Function「エンジンの値に変換」を、説明どおりに埋めて。動いたらダッシュボードで見せて'],
  ['自分のアプリを作る（○○ を書き換える）', 'CAN の ID ○○ の、○ バイト目から ○○ を取り出して、メーターとグラフに出すアプリを、新しいタブで作って。できたらシミュレーションで確かめて、画面を見せて'],
  ['USB-CAN・NUCLEO を使えるようにする', 'USB-CAN と NUCLEO を使えるようにして。足りないものを調べて、インストールするものは先に一覧で見せて。私が OK したら入れて、通信できるかも確かめて'],
  ['うまく動かないとき', 'うまく動かない。原因を調べて、直す前に教えて'],
  ['つながっているか確かめる', 'BusDojo につながっている？ 使えるツールを教えて'],
];

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  // クリップボードが使えないブラウザ用
  const t = document.createElement('textarea');
  t.value = text;
  document.getElementById('askDlg').appendChild(t);
  t.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch {}
  t.remove();
  return ok;
}

(function initAskAi() {
  const dlg = document.getElementById('askDlg');
  const status = document.getElementById('askStatus');
  const list = document.getElementById('askList');
  const copy = async (text) => { status.textContent = (await copyText(text)) ? 'コピーしました。AI に貼ってください' : 'コピーできませんでした。文字を選んでコピーしてください'; };
  for (const [title, text] of ASK_EXAMPLES) {
    const item = document.createElement('div');
    item.className = 'ask-item';
    const h = document.createElement('h3');
    h.textContent = title;
    const row = document.createElement('div');
    const p = document.createElement('p');
    p.textContent = text;
    const b = document.createElement('button');
    b.textContent = 'コピー';
    b.setAttribute('aria-label', `「${title}」の例文をコピー`);
    b.addEventListener('click', () => copy(text));
    row.append(p, b);
    item.append(h, row);
    list.append(item);
  }
  dlg.querySelector('[data-copy="askDir"]').addEventListener('click', () => copy(document.getElementById('askDir').textContent));
  const close = () => { dlg.hidden = true; };
  document.getElementById('btnAskAi').addEventListener('click', () => { status.textContent = ''; dlg.hidden = false; });
  document.getElementById('askClose').addEventListener('click', close);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !dlg.hidden) close(); });
}());
