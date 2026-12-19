/**
 * BusDojo：フローを単体 exe に書き出す（Node-RED のプラグイン）
 *
 * HTTP（BusDojo の画面から呼ぶ。状態を変える口は同じオリジンからだけ）:
 *   GET  /api/export/tabs     書き出せるタブの一覧（今デプロイされている flows.json から）
 *   POST /api/export          { tabs: [id…], name: "ecu-emu", title: "ECU エミュレート" } で書き出し開始
 *   GET  /api/export/status   進み具合（state: idle / running / done / failed、log）
 *   GET  /api/export/file     できた exe（ダウンロード）
 *
 * 中身は lib/build.js。同時に動かす書き出しは 1 つだけ。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { buildApp, asciiName } = require('./lib/build');

function nodesModule(name) {
  try { return require(`node-red-contrib-busdojo/${name}`); } catch { return require(`../busdojo-nodes/${name}`); }
}

module.exports = function (RED) {
  const job = { state: 'idle', log: [], result: null, error: null, startedAt: null };
  const say = (m) => {
    job.log.push(`${new Date().toLocaleTimeString('ja-JP')} ${m}`);
    if (job.log.length > 400) job.log.shift();
    RED.log.info(`[busdojo-export] ${m}`);
  };

  const userDir = () => RED.settings.userDir || process.cwd();
  const flowFile = () => path.resolve(userDir(), RED.settings.flowFile || 'flows.json');
  const readFlows = () => JSON.parse(fs.readFileSync(flowFile(), 'utf8'));

  function sameOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return true;
    try { return new URL(origin).host === req.headers.host; } catch { return false; }
  }

  function readJson(req) {
    return new Promise((resolve) => {
      if (req.body && typeof req.body === 'object') { resolve(req.body); return; }
      let s = '';
      req.setEncoding('utf8');
      req.on('data', (c) => { s += c; if (s.length > 1e5) req.destroy(); });
      req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch { resolve({}); } });
      req.on('error', () => resolve({}));
    });
  }

  const app = RED.httpNode;

  app.get('/api/export/tabs', (req, res) => {
    try {
      const flows = readFlows();
      const tabs = flows.filter((n) => n.type === 'tab' && !n.disabled).map((t) => ({
        id: t.id,
        label: t.label,
        nodes: flows.filter((n) => n.z === t.id).length,
        usbcan: flows.some((n) => n.z === t.id && /busdojo-can-(in|out)/.test(n.type)),
        nucleo: flows.some((n) => n.z === t.id && /busdojo-nucleo-(in|out)/.test(n.type)),
        dashboard: flows.some((n) => n.z === t.id && /^ui-/.test(n.type)),
      }));
      res.json({ tabs, node: process.version });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post('/api/export', async (req, res) => {
    if (!sameOrigin(req)) return res.status(403).json({ ok: false, error: 'forbidden' });
    if (job.state === 'running') return res.status(409).json({ ok: false, error: 'busy', message: '書き出し中です' });
    const body = await readJson(req);
    const tabs = Array.isArray(body.tabs) ? body.tabs.map(String) : [];
    if (!tabs.length) return res.status(400).json({ ok: false, error: 'no_tabs', message: '書き出すタブを選んでください' });
    const name = asciiName(body.name);
    const title = String(body.title || name).slice(0, 80);
    const panelEdit = body.panelEdit !== false;
    Object.assign(job, { state: 'running', log: [], result: null, error: null, startedAt: Date.now() });
    res.status(202).json({ ok: true, name });
    try {
      const { findPython } = nodesModule('can');
      const root = path.resolve(userDir());
      job.result = await buildApp({ root, flows: readFlows(), tabIds: tabs, name, title, panelEdit, findPython, say });
      job.state = 'done';
    } catch (e) {
      say(`失敗: ${e.message}`);
      job.error = e.message;
      job.state = 'failed';
    }
    return undefined;
  });

  app.get('/api/export/status', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const r = job.result;
    res.json({
      state: job.state,
      log: job.log,
      error: job.error,
      result: r ? { fileName: r.fileName, bytes: r.bytes, dir: r.dir, exePath: r.exePath, manifest: r.manifest } : null,
    });
  });

  app.get('/api/export/file', (req, res) => {
    const r = job.result;
    if (job.state !== 'done' || !r || !r.exePath || !fs.existsSync(r.exePath)) return res.status(404).json({ error: 'not_ready' });
    res.set('Content-Type', 'application/vnd.microsoft.portable-executable');
    res.set('Content-Disposition', `attachment; filename="${r.fileName}"`);
    res.set('Content-Length', String(fs.statSync(r.exePath).size));
    fs.createReadStream(r.exePath).pipe(res);
    return undefined;
  });

  RED.plugins.registerPlugin('busdojo-export', { type: 'busdojo' });
};
