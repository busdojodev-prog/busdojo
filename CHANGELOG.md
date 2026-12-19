# Changelog / 変更点

Versioning: `major.minor.patch` (e.g. 0.1.0). The BusDojo version is `version` in `package.json` and is shown at the top left of the screen.
The NUCLEO firmware has its own version (`FW_VERSION` in `firmware/src/main.c`; the release is `firmware/release/latest.json`).

版の付け方：`主.副.修正`（例 0.1.0）。BusDojo の版は `package.json` の `version`。画面の左上にも出る。
NUCLEO のファームの版は別（`firmware/src/main.c` の `FW_VERSION`、配布用は `firmware/release/latest.json`）。

## 0.1.2 (2026-12-19)

- License: Apache License 2.0 (`LICENSE`, `NOTICE`, `license` in each `package.json`). / ライセンスを Apache License 2.0 にした
- README: license and paid custom-work sections (contact: busdojo.dev@gmail.com). / README に「ライセンス」「周辺機器の追加・改造のご相談（有償）」を追加

## 0.1.1 (2026-12-19)

- `start.cmd` checks for Node.js 22.9+ before `npm install` and says so if it is missing or too old. / `start.cmd` が `npm install` の前に Node.js（22.9 以上）を確かめ、無い・古いときはそう言って止まる
- Docs: the Function in sample ① is empty on purpose, so its debug shows nothing at first. / 手順書に「サンプル ① の Function はわざと空。最初は debug に何も出ない」を追記

## 0.1.0 (2026-12-19)

First release. / 最初の版。

- **Build apps in Node-RED / Node-RED でアプリを組む:** `can in` / `can out` (demo bus, USB-CAN), `nucleo in` / `nucleo out` (NUCLEO-G474RE).
  A Function's description is its spec; the AI writes the code. / Function の「説明」を仕様にして、コードは AI が書く
- **AI can operate BusDojo / AI が操作できる:** MCP server (`mcp/server.js`) — read/write flows, check behaviour, screenshot dashboards,
  control the simulation, export .exe. Procedures in `AI-GUIDE.md`; for people, `docs/GETTING-STARTED.md`
- **Simulation / シミュレーション:** flows talk over CAN only while it is on. Nodes whose hardware is missing get a dashed red border
- **Dashboard / ダッシュボード:** standard widgets (gauges, charts, switches, tables…) and a free-layout panel
- **Export to .exe / exe に書き出す:** selected tabs and their dashboard as one .exe that runs on Windows PCs without Node.js or Python
- **Photo view / 写真タブ:** photos of the detected NUCLEO / USB-CAN with the CAN module wiring and a connection check
- **NUCLEO firmware / NUCLEO のファーム:** checked on connect and, with your approval, flashed by copying to the NUCLEO's USB drive (firmware 0.4.0)
- **Samples / 見本:** the "サンプル" (Sample) tab — demo bus conversion, ECU, tester, control panel, free-layout panel
