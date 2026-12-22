# BusDojo

[English](README.md) | **日本語**

マイコン（NUCLEO）と CAN モジュール・USB-CAN の配線を**写真で確かめ**、
CAN（あとで KWP）から取ったデータを変換・処理するアプリを **Node-RED で手軽に組む**ための環境。

ユーザーは処理の流れ（ノードの並びと線）と、各 Function ノードの「説明」に仕様を書くだけ。
細かいコードは AI が MCP 経由で書き込み、動かして確かめる。グラフ・保存も Node-RED で行う。

版：**0.1.3**（変更点は [CHANGELOG.md](CHANGELOG.md)）

**はじめての人は [docs/GETTING-STARTED.ja.md](docs/GETTING-STARTED.ja.md)**：GitHub から落とす → AI にフローと計器を作ってもらう →
シミュレーションで確かめる → exe に書き出して、ほかの PC で使う、までの流れ。

## 起動

`start.cmd` をダブルクリック（初回は `npm install` が走る）。Node.js 22.9 以上が必要（無い・古いときは start.cmd がそう言って止まる）。
Node.js や Python を入れるところから AI に頼むこともできる（[はじめかた](docs/GETTING-STARTED.ja.md) の手順 0）。

http://127.0.0.1:1880/ を開くと、上のタブで切り替えられる。

| タブ | 中身 |
|---|---|
| 写真 | USB で見えた NUCLEO・USB-CAN の写真に、モジュールの結線と状態を描く。右はピン・NUCLEO の状態 |
| プログラム | Node-RED のエディタ（`/editor/`。別タブでも開ける） |
| ダッシュボード | グラフなど（`/dashboard`） |

### 起動したら、AI にこう頼む

BusDojo を開いたまま、**このフォルダ**を AI（Claude Code など）で開いて、次の文を貼る。機器がなくても試せる。

```
サンプルの ① の Function「エンジンの値に変換」を、説明どおりに埋めて。動いたらダッシュボードで見せて
```

ほかの例文は、画面の上の「AI に頼む」にある（コピーして貼れる）。

## シミュレーション（CAN の通信を始める・止める）

画面の上の帯（写真 / プログラム / ダッシュボードの右）と、Node-RED エディタの上の帯に「▶ シミュレーション」ボタンがある。
- **シミュレーション中だけ、Node-RED のフローが CAN で通信する**（can in / can out：デモバス・USB-CAN、nucleo in / nucleo out）。
  シミュレーション中はボタンが赤く点滅し、帯の下に赤い線が出る
- 止まっているときは、バスを閉じる（USB-CAN はほかのプログラムが使える）。can in / nucleo in は何も出さず、can out / nucleo out は送らない。
  ノードの状態は灰色で「シミュレーション停止中」。inject や Function は動くが、CAN には何も出ていかない
- BusDojo を起動したときは止まっている。写真タブの確認フレーム（結線したとき）はシミュレーションと関係なく動く
- 書き出した exe は、いつも通信する（ボタンは無い）
- AI は MCP の `nr_simulation` で状態を見る・切り替える

ハードウェアのノード（can in / can out はオレンジ、nucleo in / nucleo out は青）は、エディタで太い黒枠・影・太字になり、
ほかのノードと見分けられる（パレットでは「BusDojo（ハードウェア）」）。
NUCLEO や USB-CAN が USB に見えないときは、それを使うノード（nucleo in / out、USB-CAN のバスを使う can in / out）が
エディタで赤っぽく・赤い点線の枠になり、上の帯に「NUCLEO 未接続」「USB-CAN 未接続」が出る。
その間、そのノードは何も出さず、送らない（エラーにはしない。ノードの状態に「未接続」）。デモバスのノードは変わらない。

## ダッシュボードのページを別タブで開く

- BusDojo の画面の「ダッシュボード」タブでは、上の帯の「このページを別タブで ↗」で、今見ているページをブラウザの別タブで開く
- Node-RED エディタでは、ダッシュボードのノード（ページ・グループ・部品・自由配置パネル）を右クリックすると、
  メニューの一番上に「ダッシュボードで開く ↗（ページ名）」が出る。そのノードが載っているページを別タブで開く

## 構成

```
busdojo/
├─ start.cmd                     起動
├─ settings.js                   Node-RED の設定（127.0.0.1:1880 だけで待ち受け）
├─ flows.json                    フロー（サンプル：デモバス → Function → グラフ / CSV）
├─ AI-GUIDE.md                   AI 向けの決まり
├─ mcp/server.js                 AI が Node-RED を操作する MCP サーバー（依存なし。exe の書き出しも nr_export でできる）
├─ docs/GETTING-STARTED.ja.md    はじめかた（人向け。GitHub から落として exe で使うまで。英語版は GETTING-STARTED.md）
├─ dist/                         AI が書き出した exe（Git 管理外）
├─ packages/
│  ├─ busdojo-nodes/             自作ノード（can in / can out / バス設定）と can_bridge.py
│  ├─ busdojo-photo/             写真タブ（画面 public/ と、USB 検出・シリアル・書き込みのプラグイン）
│  └─ busdojo-panel/             自由配置パネル（ダッシュボードの自作部品。ビルド不要）
├─ panels/                       自由配置パネルの配置（パネルのノードごとに 1 ファイル）
├─ data/                         file ノードの保存先
├─ firmware/                     NUCLEO-G474RE のファーム（build.ps1 [-Flash]）
├─ docs/05-firmware.md           ファームの説明
└─ tools/                        手で CAN を確かめる道具（can_listen / can_send / can_probe）
```

## AI に Function を書いてもらう

リポジトリ直下の `.mcp.json` に MCP サーバーを登録してある。Claude Code をこのフォルダで開けば使える。
Claude Desktop で使うときは、設定の `mcpServers` に次を足す（パスは自分の環境に合わせる）。

```json
"busdojo": {
  "command": "node",
  "args": ["C:\\path\\to\\busdojo\\mcp\\server.js"]
}
```

サンプルの ① の Function（エンジンの値に変換）は、AI に書かせる見本として空にしてある。埋めるまで ① の debug には何も出ない。

頼み方の例：「サンプルの ① の Function を説明どおりに埋めて」「デモバスの回転数をメーターに出すアプリを作って、exe に書き出して」

MCP のツール（AI が使う）：

| ツール | すること |
|---|---|
| `nr_layout_guide` | AI 向けの手引き（AI-GUIDE.md）を読む |
| `nr_get_flows` / `nr_update_nodes` / `nr_set_function` | フローを読む・ノードを足す / 変える / 消す・Function を書く（どれもデプロイまでする） |
| `nr_list_node_types` | 使えるノードの種類 |
| `nr_simulation` | シミュレーション（CAN の通信）の状態を見る・始める・止める |
| `nr_inject` / `nr_debug` | inject を押す・debug の出力を集める（動作の確認） |
| `nr_screenshot` | ダッシュボードの画面を撮る（配置・見た目の確認） |
| `nr_export` / `nr_export_status` | タブを exe に書き出す。できた exe は `dist/` に置く |

## ECU をエミュレートする

USB-CAN と NUCLEO は、どちらも Node-RED の出入り口（`can in` / `can out`、`nucleo in` / `nucleo out`）になる。
ECU のふるまい（要求への応答・周期フレーム）は Function に書く（AI に書かせる）。
見本は「サンプル」タブ（用途ごとにグループで囲んである。タブの説明欄に全体の見取り図）。③④ が ECU とテスター：NUCLEO が ECU 役（OBD-II モード 01 の要求 0x7E0 に 0x7E8 で答え、0x0C0 を 100 ms ごとに送る）、
USB-CAN がテスター役（1 秒ごとに回転数・車速・水温を聞き、http://127.0.0.1:1880/dashboard/ecu にグラフで出す）。
http://127.0.0.1:1880/dashboard/ecu-panel は、スイッチ・スライダー・ボタン・メーター・表などを一通り使った操作パネルの見本（周期送信の ON/OFF、車速の手動操作、1 回だけ聞く、など）。
http://127.0.0.1:1880/dashboard/panel は自由配置パネルの見本：画面の「✎ 編集」で、部品（メーター・グラフ・数値・LED・スイッチ・ボタン・スライダー・文字）を好きな位置にドラッグして置き、「保存」で `panels/` に残る。NUCLEO から送るにはファーム 0.4.0 以降（`can send` 命令）が要る。

## 単体のアプリ（exe）に書き出す

上の帯の「exe に書き出す」で、選んだタブの動きを 1 つの exe にする（`packages/busdojo-export`）。
- ダブルクリックすると、Edge のアプリ表示（アドレスバーの無いウィンドウ）でダッシュボードだけが開く（エディタ・管理 API は出さない。フローは変えられない）。
  黒いウィンドウは出ない。そのウィンドウを閉じるとアプリも止まる。もう動いているときにダブルクリックすると、動いている方の画面を開く
- ログは `%LOCALAPPDATA%\BusDojoApps\<名前>.log`。起動できないときは、理由が画面にも出る
- Node.js も Python も入っていない Windows PC で動く（Node 本体・Node-RED 一式・USB-CAN 用の Python を同梱。exe は 150 MB 前後）
- 書き出すのは **デプロイ済み** のフロー。初回の起動で `%LOCALAPPDATA%\BusDojoApps\<名前>-<日時>` に展開する（2 回目からはすぐ起動）
- file ノードの保存先は `ドキュメント\BusDojo\<名前>`
- 自由配置パネルの配置も入る。exe の画面で編集を許すかは書き出すときに選ぶ。exe で保存した配置は `ドキュメント\BusDojo\<名前>\panels`
- 同じ PC で BusDojo（Node-RED）を動かしたままだと、NUCLEO の COM ポートと USB-CAN を取り合う。どちらか一方だけ動かす（BusDojo が動いていると、exe は閉じられるまで待つ）
- 署名していないので、初めて開くと SmartScreen が出る（「詳細情報」→「実行」）
- 作業用フォルダは `%LOCALAPPDATA%\BusDojo\export\<日時>-<名前>`。Python は `export-cache` に一度だけ用意して使い回す

## USB-CAN を使う

バス設定（`busdojo-can-bus`）の接続先を「USB-CAN」にする。candleLight / CANable（gs_usb）を python-can で開く。

```powershell
& "$env:LOCALAPPDATA\Programs\Python\Python312\python.exe" -m pip install "python-can[gs_usb]" libusb-package
```

python は `BUSDOJO_PYTHON` → `%LOCALAPPDATA%\Programs\Python\Python312\python.exe` → `%ProgramFiles%\Python312\python.exe` → `python` の順に探す。
開くたびに探し直すので、BusDojo の起動後に入れても、起動し直さずに使える。

## 写真タブ

- USB の検出は `packages/busdojo-photo/scan.ps1`（1.5 秒ごと）
- NUCLEO が見えたら、その COM を `serial.ps1` で読む（`BUSDOJO_COM` で固定もできる）。
  NUCLEO は電源投入時は monitor で起動するので、見えたら `env bench` / `can join` / `wire test` を送る
- **NUCLEO のファーム**：NUCLEO をつなぐと、BusDojo のファームが入っているか（版が古くないか）を自動で確かめる。
  入っていない（シリアルを開いて 10 秒たっても版の返事が無い）・古いときは、画面に「書き込みますか？」が出て、
  「書き込む」を押すと、配布用のファーム（`firmware/release/busdojo-<版>.bin`）を NUCLEO の USB ドライブ（D: など）に
  コピーして書き込む（ST-LINK の機能。toolchain は要らない）。「あとで」なら、その NUCLEO を挿し直すまで聞かない。
  右側の欄の「NUCLEO」タブの「ファームを書き込む」で、いつでも書き込み直せる
- NUCLEO と USB-CAN は USB で見えたら出す。CAN モジュールは NUCLEO の写真の上のメニューで選ぶ
- 写真の NUCLEO・CAN モジュール・USB-CAN はクリックで選べる（明るく青く光る。何もないところのクリックで外す）。
  右側の欄は、選んだ機器の情報を出す（NUCLEO はピン・NUCLEO・JSON のタブ、CAN モジュール・USB-CAN は情報・ピン・注意）。
  何も選んでいないときは出ない。ピンの表の行にマウスを置くと、写真の上のそのピンが光る
- 「配置を保存」で、ピン位置をファイルに書く（NUCLEO は `public/boards/nucleo-g474re-photo.json`、CAN モジュール・USB-CAN は `public/modules/<id>.json` の boxes）。
  保存するまでは、調整したピン位置はそのブラウザの中だけにある
- CAN モジュールと USB-CAN は、最初は結線していない。モジュールか USB-CAN の写真の上のメニュー（結線相手）で相手を選ぶと、
  CANH / CANL / GND の線が出る。同じメニューの「結線を外す」で外す。モジュールを選び直す・USB-CAN を抜くと外れる（結線していない間は確認フレームを送らず、USB-CAN のバッジは「未結線（確認しない）」、USB-CAN は Node-RED が使える）
- **写真タブが見えていて、CAN モジュールと USB-CAN を結線している間は、写真タブが USB-CAN を使う。** 確認フレーム（ID 0x5BD、`42 44 連番`）を約 1 秒ごとに送り、
  NUCLEO が受け取れたら USB-CAN のバッジが「届いた」（緑）になる。この間、Node-RED の USB-CAN のノードは止まり、
  状態に「写真タブが USB-CAN を使用中」と出る。写真タブを離れる（別のタブ・別のウィンドウ）と 6 秒以内に Node-RED 側へ戻る。
  デモバスはいつでも動く

## ライセンス

[Apache License 2.0](LICENSE)。無料で使えて、改造・再配布・業務での利用もできます（著作権表示と [NOTICE](NOTICE) は残してください）。

- 「BusDojo」の名前は、このライセンスでは使用を許していません（Apache-2.0 第 6 条）。改造版を配るときは、公式版と間違われない名前にしてください
- 依存・同梱しているソフト（Node.js、Node-RED、Node-RED Dashboard 2.0、Python、python-can など）は、それぞれのライセンスに従います
- 無保証です。CAN バスに送るデータの扱いは、使う人の責任でお願いします

## 周辺機器の追加・改造のご相談（有償）

BusDojo 本体は無料です。次のような対応は、有償でお受けします。

- 新しい周辺機器（USB-CAN、CAN モジュール、ほかのマイコンボードなど）への対応
- 用途に合わせたフロー・ダッシュボード・ファームの作り込み
- KWP など、ほかのプロトコルへの対応

動作の確認は机の上（ベンチ）までです。実車の ECU の書き換えなど、安全に関わる改造はお受けしていません。

ご相談は **busdojo.dev@gmail.com** まで（したいこと・使う機器・希望の時期を書いてください）。
個人で作っているため、返事に数日かかることがあります。
