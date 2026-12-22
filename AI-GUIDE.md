# BusDojo × Node-RED：AI 向けの手引き

BusDojo は、CAN（あとで KWP）から取ったデータを変換・処理するアプリを、Node-RED で手軽に組むための環境。
**ユーザーは処理の流れ（ノードの並びと線）と、各 Function ノードの「説明」だけを書く。コードは AI が書く。**

## 役割

| だれ | やること |
|---|---|
| ユーザー | やりたいことを AI に頼む。自分でノードを置いて線でつなぎ、Function ノードの「説明」（`info`）に仕様を書いてもよい |
| AI | 頼まれたら、フロー・ダッシュボード・確認・exe の書き出しまで一通り作る（下の「アプリを一通り作る」）。Function は `info` を仕様として `func` を書く。テストして、動いたことを確かめてから報告する |

## 進め方（AI）

1. `nr_get_flows`（`tab` を指定）でタブを読む。Function ノードの `info` が仕様、線（`wires`）が入出力の行き先
2. 入力側のノードを見て、届く `msg` の形を確かめる（下の「CAN の msg」）
3. `nr_set_function` で `func` を書く。出力の数が仕様と違えば `outputs` も直す
4. `nr_debug` で数秒ぶんの出力を見て、仕様どおりかを確かめる（入力が来ないときは `nr_inject` か、inject ノードを足して試す）
   - **CAN の通信は「シミュレーション」中だけ。** BusDojo は起動したときは止まっていて、can in / nucleo in は何も出さない。
     `nr_simulation` で状態を見て、止まっていれば `on: true` にしてから確かめ、終わったら元に戻す（ユーザーが止めていたなら止める）
   - ダッシュボードの部品・配置を変えたときは、`nr_screenshot` で画面を撮って見た目を確かめる（下の「ダッシュボードの配置」）
5. ユーザーに、何をしたか・確かめた結果を短く返す

## 環境を準備する（「使えるように準備して」「USB-CAN を使えるようにして」と頼まれたとき）

Node.js が無い PC では MCP のツールが使えない。この節はシェル（PowerShell）だけで進められる。

1. **先に調べる**（ここでは何も入れない）
   | もの | 要るとき | 調べ方 |
   |---|---|---|
   | Node.js 22.9 以上 | いつも | `node -v` |
   | Python 3.12（64 ビット） | USB-CAN を使うときだけ | `Test-Path "$env:LOCALAPPDATA\Programs\Python\Python312\python.exe"`、無ければ `$env:ProgramFiles\Python312\python.exe` |
   | python-can・libusb-package | USB-CAN を使うときだけ | その python で `-m pip show python-can gs-usb libusb-package` |
   - `py` コマンドは無い PC がある。`python` は Microsoft Store の案内用のことがある。**Python は上の場所を直接指定する**
2. **入れるものを一覧（名前・版・理由・コマンド）で見せて、ユーザーの OK を待つ。** 足りているものは入れ直さない。
   ほかの版の Python や Node.js が入っていても、消したり置き換えたりしない（古い Node.js を上げるときも、先に聞く）
   ```powershell
   winget install -e --id OpenJS.NodeJS.LTS
   winget install -e --id Python.Python.3.12
   & "$env:LOCALAPPDATA\Programs\Python\Python312\python.exe" -m pip install "python-can[gs_usb]" libusb-package
   ```
   - Windows の「変更を許可しますか？」は、ユーザーに押してもらう
   - `winget` が無い・使えない PC では、`docs/GETTING-STARTED.ja.md` の手順（公式サイトのインストーラー）を案内する
   - Python は 3.12 だけ（exe に入れる部品も 3.12 用）。3.13 以降を入れない
3. **BusDojo を起動する**：ユーザーに `start.cmd` をダブルクリックしてもらう。頼まれたら `Start-Process .\start.cmd` で別の画面に開く。
   Node.js を入れた直後は PATH が古いままなので、ダブルクリックしてもらう方が確実。
   初回は `npm install` で数分かかる。http://127.0.0.1:1880/api/version が返れば起動している
4. **Node.js を入れた直後は、AI の会話を開き直してもらう**（MCP サーバーも Node.js で動くため）
5. **USB-CAN・NUCLEO を確かめる**：BusDojo の起動後に Python を入れても、起動し直さなくてよい（数秒ごとに探し直す）。
   `nr_simulation` を ON にして、④ テスター役の debug か `/dashboard/ecu` に値が出れば、NUCLEO と USB-CAN が双方向で通信できている。
   実際の CAN バスにフレームが出るので、**先に、実車ではなく机の上の 2 台だけがつながっているかを聞く**。終わったら元の状態に戻す
   - 「CAN の相手から返事がありません（send: tx full）」：NUCLEO の送った先に返事をする機器がいない。USB-CAN が動いているか・配線・終端抵抗を見る
   - 「写真タブが USB-CAN を使用中」：BusDojo の画面を写真以外のタブにしてもらう
6. 入れたもの・確かめたこと・確かめていないことを、短く報告する

## アプリを一通り作る（ユーザーに「○○を作って」と頼まれたとき）

ユーザーの流れは **GitHub から落とす → AI に頼む → フローとダッシュボード → シミュレーションで確かめる → exe に書き出す → exe を使う**
（人向けの説明は `docs/GETTING-STARTED.md`（英語）/ `docs/GETTING-STARTED.ja.md`（日本語））。AI は次の順で進める。**どの段でも、決めたこと・確かめたことを短く報告する。**

### 0. 準備を確かめる
- `nr_get_flows` が通るか（通らなければ「`start.cmd` をダブルクリックして BusDojo を起動してください」と頼む。Node.js が無いなら上の「環境を準備する」）
- 「サンプル」タブの説明欄（`info`）を読む（グループ ①〜⑥ の見本・flow の共有・ダッシュボードのページ）
- 使う機器を決める：機器なしで試すなら **デモバス**（設定ノード `b0d0000000000010`）、USB-CAN なら `b0d0000000000030`（どちらも既にある。作らない）、
  NUCLEO なら `nucleo in` / `nucleo out`（設定ノードは要らない）。CAN の ID・中身（バイトの並び）が分からなければユーザーに聞く
- 写真タブで機器の状態を見たいときは、ユーザーに「写真タブで NUCLEO が出ているか・ファームを書き込んだか」を聞く（AI からは見えない）

### 1. フローを作る（新しいタブ 1 つ）
- **アプリごとにタブを 1 つ作る**（exe はタブ単位で書き出す）。`nr_update_nodes` に、タブ・ノード・グループをまとめて渡す
- タブの `info` に、そのアプリの見取り図（何をするか・グループ・flow の共有・ダッシュボードのページ）を書く。「サンプル」タブの説明欄が書き方の見本
- 処理のまとまりごとに **グループ（`type: "group"`、中のノードは `g` にグループの id）** で囲み、`name` に「① ○○」と見出しを付ける
- Function は、先に `info`（やりたいこと・入力・出力・覚えておくもの）を書き、それに合わせて `func` を書く
- 新しいノードの id は 16 桁の 16 進（既存と重ならないもの）。`x` / `y` はノードの中心。列は 200 px くらいずつ、行は 40〜60 px くらいずつ

### 2. ダッシュボードに計器を置く
- ページ（`ui-page`。`ui` は `b0d0000000000020`、`theme` は `b0d0000000000021`、`path` はアプリごとに別）→ グループ（`ui-group`）→ 部品
- 標準の部品で足りるなら、下の「ダッシュボードの配置（パネル）」の決まりで並べる。好きな座標に置きたいなら「自由配置パネル」
  （`busdojo-panel` を 1 つ置き、`panels/<ノードの id>.json` に部品を書く）
- 置いたら **`nr_screenshot`（`page` にページの `path`）で撮って確かめる**。崩れていたら直して撮り直す

### 3. シミュレーションで確かめる
- `nr_simulation` で状態を見て、止まっていれば `on: true`
- `nr_debug`（必要なら debug ノードを足す）で、Function の出力が仕様どおりかを確かめる。`nr_screenshot` で、計器に値が出ているかを見る
- 終わったら、ユーザーが止めていたなら `on: false` に戻す

### 4. exe に書き出す
- `nr_export`（`tabs` に作ったタブの名前、`name` に英数字のファイル名、`title` に表示名）→ `nr_export_status` を `state: done` まで繰り返す
  （数分。初回は Python の用意でさらに数分）。終わると exe が BusDojo の `dist/` に置かれる。その場所と使い方をユーザーに伝える
- exe は、選んだタブの動きとダッシュボードだけが入る。ダブルクリックで Edge のアプリ表示が開き、いつも通信する（シミュレーションのボタンは無い）
- NUCLEO・USB-CAN を使う exe は、BusDojo が動いている間は「BusDojo を閉じてください」と出して待つ。exe で実機の通信を確かめるときは、先に BusDojo を閉じてもらう
- 書き出すのはデプロイ済みのフロー（`nr_update_nodes` はデプロイまでする）

### ひな形（そのまま使える形。id・名前・位置は変える）

```json
[
  { "id": "<タブ>", "type": "tab", "label": "エンジン表示", "disabled": false, "info": "（見取り図）" },
  { "id": "<グループ>", "type": "group", "z": "<タブ>", "name": "① CAN を受けて計器に出す",
    "style": { "label": true, "label-position": "nw", "stroke": "#3f93cf", "fill": "#3f93cf", "fill-opacity": "0.08", "color": "#3f93cf" },
    "nodes": ["<can in>", "<function>", "<gauge>"], "x": 100, "y": 40, "w": 700, "h": 120 },
  { "id": "<can in>", "type": "busdojo-can-in", "z": "<タブ>", "g": "<グループ>", "name": "エンジン 0x0C0",
    "bus": "b0d0000000000010", "ids": "0x0C0", "x": 220, "y": 100, "wires": [["<function>"]] },
  { "id": "<function>", "type": "function", "z": "<タブ>", "g": "<グループ>", "name": "回転数に変換",
    "info": "## やりたいこと\n0x0C0 の byte0-1（BE）を回転数 rpm にする\n## 出力\nmsg.topic = \"rpm\"、msg.payload = 数値",
    "func": "const d = msg.payload.data;\nreturn { topic: 'rpm', payload: d.readUInt16BE(0) };",
    "outputs": 1, "timeout": 0, "noerr": 0, "initialize": "", "finalize": "", "libs": [], "x": 450, "y": 100, "wires": [["<gauge>"]] },
  { "id": "<ページ>", "type": "ui-page", "name": "エンジン", "ui": "b0d0000000000020", "path": "/engine", "icon": "speedometer",
    "layout": "grid", "theme": "b0d0000000000021", "order": 10, "className": "", "visible": "true", "disabled": "false",
    "breakpoints": [{ "name": "Default", "px": 0, "cols": 3 }, { "name": "Tablet", "px": 576, "cols": 6 }, { "name": "Small Desktop", "px": 768, "cols": 9 }, { "name": "Desktop", "px": 1024, "cols": 12 }] },
  { "id": "<ui グループ>", "type": "ui-group", "name": "メーター", "page": "<ページ>", "width": 12, "height": 1, "order": 1,
    "showTitle": true, "className": "", "visible": "true", "disabled": "false", "groupType": "default" },
  { "id": "<gauge>", "type": "ui-gauge", "z": "<タブ>", "g": "<グループ>", "group": "<ui グループ>", "name": "回転数", "order": 1,
    "value": "payload", "valueType": "msg", "width": 4, "height": 4, "gtype": "gauge-half", "gstyle": "needle", "title": "回転数",
    "alwaysShowTitle": false, "floatingTitlePosition": "top-left", "units": "rpm", "icon": "", "prefix": "", "suffix": "",
    "segments": [{ "color": "#5CD65C", "from": 0 }, { "color": "#FFC800", "from": 5000 }, { "color": "#EA5353", "from": 6000 }],
    "min": 0, "max": 7000, "sizeThickness": 16, "sizeGap": 4, "sizeKeyThickness": 8, "styleRounded": true, "styleGlow": false,
    "className": "", "x": 680, "y": 100, "wires": [] }
]
```
- グラフ（`ui-chart`）・表・スイッチなどの全部の項目は、「サンプル」タブの同じ種類のノードを `nr_get_flows` で読んで写す
- `ui-page` の `order` は既存のページと重ならない数（メニューの並び）。`path` も重ならないもの
- `can in` の `msg.payload.data` は Buffer（下の「CAN の msg」）

## 決まり

- **`info`（説明）はユーザーのもの。** 勝手に書き換えない。あいまいな点はユーザーに聞くか、決めたことを報告に書く
- **線やノードの配置は、頼まれたときだけ変える。** 足りないノード（debug・inject など）を足すのは、テストのためなら可。終わったら消すか、ユーザーに残すか聞く
- Function の中では `require` できない（`functionExternalModules: false`）。Node.js の標準の関数（`Buffer` など）は使える
- 状態は `context` / `flow` / `global` に持つ（例: 間引きの前回時刻）
- エラーは `node.error(err, msg)`、状態表示は `node.status({...})`
- 新しいノードの id は 16 桁の 16 進

## CAN の msg（`can in` が出すもの）

```js
msg.topic     = "0x0C0"            // ID の 16 進
msg.timestamp = 1765690000123      // 受信時刻 ms
msg.payload   = {
  id: 192, idHex: "0x0C0", ext: false, rtr: false, dlc: 8,
  data: <Buffer 03 e8 32 7d 00 00 00 00>   // readUInt16BE(0) などで読める
}
```

`can out` に渡すときは `msg.payload = { id, data, ext }`（`data` は配列か Buffer。配列で複数フレームも可）。

## CAN の出入り口（どれも同じ msg の形）

| ノード | 何を通るか | 制約 |
|---|---|---|
| `can in` / `can out`（バス設定＝デモバス） | 機器なしの仮想バス | なし（0x0C0・0x3E0 が流れる） |
| `can in` / `can out`（バス設定＝USB-CAN） | USB-CAN（candleLight） | 写真タブが見えている間は止まる（状態に「写真タブが USB-CAN を使用中」） |
| `nucleo in` / `nucleo out` | NUCLEO（シリアル経由） | 標準 ID だけ。1 秒 300 フレームくらいまで。送信はファーム 0.4.0 以降・机上で参加中 |

`nucleo in` は `msg.source = "nucleo"` が付く。

## 見本（「サンプル」タブ）

見本は「サンプル」タブ 1 つにまとめてある。用途ごとにグループ（見出し付きの枠）で分けてあり、
タブの説明欄（`tab` の `info`。`nr_get_flows` で読める）に、グループの一覧・線でつながっていない共有（flow の値）・ダッシュボードのページが書いてある。**最初にそこを読む。**

| グループ | 中身 | ダッシュボード |
|---|---|---|
| ① | デモバス → Function で変換 → グラフ・debug・CSV（機器なしで動く） | /dashboard/can |
| ② | USB-CAN の受信・送信のひな形 | − |
| ③ | ECU 役（NUCLEO） | − |
| ④ | テスター役（USB-CAN） | /dashboard/ecu |
| ⑤ | 操作パネル（標準の部品） | /dashboard/ecu-panel |
| ⑥ | 自由配置パネル | /dashboard/panel |

新しい処理は、近いグループをまねて、グループ（`type: "group"`、中のノードは `g` にグループの id）を 1 つ足す。

### ECU とテスター（③④）

NUCLEO が ECU 役（`nucleo in` 0x7E0 → Function → `nucleo out` 0x7E8、
inject 100 ms → Function → `nucleo out` 0x0C0）、USB-CAN がテスター役
（1 秒ごとに回転数・車速・水温を聞き、応答を読んでダッシュボードの `/dashboard/ecu` にグラフで出す）。
ECU 役と テスター役は入れ替えてよい（`nucleo` と `can` のノードを差し替えるだけ）。
ECU の状態（今の回転数など）は `flow` に置き、周期の Function と応答の Function で共有する。

同じタブの下の方は、ダッシュボードの部品を一通り使った操作パネルの見本（`/dashboard/ecu-panel`）。
- 操作する部品（ui-switch / ui-radio-group / ui-slider / ui-number-input / ui-button / ui-dropdown）は
  `msg.topic` を付けて 1 つの Function に集め、その Function が `flow` に設定を置く（ECU は `panel`、テスターは `tester`）。
  ECU やテスターの Function は、その `flow` を読んで動きを変える。
- 部品の表示を後から合わせるとき（起動時・リセット）は、その Function から部品へ値を返す。部品は `passthru: false`（ループしない）。
- 表示する部品：ui-gauge（針付きの半円）、ui-table（最新 10 件を `replace`）、ui-text、ui-progress、
  ui-template（LED を Vue で自作）、ui-notification（状態が変わったときだけ）、ui-markdown（説明）。
- 値の振り分けは core の `switch` ノード（`msg.obd.pid` で分ける）。

## デモバス（機器なし）の中身

| ID | 周期 | 中身（ID と配置は架空の例） |
|---|---|---|
| 0x0C0 | 100 ms | byte0-1 回転数 rpm（符号なし BE）、byte2 車速 km/h、byte3 水温 +40 ℃ |
| 0x3E0 | 500 ms | byte0-1 バッテリー電圧 mV（符号なし BE） |

## グラフと保存

- グラフ：FlowFuse Dashboard の `ui-chart`。`msg.topic` が系列名、`msg.payload` が数値。画面は http://127.0.0.1:1880/dashboard
- 保存：`csv` ノード → `file` ノード。相対パスは `data/` から

## ダッシュボードの配置（パネル）

配置は座標ではなく「列の数」と「順番」で決まる。値はどれもノードの設定にあるので、`nr_update_nodes` で書き換える。

- **ページ（`ui-page`）**：`layout` が型。`grid`（列で詰める。ふつうはこれ）/ `fixed` / `notebook` / `tabs`。
  `grid` は画面の幅で列の数が変わる（`breakpoints`。見本は 576 px 未満 3 列、576〜 6 列、768〜 9 列、1024〜 12 列）。
  ページの並び（メニューの順）は `order`、URL は `/dashboard` + `path`
- **グループ（`ui-group`）**：部品を入れる箱。`page` で所属ページ、`width` は 12 列のうち何列分、`order` の小さい順に
  左上から詰め、入らなければ次の行へ。幅 12 は 1 行を占める。`showTitle` で見出しの有無
- **部品**：`group` で所属グループ、`order` でグループ内の順番、`width` / `height` は列・行の数。
  `0` は自動（幅はグループいっぱい、高さは中身に合わせる）。メーターなど横に並べたいものだけ数を入れる
  （例：幅 12 のグループにメーター 3 つ → 各 `width: 4`）。文章（`ui-markdown`）や表の高さは `0` にする（数を入れると中身が切れる）
- 標準の部品は好きな座標に置けない。座標で置きたいときは、下の「自由配置パネル」を使う
- 変更したら `nr_screenshot`（`page` にページの `path`）で撮って確かめる。狭い画面も見るなら `width: 420` などで撮る。
  返ってくる「画面のエラー」も見る
- 見本：「サンプル」タブの ⑤ 操作パネル（`/dashboard/ecu-panel`）。グループは 説明（12）→ ECU の操作・テスターの操作・状態（各 4）→ メーター（12）→ 表（12）
- 未反映の人の変更とぶつかるので、ユーザーがエディタで配置を動かしている途中なら、先にデプロイしてもらう

## 自由配置パネル（`busdojo-panel`）

ダッシュボードの中で、部品を **座標で** 置けるパネル（自作の部品。`packages/busdojo-panel`）。フローにはパネルのノードを 1 つ置くだけ。
ユーザーは画面の「✎ 編集」で、左の一覧から部品をドラッグして置き、動かし、設定して「保存」する（エディタは開かない）。

- **入力**：`msg.topic` が信号名、`msg.payload` が値。topic なしで payload がオブジェクトなら、キーを信号名として全部
  （例 `{ payload: { rpm: 2400, speed: 40 } }`）
- **出力**：スイッチ・ボタン・スライダーを操作したとき `{ topic: 部品の信号名, payload }`（スイッチ true/false、スライダー数値、ボタンは設定値）
- **配置のファイル**：`panels/<パネルのノードの id>.json`（Git に入れる）。AI はこのファイルを直接読み書きしてよい。
  書き換えると、開いている画面にも 2 秒ほどで出る（Node-RED の再起動・デプロイは要らない）。書いたら `nr_screenshot` で確かめる
  ```json
  { "version": 1, "size": { "w": 1000, "h": 560 }, "grid": 10,
    "items": [ { "id": "s3", "type": "gauge", "x": 20, "y": 60, "w": 300, "h": 250, "props": { "label": "回転数", "topic": "rpm", "max": 7000 } } ] }
  ```
  座標・大きさはパネルの中の px（左上が 0,0）。表示は画面の幅に合わせて拡大・縮小する。items の後ろほど手前に描く
- **部品（type）と props**
  | type | props |
  |---|---|
  | `gauge` メーター | label, topic, min, max, unit, decimals, style（`arc` 3/4 円 / `half` 半円）, warn・alarm（黄・赤にする値。空欄 `""` でなし） |
  | `chart` グラフ | label, topics（`,` 区切りで複数）, seconds（見せる秒数）, min・max（空欄で自動） |
  | `number` 数値 | label, topic, unit, decimals |
  | `led` LED | label, topic, color, threshold（この値以上で点く。空欄なら true / 0 以外で点く） |
  | `switch` スイッチ | label, topic |
  | `button` ボタン | label, topic, payload（`"12"` は数値、`"true"` は真偽、ほかは文字）, color |
  | `slider` スライダー | label, topic, min, max, step |
  | `label` 文字 | text, size, bold, align（left / center / right）, color |
- 画面から入る信号と、操作で出す信号は名前を分ける（同じにすると、届いた値でスライダーが動いてしまう）。見本は 読んだ値＝`rpm` / `speed`、操作＝`set_speed`
- 見本：「サンプル」タブの ⑥（`/dashboard/panel`）。「パネルに出す」が読んだ値と ECU の設定をまとめて送り、
  「パネルの操作 → ECU」が操作を ECU の設定（`パネル → ECU の設定`）に渡す
- exe に書き出すと、`panels/` の配置も入る。exe で保存した配置は `ドキュメント\BusDojo\<アプリ名>\panels`。書き出すときに編集を許すか選べる
