# BusDojo — AI 向けプロジェクトメモ

このファイルは Claude Code がこのリポジトリで動くとき自動で読む。

## 何のツールか

配線を写真で確かめ、CAN（あとで KWP）から取ったデータを変換・処理するアプリを Node-RED で手軽に組む環境。
ユーザーは処理の流れと Function ノードの「説明」（仕様）を書き、**コードは AI が書く**。
Node-RED のフローを触るときは、先に `AI-GUIDE.md` を読む（MCP の `nr_layout_guide` でも読める）。

**ユーザーに「○○を作って」と頼まれたら、`AI-GUIDE.md` の「アプリを一通り作る」に従う**：
準備の確認 → 新しいタブでフロー → ダッシュボードに計器 → シミュレーションで確かめる（`nr_simulation`・`nr_debug`・`nr_screenshot`）
→ 頼まれたら exe に書き出す（`nr_export` → `nr_export_status`。exe は `dist/` に置かれる）。人向けの説明は `docs/GETTING-STARTED.md`（英語）と `docs/GETTING-STARTED.ja.md`（日本語）。ユーザーが英語で頼んだら英語で答える。
**「使えるように準備して」「USB-CAN を使えるようにして」と頼まれたら、`AI-GUIDE.md` の「環境を準備する」に従う**（調べる → 入れるものを一覧で見せて OK をもらう → 入れる → 確かめる。OK の前に入れない）。
BusDojo（Node-RED）が動いていないと MCP は使えない。動いていなければ、ユーザーに `start.cmd` を起動してもらう。
残っている作業と、確かめていないことは `TODO.md` にある（作業を始める前に読む。片付けたら更新する）。版と変更点は `CHANGELOG.md`（版を上げたら書く）。


## 構成

| 場所 | 内容 |
|---|---|
| `settings.js` / `flows.json` / `start.cmd` | Node-RED 本体。画面は `/`、エディタと管理 API は `/editor`、ダッシュボードは `/dashboard` |
| `packages/busdojo-nodes/` | 自作ノード（`can in` / `can out` / バス設定・`nucleo in` / `nucleo out`・シミュレーションの切り替え `sim.js`）。USB-CAN は `can_bridge.py`（python-can gs_usb） |
| `packages/busdojo-photo/` | 写真タブと BusDojo の画面。`public/` が画面、`plugin.js` が USB 検出・シリアル・ファーム書き込み・配置保存・シミュレーションの API |
| `packages/busdojo-panel/` | 自由配置パネル（ダッシュボードの自作部品）。配置は `panels/<id>.json` |
| `packages/busdojo-export/` | タブを単体 exe に書き出す |
| `mcp/server.js` | AI 用 MCP サーバー（管理 API を使う。依存なし） |
| `firmware/` | STM32G474 ファーム（`build.ps1 [-Flash] [-Release]`）。配布用は `firmware/release/`（ユーザーは画面から NUCLEO の USB ドライブにコピーして書き込む） |
| `docs/GETTING-STARTED.md` / `.ja.md` | 人向けの「はじめかた」（GitHub から落として exe で使うまで。英語 / 日本語） |
| `README.md` / `README.ja.md` | 説明（英語 / 日本語）。資料を直すときは両方を直す |

## 守ること

- Node-RED は 127.0.0.1 だけで待ち受ける（管理 API に認証が無いため）
- `scan.ps1` は ASCII のみ（PowerShell 5.1 は BOM なし UTF-8 の非 ASCII で壊れる）
- コードを変えたら README の該当箇所も直す（`README.md` と `README.ja.md` の両方。はじめかたも同じ）

## 触らないもの

- `toolchain/`（ポータブル GCC / OpenOCD。巨大、Git 管理外）
- `firmware/cmsis/`（ベンダヘッダ）
- `packages/busdojo-photo/public/boards/nucleo-g474re.png`（メーカー資料の画像、Git 管理外）
