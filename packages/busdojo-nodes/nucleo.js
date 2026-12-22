/**
 * BusDojo の NUCLEO ノード
 *
 *   busdojo-nucleo-in  … NUCLEO が CAN で受けたフレームを 1 つずつ msg にして出す（can in と同じ形）
 *   busdojo-nucleo-out … msg.payload のフレームを NUCLEO から送る（can out と同じ形。ファーム 0.4.0 以降）
 *
 * NUCLEO のシリアルは写真タブのプラグイン（packages/busdojo-photo/plugin.js）が開いている。
 * ここではその口（global の busdojo.nucleo）を使うだけ。
 *
 * NUCLEO の制約：標準 ID（11 ビット）だけ。受信は約 0.5 ms ごとに読み出し、シリアル（115200 bps）で
 * 1 秒に 300 フレームくらいまで。送れるのは NUCLEO が bench / vehicle-tx で参加（can join）しているとき。
 */
'use strict';

const { toFrame, hexId, parseIdList, errorThrottle } = require('./can');
const { sim, SIM_OFF_TEXT } = require('./sim');

const NUCLEO_KEY = Symbol.for('busdojo.nucleo');
const TX_ISSUE_SHOW_MS = 3000; // 最後のエラーからこの間、ノードの状態を赤にする
const TX_ISSUE_REPEAT_MS = 10000;

function hub() { return global[NUCLEO_KEY] || null; }

function nucleoStatus(extra) {
  if (!sim().active) return { fill: 'grey', shape: 'ring', text: SIM_OFF_TEXT };
  const h = hub();
  if (!h) return { fill: 'red', shape: 'ring', text: '写真タブのプラグインがありません' };
  const s = h.status();
  if (!s.opened && s.port && s.error) return { fill: 'red', shape: 'ring', text: `${s.port} を開けません（ほかのソフトが使用中？）` };
  if (!s.opened) return { fill: 'red', shape: 'ring', text: `NUCLEO 未接続${s.port ? `（${s.port}）` : ''}` };
  const ver = s.fwVersion ? String(s.fwVersion).replace(/^.*?(\d+\.\d+\.\d+).*$/, '$1') : '?';
  const joined = s.participating ? '参加' : '監視';
  return { fill: 'green', shape: 'dot', text: `NUCLEO ${ver} ${s.env || '?'}/${joined}${extra ? ` ${extra}` : ''}` };
}

module.exports = function (RED) {
  function NucleoInNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;
    const filter = parseIdList(config.ids);
    let count = 0;
    const h = hub();
    const tick = () => node.status(nucleoStatus(`rx ${count}`));
    const timer = setInterval(tick, 1000);
    tick();
    const onFrame = (f) => {
      if (!sim().active) return; // シミュレーションが止まっている間は出さない
      if (filter && !filter.has(f.id)) return;
      count += 1;
      const idHex = hexId(f.id, f.ext);
      node.send({
        topic: idHex,
        source: 'nucleo',
        timestamp: Math.round((f.ts || Date.now() / 1000) * 1000),
        payload: { id: f.id, idHex, ext: !!f.ext, rtr: !!f.rtr, dlc: f.dlc, data: Buffer.from(f.data || []) },
      });
    };
    if (h) h.on('frame', onFrame);
    node.on('close', () => {
      clearInterval(timer);
      if (h) h.off('frame', onFrame);
    });
  }
  RED.nodes.registerType('busdojo-nucleo-in', NucleoInNode);

  function NucleoOutNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;
    let count = 0;
    let txIssue = null; // NUCLEO から返った送信エラー { text, at }
    let txIssueSaidAt = 0;
    let waiting = false; // NUCLEO の確認中（起動直後）。エラーにせず、状態表示だけ
    const h = hub();
    const errs = errorThrottle();
    const tick = () => {
      if (!sim().active) node.status(nucleoStatus());
      else if (waiting) node.status({ fill: 'yellow', shape: 'ring', text: 'NUCLEO の確認中…' });
      else if (errs.message) node.status({ fill: 'red', shape: 'ring', text: `送れない（${errs.dropped}）: ${errs.message}`.slice(0, 60) });
      else if (txIssue && Date.now() - txIssue.at < TX_ISSUE_SHOW_MS) node.status({ fill: 'red', shape: 'ring', text: txIssue.text.slice(0, 60) });
      else node.status(nucleoStatus(`tx ${count}`));
    };
    const timer = setInterval(tick, 1000);
    tick();
    // 100 ms ごとの送信では同じエラーが続くので、debug に出すのは 10 秒に 1 回。続いている間はノードの状態に出す
    const onTxError = (m) => {
      if (!sim().active) return;
      const now = Date.now();
      const same = txIssue && txIssue.text === m;
      txIssue = { text: m, at: now };
      if (same && now - txIssueSaidAt < TX_ISSUE_REPEAT_MS) return;
      txIssueSaidAt = now;
      node.error(m);
    };
    if (h) h.on('txerror', onTxError);
    node.on('input', (msg, send, done) => {
      if (!sim().active) { waiting = false; done(); return; } // シミュレーションが止まっている間は送らない
      try {
        const hh = hub();
        if (!hh) throw new Error('写真タブのプラグインがありません');
        const frames = Array.isArray(msg.payload) ? msg.payload : [msg.payload];
        for (const p of frames) hh.send(toFrame(p, msg.topic));
        count += frames.length;
        waiting = false;
        errs.ok();
        done();
      } catch (e) {
        if (e.notReady) { waiting = true; done(); return; }
        // NUCLEO が無い（USB を抜いている）ときは、エラーにせず黙って捨てる（ノードの状態は「NUCLEO 未接続」で赤）
        if (e.unavailable) { waiting = false; errs.ok(); done(); return; }
        waiting = false;
        errs.report(e, done);
      }
    });
    node.on('close', () => {
      clearInterval(timer);
      if (h) h.off('txerror', onTxError);
    });
  }
  RED.nodes.registerType('busdojo-nucleo-out', NucleoOutNode);
};
