/**
 * BusDojo の Node-RED 設定
 *
 * 起動: start.cmd（または npm start）。このフォルダが userDir になる。
 *   画面（写真 / プログラム / ダッシュボード） http://127.0.0.1:1880/
 *   Node-RED のエディタ                     http://127.0.0.1:1880/editor/
 *   ダッシュボード                           http://127.0.0.1:1880/dashboard
 *
 * この PC の中だけで使う前提（127.0.0.1 でだけ待ち受ける）。
 * 管理 API に認証は付けていない。AI は mcp/server.js からこの API を使ってフローを読み書きする。
 */
'use strict';

const path = require('path');

module.exports = {
  uiHost: '127.0.0.1',
  uiPort: Number(process.env.BUSDOJO_NR_PORT) || 1880,

  userDir: __dirname,

  // エディタと管理 API は /editor。/ には BusDojo の画面（packages/busdojo-photo/public）を出す
  httpAdminRoot: '/editor',
  httpNodeRoot: '/',
  httpStatic: [{
    path: path.join(__dirname, 'packages', 'busdojo-photo', 'public'),
    root: '/',
    // 画面を直したらすぐ反映されるように、ブラウザには毎回確かめさせる（古い app.js を使い回さない）
    options: { setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') },
  }],
  flowFile: 'flows.json',
  flowFilePretty: true,
  // 認証情報を持つノードは今のところ使わない。使うときは環境変数で鍵を渡す
  credentialSecret: process.env.BUSDOJO_NR_SECRET || false,

  // file ノードの相対パスは data/ から
  fileWorkingDirectory: path.join(__dirname, 'data'),

  // Function ノードから require できるもの（AI が書くコードが使える範囲）
  functionExternalModules: false,
  functionGlobalContext: {},
  functionTimeout: 0,

  logging: {
    console: { level: 'info', metrics: false, audit: false },
  },

  editorTheme: {
    page: { title: 'BusDojo' },
    header: { title: 'BusDojo' },
    projects: { enabled: false },
    tours: false,
    codeEditor: { lib: 'monaco' },
  },

  telemetry: { enabled: false },
  diagnostics: { enabled: true, ui: false },
  runtimeState: { enabled: false, ui: false },
  exportGlobalContextKeys: false,
};
