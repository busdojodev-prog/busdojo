/**
 * パネルの部品（resources/busdojo-panel.js）を、エディタの無い Node-RED（書き出した exe）でも読めるようにする。
 *
 * ダッシュボードは自作の部品を `<httpAdminRoot>/resources/<パッケージ名>/<ファイル>` から読み込む。
 * exe は httpAdminRoot が false（エディタも管理 API も無い）なので、その道が無い。
 * そのときだけ、ダッシュボードに教える httpAdminRoot を差し替え、同じファイルを httpNode の側で出す。
 */
'use strict';

const path = require('path');

const PKG = require('./package.json').name;
const ALT_ROOT = '/__busdojo-panel';

module.exports = function (RED) {
  const noAdmin = RED.settings.httpAdminRoot === false;

  if (noAdmin && RED.httpNode) {
    const dir = path.join(__dirname, 'resources');
    RED.httpNode.get(`${ALT_ROOT}/resources/${PKG}/:file`, (req, res) => {
      const file = String(req.params.file || '');
      if (!/^[\w.-]+\.js$/.test(file)) return res.status(404).end();
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(dir, file), (err) => { if (err && !res.headersSent) res.status(404).end(); });
    });
  }

  RED.plugins.registerPlugin('busdojo-panel-setup', {
    type: 'node-red-dashboard-2',
    hooks: {
      onSetup() {
        if (!noAdmin) return {};
        return { RED: { httpAdminRoot: ALT_ROOT, httpNodeRoot: RED.settings.httpNodeRoot } };
      },
    },
  });
};
