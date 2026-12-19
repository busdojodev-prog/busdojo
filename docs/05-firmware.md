# 05. ファームウェア（NUCLEO-G474RE）

## 概要

| 項目 | 内容 |
|---|---|
| MCU | STM32G474RE（Cortex-M4F, 170MHz） |
| クロック | HSI 16MHz（PLL なし） |
| UART | USART2 PA2(TX)/PA3(RX) 115200 8N1 → ST-Link VCP |
| CAN | FDCAN1 PB9(TX)/PB8(RX), AF9, 500kbps |
| ビルド | ARM GCC（`toolchain/`） |
| 書き込み | OpenOCD + ST-Link |
| バージョン | 0.4.0 |

ベアメタル実装です。HAL は使わず、レジスタを直接叩いています。

## ビルドと書き込み

```powershell
# ビルドのみ
powershell -NoProfile -File firmware\build.ps1

# ビルド + 書き込み（toolchain が要る）
powershell -NoProfile -File firmware\build.ps1 -Flash

# ビルド + 配布用のファームを作る（release/busdojo-<版>.bin と latest.json。Git に入れる）
powershell -NoProfile -File firmware\build.ps1 -Release
```

### 配布用のファーム（GitHub から落としたユーザー向け）

toolchain（約 1.7GB）は Git に入れていないので、ユーザーはビルドできない。代わりに `firmware/release/` の
ビルド済みのファーム（`latest.json` が今の版を指す）を、NUCLEO の USB ドライブ（ST-LINK の「NOD_G474RE」など）に
コピーして書き込む（ST-LINK のドラッグ＆ドロップ書き込み。道具は要らない）。

- BusDojo は NUCLEO をつなぐと版を確かめる（シリアルのバナー `=== BusDojo fw x.y.z ===` と、1 秒ごとの状態の行の ` fw x.y.z`）。
  10 秒たっても版が来ない＝BusDojo のファームではない（missing）、`latest.json` より古い（old）なら、画面で書き込むか聞く
- 書き込みは `POST /api/firmware/flash { confirm: true }`。`latest.json` があればドライブへのコピー、無ければ `build.ps1 -Flash`（toolchain が要る）
- コピーのあと、シリアルから同じ版が届けば成功。ドライブに `FAIL.TXT` ができたら失敗
- **ファームを変えたら、版（main.c の FW_VERSION）を上げて `build.ps1 -Release` を実行し、`release/` をコミットする**

```powershell
# （参考）手で書き込むとき：エクスプローラーで .bin を NUCLEO のドライブにドラッグするのと同じ
copy firmware\release\busdojo-0.4.0.bin D:\
```

## UART プロトコル

### 起動時（バナー）

```
=== BusDojo fw 0.3.0 ===
board  : NUCLEO-G474RE (STM32G474RE)
--------------------------------
loop   : TX+RX ok  id=0x00000123 data=0x11223344
can    : 500kbps (FDCAN1 PB9/PB8)  bus: idle
--------------------------------
```

### 定期出力（毎ループ）

```
tick <n> pwr <0|1> wire <0|1|2> wirer <0..8> wiret <0|1|2> wireage <n> flap <0|1> raw <0|1> tx <0|1> env <monitor|bench|vehicle-tx> mode <init|mon|normal>
```

| フィールド | 意味 |
|---|---|
| `tick` | ループ回数（**実測 0.304 秒**: 66 tick / 20.04 秒、ホスト時刻、経路テストを含む期間） |
| `pwr` | PB8 を 32 回サンプリングして 1 回でも High なら 1 |
| `wire` | 経路テストの結果（0=NG / 1=OK / **2=未確認**） |
| `wiret` | 最後の判定の契機（0=未実施 / 1=起動 / 2=操作） |
| `wirer` | 未確認の理由（0=なし / 1=busy / 2=lec / 3=rec / 4=rxlow / 5=vehicle / 6=init / 7=unknown※ / 8=untested） |
| `wireage` | 最後の判定からの経過 tick |
| `flap` | 結線異常フラグ（14 tick（約 4.3 秒）以内に 4 回以上変化でラッチ） |
| `raw` | PB8 を一瞬 GPIO 入力にして読んだ値 |
| `tx` | PB9 のレベル（FDCAN が駆動していれば 1） |
| `env` | 動作環境（`monitor` / `bench` / `vehicle-tx`）。**毎行に出す**（0.3.1 から）。サーバーは、最後に受けた env が 3 秒より古いかどうかも送信の条件にしている（T2 追加） |
| `mode` | FDCAN のコントローラ状態（`init` / `mon` / `normal`）。毎行に出す（0.3.1 から） |

### 20 ループごと（詳細）

```
tick <n> ... fw 0.3.1 can 1 br 500000 bus 1 loop 1 rx 5 env monitor mode mon wiret 0 wireage 40
```

| フィールド | 意味 |
|---|---|
| `can` | CAN 対応ファームとして設定完了 |
| `bus` | INIT を抜けた（バスがアイドル） |
| `loop` | 起動時の内部ループバック成否 |
| `rx` | 受信フレームの累計 |
| `mode` | 0 = 監視のみ（MON） / 1 = 参加（Normal、ACK を返す） |

### 動作環境（monitor / bench / vehicle-tx）

起動直後は **monitor**（旧 vehicle と同じ）。実車のバスに繋いでも何も送出しません。

| 環境 | 既定 | 経路テスト | CAN モード | サーバー経由の送信（T1） |
|---|---|---|---|---|
| **monitor**（`monitor`。旧 `vehicle`） | ○ | **無効**（dominant を出さない） | MON 固定（`can join` は拒否） | 403 `env_not_allowed` |
| **bench**（`bench`） |  | 起動時と操作時だけ | MON / Normal 切替可 | 可（env が bench のときだけ） |
| **vehicle-tx**（`vehicle-tx`） |  | **無効**（dominant を出さない） | MON / Normal 切替可 | 403 `env_not_allowed`（T3 で可にする予定） |

古い `env vehicle` は `monitor` と同じ扱いです。

### コマンド（UART 受信）

| 行 | 動作 |
|---|---|
| `can join` | 参加（Normal）。**monitor では拒否**（`err: monitor mode`）。bench と vehicle-tx では通る |
| `can leave` | 監視のみ（MON）へ戻る |
| `env monitor` | monitor へ（経路テスト無効、MON 固定、参加やめる） |
| `env vehicle` | 古い名前。`env monitor` と同じ |
| `env bench` | bench へ（経路テスト可） |
| `env vehicle-tx` | vehicle-tx へ（送信用。経路テスト無効、参加やめる） |
| `wire test` | 経路テストを 1 回実行。**bench 以外では拒否**（monitor は `err: monitor mode`、vehicle-tx は `err: vehicle-tx mode`） |
| `can send <ID> [<byte> …]` | **0.4.0 から。** 標準 ID（16 進、0x7FF まで）で 0〜8 バイト（16 進）を 1 フレーム送る。例 `can send 7E8 04 41 0C 1A F8`。送れるのは bench / vehicle-tx で参加（`can join`）しているときだけ。**成功しても何も返さない**（`cmd:` も出さない。速く続けて送るため）。失敗は `err: send: monitor mode` / `not joined` / `bad id` / `bad data` / `tx full` |

**既定は監視のみ。** 実車のバスに繋いでも ACK やエラーフレームを出さない。
アプリの CAN パネルの「参加（ACK を返す）」ボタンで切り替える。
（ボード 1 台 + USB-CAN の構成で受信を試すときは参加が必要）

### 受信フレーム

0.4.0 から、受信は待ち時間の間も約 0.5 ms ごとに読み出す（以前はループ 1 回＝約 0.3 秒に 1 度だけで、
受信 FIFO（3 フレーム）があふれていた）。UART は 115200 bps なので、出せるのは 1 秒に 300 フレームくらいまで。

```
can rx 0x00000123 8 11 22 33 44 55 66 77 88
```

※ `unknown`(7) は防御用。通常は他の理由のどれかになる。

## FDCAN 実装の要点（重要）

STM32G4 の FDCAN は**クセが強い**ので、ここに注意点をまとめます。

### 1. クロック源は既定が HSE

`RCC_CCIPR.FDCANSEL` の既定値は HSE。Nucleo では HSE が供給されないため、
**CAN コアが永久に INIT から抜けません**（設定は通るのに `bus 0` のまま）。

```c
RCC->CCIPR = (RCC->CCIPR & ~RCC_CCIPR_FDCANSEL_Msk) | (2u << RCC_CCIPR_FDCANSEL_Pos); // PCLK1
```

### 2. INIT への入り方は段階を踏む

`CCCR` を一度に `INIT|CCE|TEST` にすると、TEST ビットが無視されることがあります。

```c
CCCR = INIT;            // 待つ
CCCR = INIT | CCE;      // 設定モード
/* NBTP・フィルタ設定 */
CCCR = INIT | CCE | TEST | MON;  // テスト + 監視モード
TEST |= LBCK;                     // 内部ループバック（TX ピンは駆動されない）
```

> `MON=0` + `LBCK=1` は**外部ループバック**で、TX が実際にピンから出ます。
> 起動時にバスへフレームを送ることになるので、実車では使わないこと。

### 3. メッセージ RAM は固定配置（設定レジスタが無い）

G4 の FDCAN には `SIDFC` / `RXF0C` / `RXESC` が**存在しません**。
（ST の SVD で確認済み。HAL も `TXBC` の TFQM しか触りません）

固定レイアウト（バイトオフセット、ベース `0x4000A400`）:

| 領域 | オフセット | サイズ |
|---|---|---|
| 標準フィルタ | 0x000 | 28 × 4B |
| 拡張フィルタ | 0x070 | 8 × 8B |
| RX FIFO0 | 0x0B0 | 3 × 72B |
| RX FIFO1 | 0x188 | 3 × 72B |
| TX イベント | 0x260 | 3 × 8B |
| TX FIFO/Q | 0x278 | 3 × 72B |

### 4. レジスタオフセットは H7 と違う

| レジスタ | G4 の正しい値 | H7 系の値（誤り） |
|---|---|---|
| RXF0S | **0x090** | 0x098 |
| RXF0A | **0x094** | 0x09C |
| HPMS | 0x088 | — |

ここを間違えると「送信はできるのに受信が 0 件」になります。

### 5. ビットレート（16MHz / 500kbps）

```
BRP=2, TSEG1=13, TSEG2=2, SJW=1  → 16MHz / 2 / 16tq = 500kbps
NBTP = (0<<25) | (1<<16) | (12<<8) | 1
```

## 自己テストの考え方

### 内部ループバック（`loop`）

`CCCR.MON=1` + `TEST.LBCK=1` の**内部ループバック**。
TX ピンは駆動されず、フレームはバスに送出されません。**配線にも依存しません。**

示せるのは「FDCAN の設定とビットタイミングが正しい」ことだけです。
接続の証明ではありません。

### 経路テスト（`wire`）

```c
PB9 を GPIO 出力にして dominant（Low）を 50µs 出す
  → トランシーバがバスを駆動
  → レシーバが dominant を返す
  → PB8 が Low になったか確認
```

これで **TX・RX・GND がつながり、トランシーバが動いている**ことを確かめます。
1 本でも抜けていれば RX が追従しません。

**ただし、+V（電源）の配線そのものは証明しません。** 実測では、+V を抜いた直後でも
TX からの回り込み（寄生給電）や残電荷で `wire 1` が出ることがありました。
`pwr 0` は「電源断（またはバスが dominant のまま）の疑い」を示します。`pwr 1` は電源ありの証明にはなりません（寄生給電でも 1 になります）。

**ただし、バスが静かだと確認できたときだけ実行します。**
直前の `can_bus_quiet()` で `MON` モードにして、次を確認します。

- `PSR.ACT` が idle（`01`）
- `CEL` が 0
- `REC` が増えない

満たさないときは **dominant を入れません**（動作中のバスを乱さないため）。

観測は「待ってから読む」を 32 回（推定 1.6 秒。直接の実測は未取得）。1 回でも崩れたら「静かでない」とし、結果は `wire 2`（未確認）にします。

テスト中は `CCCR.INIT=1` でコアを止め（自分の dominant をエラーとして数えない）、
終了後はバスが recessive に戻るのを待ってからモードを適用します。

周期実行はしません。実施するのは `wire test` を受けたときだけ（机上モードに限る）。

**実測 2026-12-03**（机上モード）:

| 状態 | 結果 |
|---|---|
| トランシーバ +V あり | `wire 1`（wiret 2） |
| +V を抜いた直後（残電荷/寄生給電の疑い。原因未確定） | まだ `wire 1`（wiret 2） |
| 完全に電源が切れた状態（`pwr 0`） | `wire 2`（未確認。前回の 1 は残らない） |
| +V を戻して再テスト | `wire 1` に復帰、ACK も復活 |

`pwr` が 0（RX が Low に張り付く）と `can_bus_quiet()` が「静かでない」と判断し、
**dominant を入れずに `wire 2`** になります。バスが忙しい場合と同じ結果ですが、
`pwr 0` なら電源断の疑いが強い、とまでは言えます（1 でも電源ありの証明にはなりません）。

起動時は `env vehicle` 固定なので、起動時のテストは行いません。

### 判定のラッチ

```
状態が変化
  ├ 14 tick（約 4.3 秒）以内の再変化 → 「結線異常」にラッチ
  └ それ以上経ってから → そのまま OK / NG

ラッチ中に 14 tick（約 4.3 秒）安定 → 解除
```

GND が浮くと結果がランダムに振れるため、単発の変化では異常としません。

## コードの場所

| 関数 | 役割 |
|---|---|
| `uart_init` / `uart_puts` | UART |
| `can_pins_init` | GPIO + FDCANSEL + ペリフェラルクロック |
| `can_init` | 通常モード初期化（500kbps） |
| `can_loopback` | 内部ループバック（TX→RX） |
| `can_wire_test` | 経路テスト（TX dominant → RX 確認） |
| `can_wire_recheck` | 経路テスト（要求時のみ）＋ラッチ。テスト中は INIT、終了後にモードを戻す |
| `can_rx_poll` | RX FIFO0 からフレームを取り出して UART に出す |

## 将来の拡張

- CAN 送信（今は受信のみ）
- フィルタ設定（特定 ID だけ受ける）
- 複数ボーレート対応（コマンドで切り替え）
