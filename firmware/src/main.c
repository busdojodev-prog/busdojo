/**
 * BusDojo firmware 0.2.1
 *
 * NUCLEO-G474RE / STM32G474RE
 *   USART2 (PA2 = TX, PA3 = RX, AF7) -> ST-Link VCP
 *   115200 8N1, HSI 16MHz (PLL なし)
 *   FDCAN1 (PB9 = TX, PB8 = RX, AF9) 500kbps
 *
 * ハートビート: "tick N fw 0.2.1 can 1 br 500000 bus X loop Y"
 *   can  = 1 : CAN 対応ファームとして設定完了
 *   bus  = 1 : INIT を抜けた（バスがアイドル＝トランシーバが生きている）
 *   loop = 1 : 内部ループバックで TX+RX が成立
 *
 * STM32G4 の FDCAN はメッセージ RAM が固定配置で、SIDFC / RXF0C 等の
 * 配置レジスタは存在しない（ST HAL の SRAMCAN_* 定数と同じ）。
 *   FLS 0x000 (28 x 4B) / FLE 0x070 (8 x 8B)
 *   RF0 0x0B0 (3 x 72B) / RF1 0x188 / TEF 0x260 / TFQ 0x278 (3 x 72B)
 */
#include <stdint.h>
#include <string.h>
#include "stm32g474xx.h"

#define FW_NAME    "BusDojo fw"
#define FW_VERSION "0.4.0"

#define FDCAN_BASE   0x40006400UL
#define FDCAN_REG(o) (*(volatile uint32_t *)(FDCAN_BASE + (o)))

#define FDCAN_TEST   0x010u
#define FDCAN_CCCR   0x018u
#define FDCAN_NBTP   0x01Cu
#define FDCAN_ECR    0x040u
#define FDCAN_PSR    0x044u
#define FDCAN_IR     0x050u
#define FDCAN_RXGFC  0x080u
#define FDCAN_RXF0S  0x090u
#define FDCAN_RXF0A  0x094u
#define FDCAN_TXFQS  0x0C4u
#define FDCAN_TXBRP  0x0C8u
#define FDCAN_TXBAR  0x0CCu
#define FDCAN_TXBTO  0x0D4u

/* FDCAN_PSR（RM0440 / cmsis: FDCAN_PSR_*）。
 * LEC[2:0] は「最後のエラーコード」。RM0440 ではアクセス種別が **RS（set on read）** で、
 * **読むと 7（No change = 受信していない）に戻る**。
 *
 * **大事**: LEC の値だけでは「新しいエラー」と「古い値が残っている」を区別できない。
 * 同じ種類（今回はフォーム）が続くときも、LEC は 2 のまま残りうる。
 * だから「新しいプロトコルエラーが起きた」は **FDCAN_IR の PEA/PED** で見る。 */
#define PSR_LEC_Pos   0u
#define PSR_LEC_Msk   (0x7u << PSR_LEC_Pos)
#define PSR_EP        (1u << 5)   /* Error Passive */
#define PSR_EW        (1u << 6)   /* Error Warning */
#define PSR_BO        (1u << 7)   /* Bus Off */

/* FDCAN_IR（RM0440 / cmsis: FDCAN_IR_*）。新しいプロトコルエラーで立つ。
 * **1 を書くと消える**（write 1 to clear）。読むだけでは消えない。 */
#define IR_PEA  (1u << 21)   /* Protocol Error in Arbitration Phase */
#define IR_PED  (1u << 22)   /* Protocol Error in Data Phase */

/* FDCAN_ECR（RM0440 / cmsis: FDCAN_ECR_*） */
#define ECR_TEC_Pos   0u
#define ECR_TEC_Msk   (0xFFu << ECR_TEC_Pos)
#define ECR_REC_Pos   8u
#define ECR_REC_Msk   (0x7Fu << ECR_REC_Pos)
/* CEL[23:16] = 前回読んでから起きたエラーの数（読むと 0 に戻る）。**これが本当の合計** */
#define ECR_CEL_Pos   16u
#define ECR_CEL_Msk   (0xFFu << ECR_CEL_Pos)

/* LEC の値（1..6）。7 = No change（読むと 7 に戻る）、0 = エラーなし（数えない） */
#define LEC_STUFF 1u
#define LEC_FORM  2u
#define LEC_ACK   3u
#define LEC_BIT1  4u
#define LEC_BIT0  5u
#define LEC_CRC   6u

#define CCCR_INIT  (1u << 0)
#define CCCR_CCE   (1u << 1)
#define CCCR_MON   (1u << 5)
#define CCCR_TEST  (1u << 7)
#define TEST_LBCK  (1u << 4)

#define FDCAN_RAM_BASE 0x4000A400UL
#define CAN_RAM ((volatile uint32_t *)FDCAN_RAM_BASE)

/* 固定配置（バイト） */
#define RF0_BYTES  0x0B0u
#define TFQ_BYTES  0x278u
#define RF0_WORD   (RF0_BYTES / 4u)
#define TFQ_WORD   (TFQ_BYTES / 4u)

static int can_bus_ok = 0;
static int can_wire_ok = 2; /* 未測定は「未確認」 */
static int loop_ok = 0;
static uint32_t can_rx_count = 0;

/* 0 = MON（監視のみ、ACK を返さない） / 1 = Normal（参加、ACK を返す）
 * 実車のバスに繋ぐ前提なので、既定は MON。`can join` で参加する。 */
static int can_participate = 0;

/* T7-2: エラーの **見本**（新しいエラーが起きたときの種類）。読むだけ。
 * PSR.LEC は読むと 7 に戻るが、**ループ 1 回に 1 つしか見えない**ので、
 * これは「数」ではなく「見本」。本当の合計は err_cel_total（ECR.CEL を足したもの）。
 * 送る・止める・ACK の動きは変えない。 */
static uint32_t err_stuff = 0;   /* LEC 1 */
static uint32_t err_form  = 0;   /* LEC 2 */
static uint32_t err_ack   = 0;   /* LEC 3 */
static uint32_t err_bit1  = 0;   /* LEC 4 */
static uint32_t err_bit0  = 0;   /* LEC 5 */
static uint32_t err_crc   = 0;   /* LEC 6 */
static uint32_t err_sample_ticks = 0; /* 見本を取った回数（新しいエラーを見た回） */
/* **合計**（ECR.CEL の累積）。エラーの数はこちら */
static uint32_t err_cel_total = 0;

/* 動作環境。ハートビートはこの名前をそのまま出す。
 *   monitor     監視のみ（旧 vehicle と同じ動き。起動時の既定）
 *   bench       机上（経路テスト可。CAN 送信はサーバーが許可する）
 *   vehicle-tx  実車で送信（can join できる。経路テストは禁止） */
enum { ENV_MONITOR = 0, ENV_BENCH = 1, ENV_VEHICLE_TX = 2 };
static int can_env = ENV_MONITOR;        /* 既定は monitor */
static const char *env_names[3] = { "monitor", "bench", "vehicle-tx" };

/* 経路テストの要求: 0 = なし / 1 = 起動時 / 2 = ユーザー操作 */
static volatile int wire_request = 0;

/* 最後に測った情報（いつ・どの契機で測ったかを出す） */
static uint32_t wire_tick = 0;
static volatile uint32_t g_tick = 0;      /* 現在の tick */
/* 未確認の理由: 0=なし 1=busy 2=lec 3=rec 4=rxlow 5=vehicle 6=init 7=unknown 8=untested
 * 5 は monitor / vehicle-tx（実車のバスに繋がっている前提で、経路テストをしない）で使う */
static volatile int wire_reason = 5; /* 起動時は monitor（未実施） */
static int wire_trigger = 0;

static void can_apply_mode(void);
static void can_emit_status(void);
static void can_put_mode(void);

/* FDCAN のコントローラ状態を 1 語で出す（サーバーは mode を見て参加を確かめる） */

static int can_wire_test(void);
static void uart_poll_command(void);
static void can_rx_poll(void);

/* n 回の nop 待ちの間、1024 回ごと（約 0.5 ms）に UART の命令と CAN の受信を拾う。
 * 0.4.0：受信もここで拾う（以前はループ 1 回 = 約 300 ms に 1 度だけで、
 * 受信 FIFO（3 フレーム）があふれて取りこぼしていた。ECU エミュレートで要求を落とさないため） */
static void delay_poll(volatile uint32_t n)
{
    while (n--) {
        if ((n & 0x3FFu) == 0u) {
            uart_poll_command();
            can_rx_poll();
        }
        __asm__ volatile("nop");
    }
}

static void delay_loop(volatile uint32_t n)
{
    while (n--) {
        __asm__ volatile("nop");
    }
}

static void uart_init(void)
{
    RCC->AHB2ENR  |= RCC_AHB2ENR_GPIOAEN;
    RCC->APB1ENR1 |= RCC_APB1ENR1_USART2EN;

    GPIOA->MODER &= ~((3u << (2 * 2)) | (3u << (3 * 2)));
    GPIOA->MODER |=  ((2u << (2 * 2)) | (2u << (3 * 2)));
    GPIOA->AFR[0] &= ~((0xFu << (2 * 4)) | (0xFu << (3 * 4)));
    GPIOA->AFR[0] |=  ((7u  << (2 * 4)) | (7u  << (3 * 4)));
    GPIOA->OSPEEDR |= (3u << (2 * 2)) | (3u << (3 * 2));
    GPIOA->PUPDR   &= ~((3u << (2 * 2)) | (3u << (3 * 2)));

    USART2->BRR = (uint16_t)((16000000u + (115200u / 2u)) / 115200u);
    USART2->CR1 = USART_CR1_TE | USART_CR1_RE | USART_CR1_UE | USART_CR1_RXNEIE;
    NVIC_EnableIRQ(USART2_IRQn);
}

static void uart_putc(char c)
{
    while ((USART2->ISR & USART_ISR_TXE_TXFNF) == 0) {
        /* wait */
    }
    USART2->TDR = (uint8_t)c;
}

static void uart_puts(const char *s)
{
    while (*s) {
        uart_putc(*s++);
    }
}

static void uart_put_u32(uint32_t v)
{
    char buf[11];
    int i = 10;
    buf[10] = '\0';
    if (v == 0) {
        uart_putc('0');
        return;
    }
    while (v > 0 && i > 0) {
        buf[--i] = (char)('0' + (v % 10u));
        v /= 10u;
    }
    uart_puts(&buf[i]);
}

static void uart_put_byte_hex(uint32_t v)
{
    const char *hex = "0123456789abcdef";
    uart_putc(hex[(v >> 4) & 0xFu]);
    uart_putc(hex[v & 0xFu]);
}

static void uart_put_hex(uint32_t v)
{
    const char *hex = "0123456789abcdef";
    uart_puts("0x");
    for (int i = 28; i >= 0; i -= 4) {
        uart_putc(hex[(v >> i) & 0xFu]);
    }
}

/* T7-4（0.3.5）: FDCAN のクロック源。
 *   0 = HSI（内蔵 16 MHz。0.3.4 まで）  1 = HSE（X3 の 24 MHz 水晶）
 *
 * HSE を試すのは**時間制限つき**（HSERDY が立たなければ、すぐ HSI に戻す）。
 * 立たないボード・水晶の無いボードでも、今までどおり動く。
 * **USART とシステムのクロックは変えない**（HSI のまま。FDCAN だけ HSE を見る）。 */
static int can_clk_hse = 0;

#define HSE_WAIT_LOOPS 200000u   /* 約 20 ms ぶん。立たなければ諦める */

static int can_try_hse(void)
{
    /* HSE を入れる（バイパスは使わない。水晶をそのまま発振させる） */
    RCC->CR &= ~RCC_CR_HSEBYP;
    RCC->CR |= RCC_CR_HSEON;
    for (uint32_t i = 0; i < HSE_WAIT_LOOPS; i++) {
        if (RCC->CR & RCC_CR_HSERDY) {
            return 1;
        }
    }
    /* 立たなかった：HSE を切り、HSI のままにする */
    RCC->CR &= ~RCC_CR_HSEON;
    return 0;
}

static void can_pins_init(void)
{
    RCC->AHB2ENR |= RCC_AHB2ENR_GPIOBEN;
    /* FDCANSEL: 0 = HSE / 2 = PCLK1(HSI)。HSE が立ったときだけ 0 にする */
    if (can_clk_hse) {
        RCC->CCIPR = (RCC->CCIPR & ~RCC_CCIPR_FDCANSEL_Msk) | (0u << RCC_CCIPR_FDCANSEL_Pos);
    } else {
        RCC->CCIPR = (RCC->CCIPR & ~RCC_CCIPR_FDCANSEL_Msk) | (2u << RCC_CCIPR_FDCANSEL_Pos);
    }
    RCC->APB1ENR1 |= RCC_APB1ENR1_FDCANEN;

    GPIOB->MODER &= ~((3u << (8 * 2)) | (3u << (9 * 2)));
    GPIOB->MODER |=  ((2u << (8 * 2)) | (2u << (9 * 2)));
    GPIOB->AFR[1] &= ~((0xFu << 0) | (0xFu << 4));
    GPIOB->AFR[1] |=  ((9u  << 0) | (9u  << 4));
    GPIOB->OSPEEDR |= (3u << (8 * 2)) | (3u << (9 * 2));
    /* PB8(RX) はプルダウン。トランシーバの電源が抜けると RX が dominant になり、
       バスがアイドルでないことが検知できる（電源が入っていれば出力で駆動される）。
       注意: **PB8 は STM32G474 の BOOT0 と兼用**（BOOT0 の機能が PB8 に割り当てられている）。
       PB8 を外から High（3V3 など）に固定したままリセットすると、内蔵のブートローダーで
       立ち上がるおそれがある。**配線を変えている間は、リセットと USB の抜き差しをしない**。
       経路テスト（can_wire_test）でも PB8/PB9 を一時的に GPIO にするので、
       PB8 に 3V3 を直結したままテストしないこと。 */
    GPIOB->PUPDR &= ~((3u << (8 * 2)) | (3u << (9 * 2)));
    GPIOB->PUPDR |=  (2u << (8 * 2));
}

static void can_bitrate(void)
{
    /* T7-3（0.3.4）: ずれに強いビットの取り方に変えた。
     *
     *   分周 1（NBRP=0）・1 ビット 32 tq・サンプルポイント 28/32 = 87.5%
     *   16 MHz / 1 / 32 = 500 kbps（速度と読み取りの位置は 0.3.3 と同じ）
     *
     * NBTP の並び（RM0440。cmsis の FDCAN_NBTP_* と同じ）:
     *   NSJW[31:25]  NBRP[24:16]  NTSEG1[15:8]  NTSEG2[6:0]
     *   どれも「値 + 1」で効く。
     *     NSJW   = 3 → SJW   4 tq
     *     NBRP   = 0 → 分周  1
     *     NTSEG1 = 26 → TSEG1 27 tq
     *     NTSEG2 = 3 → TSEG2  4 tq
     *   1 ビット = 1(SYNC) + 27 + 4 = 32 tq、サンプルポイント = 28/32 = 87.5%
     *
     * 許せるずれ（SJW 4 tq / 1 ビット 32 tq）は、位相の片側で 4/32 = 12.5% だが、
     * 送信側と受信側の両方がずれるので、実用の目安は **約 0.5%**（0.3.3 は SJW 1 tq / 16 tq で約 0.3%）。
     * なお 0.3.6 以降は HSE（水晶）で動いたときこの値ではなく下の 48 tq 側を使う。
     */
    if (can_clk_hse) {
        /* HSE 24 MHz / 1 / 48 tq = 500 kbps、サンプルポイント 42/48 = 87.5%
         *
         *   NSJW   = 5 → SJW   6 tq
         *   NBRP   = 0 → 分周  1
         *   NTSEG1 = 40 → TSEG1 41 tq
         *   NTSEG2 = 5  → TSEG2  6 tq
         *
         *   1 ビット = 1(SYNC) + 41 + 6 = 48 tq
         *   24 MHz / 1 / 48 = 500 kbps、サンプルポイント (1+41)/48 = 42/48 = 87.5%
         *   水晶（X3 24 MHz）の誤差は 0.01% 以下なので、SJW 6 tq で十分もつ */
        FDCAN_REG(FDCAN_NBTP) = (5u << 25) | (0u << 16) | (40u << 8) | (5u << 0);
    } else {
        FDCAN_REG(FDCAN_NBTP) = (3u << 25) | (0u << 16) | (26u << 8) | (3u << 0);
    }
}

/* 通常モード。戻り値は常に 1。can_bus_ok が「バスがアイドルか」。 */
static int can_init(uint32_t bitrate)
{
    (void)bitrate;
    can_pins_init();

    FDCAN_REG(FDCAN_CCCR) = CCCR_INIT;
    delay_loop(2000);
    FDCAN_REG(FDCAN_CCCR) = CCCR_INIT | CCCR_CCE;
    delay_loop(2000);
    can_bitrate();
    FDCAN_REG(FDCAN_RXGFC) = 0u; /* 非一致フレームは FIFO0 へ */

    FDCAN_REG(FDCAN_CCCR) = 0u;
    delay_loop(50000);

    can_bus_ok = ((FDCAN_REG(FDCAN_CCCR) & CCCR_INIT) == 0u) ? 1 : 0;
    return 1;
}

static void can_poll(void)
{
    if (!can_bus_ok && (FDCAN_REG(FDCAN_CCCR) & CCCR_INIT) == 0u) {
        can_bus_ok = 1;
    }
}

/* T7-2: エラーの合計と見本を読む（読むだけ）。
 *
 * **合計**は FDCAN_ECR の CEL[23:16]。前回読んでから起きたエラーの数で、**読むと 0 に戻る**。
 * このループは約 300 ms に 1 回なので、PSR.LEC（最後のエラー 1 つ）だけでは取りこぼす。
 * CEL を足していけば、その間のエラーを 1 件も落とさない。
 *
 * **種類別は「見本」**。LEC はその回の最後のエラー 1 つしか分からないので、
 * `es`〜`ec` は「数」ではなく「どの種類が最後に起きたか」の見本（合計とは別物）。
 * 名前・画面・docs でも見本として扱う。
 *
 * 戻り: 読んだ PSR の値。CAN が動いていなければ 0。 */
static uint32_t can_poll_errors(void)
{
    if (!can_bus_ok) {
        return 0u;
    }
    uint32_t ecr = FDCAN_REG(FDCAN_ECR);
    uint32_t cel = (ecr & ECR_CEL_Msk) >> ECR_CEL_Pos;
    err_cel_total += cel;   /* 読むと 0 に戻るので、足して積む */

    uint32_t psr = FDCAN_REG(FDCAN_PSR);

    /* **新しいプロトコルエラーが起きたか**は、IR の PEA/PED で見る。
     * LEC は「最後のエラーコード」で、読むと 7（No change）に戻るが、
     * 同じ種類が続くときは古い値が残るので、LEC だけでは新旧を区別できない。
     * PEA/PED は「新しいプロトコルエラーで立つ」ので、これが立っていたときだけ数え、
     * そのあと **1 を書いて消す**（読むだけでは消えない）。 */
    uint32_t ir = FDCAN_REG(FDCAN_IR);
    if ((ir & (IR_PEA | IR_PED)) == 0u) {
        return psr;   /* 新しいプロトコルエラーは起きていない */
    }
    FDCAN_REG(FDCAN_IR) = (IR_PEA | IR_PED);   /* write 1 to clear */

    uint32_t lec = (psr & PSR_LEC_Msk) >> PSR_LEC_Pos;
    switch (lec) {
    case LEC_STUFF: err_stuff++; break;
    case LEC_FORM:  err_form++;  break;
    case LEC_ACK:   err_ack++;   break;
    case LEC_BIT1:  err_bit1++;  break;
    case LEC_BIT0:  err_bit0++;  break;
    case LEC_CRC:   err_crc++;   break;
    default: break; /* 7 = No change（受信していない）/ 0 = エラーなし。どちらも見本にしない */
    }
    if (lec >= LEC_STUFF && lec <= LEC_CRC) {
        err_sample_ticks++;
    }
    return psr;
}

/* 受信フレームを UART に出す（1 秒周期のループから呼ぶ） */
static void can_rx_poll(void)
{
    for (int guard = 0; guard < 8; guard++) {
        uint32_t st = FDCAN_REG(FDCAN_RXF0S);
        if ((st & 0x7Fu) == 0u) {
            return;
        }
        uint32_t idx = (st >> 8) & 0x7u;
        volatile uint32_t *rx = (volatile uint32_t *)&CAN_RAM[RF0_WORD + idx * 18u];
        uint32_t r0 = rx[0];
        uint32_t r1 = rx[1];
        uint32_t id = (r0 >> 18) & 0x7FFu;
        uint32_t dlc = (r1 >> 16) & 0xFu;
        if (dlc > 8u) {
            dlc = 8u;
        }

        uart_puts("can rx ");
        uart_put_hex(id);
        uart_puts(" ");
        uart_put_u32(dlc);
        for (uint32_t i = 0; i < dlc; i++) {
            uart_puts(" ");
            uart_put_byte_hex((rx[2 + i / 4] >> ((i % 4) * 8)) & 0xFFu);
        }
        uart_puts("\r\n");

        can_rx_count++;
        FDCAN_REG(FDCAN_RXF0A) = idx;
    }
}

/* 内部ループバックで 1 フレーム送受信。
 * MON=1 + LBCK=1 で内部ループバック。TX ピンは駆動されずバスに出ない。
 * （MON=0 + LBCK=1 は外部ループバックで、TX が実際にバスへ出てしまう）
 * 戻り値: bit0 = INIT 解除, bit1 = 送信完了, bit2 = 受信できた */
static int can_loopback(uint32_t *out_id, uint32_t *out_data)
{
    int result = 0;

    can_pins_init();

    FDCAN_REG(FDCAN_CCCR) = CCCR_INIT;
    delay_loop(2000);
    FDCAN_REG(FDCAN_CCCR) = CCCR_INIT | CCCR_CCE;
    delay_loop(2000);
    can_bitrate();
    FDCAN_REG(FDCAN_RXGFC) = 0u;

    FDCAN_REG(FDCAN_CCCR) = CCCR_INIT | CCCR_CCE | CCCR_TEST | CCCR_MON;
    delay_loop(2000);
    FDCAN_REG(FDCAN_TEST) |= TEST_LBCK;
    delay_loop(2000);

    FDCAN_REG(FDCAN_CCCR) = CCCR_TEST | CCCR_MON;
    delay_loop(50000);
    if (FDCAN_REG(FDCAN_CCCR) & CCCR_INIT) {
        return result;
    }
    result |= 1;

    /* TX 要素（TFQ 先頭）= 標準 ID 0x123 / DLC 8 / データ 11223344 55667788 */
    volatile uint32_t *tx = (volatile uint32_t *)&CAN_RAM[TFQ_WORD];
    tx[0] = (0x123u << 18);
    tx[1] = (8u << 16);
    tx[2] = 0x11223344u;
    tx[3] = 0x55667788u;

    FDCAN_REG(FDCAN_TXBAR) = 1u;
    uint32_t txbto = 0;
    for (uint32_t i = 0; i < 400000u; i++) {
        txbto = FDCAN_REG(FDCAN_TXBTO);
        if (txbto & 1u) {
            break;
        }
    }
    if (txbto & 1u) {
        result |= 2;
    }

    if ((FDCAN_REG(FDCAN_RXF0S) & 0x7Fu) != 0u) {
        volatile uint32_t *rx = (volatile uint32_t *)&CAN_RAM[RF0_WORD];
        if (out_id) {
            *out_id = (rx[0] >> 18) & 0x7FFu;
        }
        if (out_data) {
            *out_data = rx[2];
        }
        FDCAN_REG(FDCAN_RXF0A) = 0u;
        result |= 4;
    }

    return result;
}


/* TX を一瞬 dominant にして RX が追従するかを見る。
 * PB9 -> トランシーバ -> バス -> レシーバ -> PB8 の一周が閉じているかの検査。
 * TX・RX・GND の経路が閉じていなければ 0 を返す。
 * +V の配線は証明しない（+V を抜いた直後でも 1 を返すことを実測）。 */
static int can_wire_test(void)
{
    uint32_t moder = GPIOB->MODER;
    uint32_t pupdr = GPIOB->PUPDR;

    /* MODER を出力に切り替える前に ODR を recessive にしておく（切替の瞬間の glitch 防止） */
    GPIOB->BSRR = (1u << 9);

    /* PB8 = input (pull-down), PB9 = output */
    GPIOB->MODER = (GPIOB->MODER & ~((3u << (8 * 2)) | (3u << (9 * 2)))) | (1u << (9 * 2));
    GPIOB->PUPDR = (GPIOB->PUPDR & ~(3u << (8 * 2))) | (2u << (8 * 2));

    delay_loop(400);
    int idle_hi = ((GPIOB->IDR >> 8) & 1u) ? 1 : 0;

    GPIOB->BSRR = (1u << (9 + 16));   /* dominant */
    delay_loop(800);
    int dom_lo = (((GPIOB->IDR >> 8) & 1u) == 0u) ? 1 : 0;

    GPIOB->BSRR = (1u << 9);          /* release */
    delay_loop(400);

    /* バスが recessive に戻るのを待つ。
     * dominant のまま INIT を抜けると、起始ビットと誤認されて REC が上がる。 */
    for (int i = 0; i < 500; i++) {
        if (((GPIOB->IDR >> 8) & 1u) != 0u) break;
        delay_loop(1000);
    }
    delay_loop(400);

    GPIOB->MODER = moder;
    GPIOB->PUPDR = pupdr;

    return (idle_hi && dom_lo) ? 1 : 0;
}

/* 経路テスト（要求時のみ）。判定は即時。
 * 短時間（14 tick 以内）に ON/OFF が再変化したら「結線異常」にラッチし、
 * 同じ状態が 14 tick（約 4.3 秒）続いたら解除する。 */
static int wire_last = -1;
static uint32_t wire_last_change = 0;
static int wire_fault = 0;
static uint32_t wire_changes[8]; /* 変化時刻（tick+1、0 は空） */
static int wire_nchanges = 0;
#define WIRE_UNKNOWN 2      /* 未確認（静かでない/判定できない） */
#define WIRE_STABLE_TICKS 14u   /* 14 tick = 約 4.3 秒（tick 0.304 秒） */
#define WIRE_FAULT_COUNT  4     /* 14 tick（約 4.3 秒）以内に 4 回以上で異常 */

/* FDCAN_PSR / FDCAN_ECR のフィールド（RM0440 FDCAN 章）
 *   PSR: LEC[2:0] ACT[4:3] EP[5] EW[6] BO[7]
 *        ACT: 00=Synchronizing 01=Idle 10=Receiver 11=Transmitter
 *   ECR: TEC[7:0] REC[14:8] RP[15] CEL[23:16]
 */
#define PSR_ACT(psr)   (((psr) >> 3) & 0x3u)
#define PSR_ACT_IDLE   1u
#define ECR_REC(ecr)   (((ecr) >> 8) & 0x7Fu)
#define ECR_CEL(ecr)   (((ecr) >> 16) & 0xFFu)

/* MON（監視専用）モードでバスが静かか確認する。
 * 「静かだ」と証明できないときは dominant を入れない（動作中のバスを乱さない）。 */
static int can_bus_quiet(void)
{
    wire_reason = 0;
    /* MON は INIT=1 かつ CCE=1 のときだけ立てられる → 2 段階で書く */
    FDCAN_REG(FDCAN_CCCR) = CCCR_INIT | CCCR_CCE;
    delay_loop(2000);
    can_bitrate();
    FDCAN_REG(FDCAN_CCCR) = CCCR_INIT | CCCR_CCE | CCCR_MON;
    delay_loop(2000);
    FDCAN_REG(FDCAN_CCCR) = CCCR_MON;
    delay_loop(4000);

    if (FDCAN_REG(FDCAN_CCCR) & CCCR_INIT) {
        wire_reason = 6; /* init */
        return 0;
    }
    if ((FDCAN_REG(FDCAN_CCCR) & CCCR_MON) == 0u) {
        wire_reason = 6; /* init（MON が立たない） */
        return 0;
    }

    /* 窓の中で何度も見る（フレームの合間を「静か」と誤認しないため。実時間は未計測）
     * 待ってから見る順番にする（最後の観測と dominant の間を空けない） */
    /* RX が「ずっと Low」かを先に確かめる（通信中の dominant 1 回で誤判定しない） */
    int low_streak = 0;
    for (int i = 0; i < 8; i++) {
        delay_loop(100000);
        if (((GPIOB->IDR >> 8) & 1u) == 0u) {
            low_streak++;
        } else {
            break;
        }
    }
    if (low_streak == 8) {
        wire_reason = 4; /* rxlow */
        return 0;
    }

    uint32_t rec_last = ECR_REC(FDCAN_REG(FDCAN_ECR));
    uint32_t f0_last = FDCAN_REG(FDCAN_RXF0S) & 0x7Fu;
    for (int i = 0; i < 32; i++) {
        delay_loop(100000);

        uint32_t psr = FDCAN_REG(FDCAN_PSR);
        uint32_t ecr = FDCAN_REG(FDCAN_ECR);

        /* 窓の間にフレームが届いたら「静かでない」
         * （ACT のサンプリングだけでは数百 µs のフレームを取り逃す） */
        uint32_t f0 = FDCAN_REG(FDCAN_RXF0S) & 0x7Fu;
        if (f0 != f0_last) {
            wire_reason = 1; /* busy */
            return 0;
        }
        if (PSR_ACT(psr) != PSR_ACT_IDLE) { wire_reason = 1; return 0; }
        if (ECR_CEL(ecr) != 0u) { wire_reason = 2; return 0; }

        uint32_t rec = ECR_REC(ecr);
        if (rec > rec_last) { wire_reason = 3; return 0; }
        rec_last = rec;
    }
    return 1; /* MON のまま返す（呼び出し側がテスト後に戻す） */
}

/* モードを適用する（Participate なら Normal、でなければ MON） */
static void can_apply_mode(void)
{
    if (can_participate) {
        FDCAN_REG(FDCAN_CCCR) = 0u; /* Normal */
        delay_loop(4000);
        can_bus_ok = ((FDCAN_REG(FDCAN_CCCR) & CCCR_INIT) == 0u) ? 1 : 0;
    } else {
        /* MON は INIT=1 かつ CCE=1 のときだけ立てられる */
        FDCAN_REG(FDCAN_CCCR) = CCCR_INIT | CCCR_CCE;
        delay_loop(2000);
        can_bitrate();
        FDCAN_REG(FDCAN_CCCR) = CCCR_INIT | CCCR_CCE | CCCR_MON;
        delay_loop(2000);
        FDCAN_REG(FDCAN_CCCR) = CCCR_MON;
        delay_loop(4000);
        can_bus_ok = (((FDCAN_REG(FDCAN_CCCR) & CCCR_INIT) == 0u) &&
                      ((FDCAN_REG(FDCAN_CCCR) & CCCR_MON) != 0u)) ? 1 : 0;
    }
    can_pins_init(); /* GPIO から AF に戻す */
}

static void can_put_mode(void)
{
    uint32_t cccr = FDCAN_REG(FDCAN_CCCR);
    if (cccr & CCCR_INIT) {
        uart_puts("init");
    } else if (cccr & CCCR_MON) {
        uart_puts("mon");
    } else {
        uart_puts("normal");
    }
}

/* 受信した 1 行を解釈する（`can join` / `can leave`） */
/* UART 受信は割り込みでリングバッファに入れる（バースト取りこぼし防止） */
#define RX_RING 256 /* can send が続けて来てもあふれないように（0.4.0 で 64 → 256） */
static volatile char rx_ring[RX_RING];
static volatile unsigned int rx_head = 0;
static volatile unsigned int rx_tail = 0;

void USART2_IRQHandler(void)
{
    uint32_t isr = USART2->ISR;
    if ((isr & USART_ISR_ORE) != 0u) {
        USART2->ICR = USART_ICR_ORECF;
    }
    if ((isr & USART_ISR_RXNE_RXFNE) != 0u) {
        char c = (char)(USART2->RDR & 0xFFu);
        unsigned int next = (rx_head + 1u) % RX_RING;
        if (next != rx_tail) {
            rx_ring[rx_head] = c;
            rx_head = next;
        }
    }
}

static void can_set_env(int env)
{
    /* monitor と vehicle-tx は「実車のバスに繋がっている」前提。経路テストはしないし、ACK も返さない */
    can_env = env;
    wire_request = 0;
    can_wire_ok = WIRE_UNKNOWN;
    wire_trigger = 0;
    wire_tick = g_tick;
    if (env == ENV_BENCH) {
        wire_reason = 8; /* untested: 机上だがまだ測っていない */
    } else {
        wire_reason = 5; /* vehicle: 実車扱いで未実施 */
        can_participate = 0;
        can_apply_mode();
    }
}

/* 16 進の 1 文字。16 進でなければ -1 */
static int hex_digit(char c)
{
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

/* 空白を飛ばして 16 進を 1 つ読む（最大 maxd 桁）。読めた桁数を返す */
static int read_hex(const char **pp, uint32_t *out, int maxd)
{
    const char *p = *pp;
    while (*p == ' ') p++;
    uint32_t v = 0;
    int d = 0;
    while (d < maxd && hex_digit(*p) >= 0) {
        v = (v << 4) | (uint32_t)hex_digit(*p);
        p++;
        d++;
    }
    if (d > 0 && hex_digit(*p) >= 0) return -1; /* 桁が多すぎる */
    *pp = p;
    *out = v;
    return d;
}

/* `can send <ID> [<byte> ...]`（0.4.0）
 * 例: can send 7E8 02 41 0C 1A F8 00 00 00
 * ID は標準 ID（16 進、0x7FF まで）、データは 16 進で 0〜8 バイト。
 * 送れるのは bench / vehicle-tx で、参加（can join。Normal モード）しているときだけ。
 * 成功しても何も出さない（速く続けて送るため）。失敗は err: を出す */
static void can_send_command(const char *args)
{
    if (can_env == ENV_MONITOR) { uart_puts("err: send: monitor mode\r\n"); return; }
    if (!can_participate || (FDCAN_REG(FDCAN_CCCR) & (CCCR_INIT | CCCR_MON))) {
        uart_puts("err: send: not joined\r\n");
        return;
    }
    const char *p = args;
    uint32_t id = 0;
    if (read_hex(&p, &id, 3) <= 0 || id > 0x7FFu) { uart_puts("err: send: bad id\r\n"); return; }
    uint8_t data[8];
    uint32_t dlc = 0;
    for (;;) {
        while (*p == ' ') p++;
        if (*p == '\0') break;
        uint32_t b = 0;
        if (dlc >= 8u || read_hex(&p, &b, 2) <= 0) { uart_puts("err: send: bad data\r\n"); return; }
        data[dlc++] = (uint8_t)b;
    }
    uint32_t fqs = FDCAN_REG(FDCAN_TXFQS);
    if (fqs & (1u << 21)) { uart_puts("err: send: tx full\r\n"); return; } /* TFQF */
    uint32_t pi = (fqs >> 16) & 0x3u; /* TFQPI */
    volatile uint32_t *tx = (volatile uint32_t *)&CAN_RAM[TFQ_WORD + pi * 18u];
    uint32_t w[2] = { 0u, 0u };
    for (uint32_t i = 0; i < dlc; i++) {
        w[i / 4u] |= (uint32_t)data[i] << ((i % 4u) * 8u);
    }
    tx[0] = (id << 18);
    tx[1] = (dlc << 16);
    tx[2] = w[0];
    tx[3] = w[1];
    FDCAN_REG(FDCAN_TXBAR) = 1u << pi;
}

static void can_handle_command(const char *line)
{
    if (strncmp(line, "can send ", 9) == 0) {
        can_send_command(line + 9); /* 速く続けて送るので cmd: は返さない */
        return;
    }
    uart_puts("cmd: ");
    uart_puts(line);
    uart_puts("\r\n");
    if (strcmp(line, "can join") == 0) {
        if (can_env == ENV_MONITOR) {
            uart_puts("err: monitor mode\r\n");
        } else {
            can_participate = 1;
            can_apply_mode();
        }
    } else if (strcmp(line, "can leave") == 0) {
        can_participate = 0;
        can_apply_mode();
    } else if (strcmp(line, "env monitor") == 0) {
        can_set_env(ENV_MONITOR);
    } else if (strcmp(line, "env vehicle") == 0) {
        /* 古い名前。env monitor と同じ扱いにする（古い画面からの操作で壊れないように） */
        can_set_env(ENV_MONITOR);
    } else if (strcmp(line, "env bench") == 0) {
        can_set_env(ENV_BENCH);
    } else if (strcmp(line, "env vehicle-tx") == 0) {
        can_set_env(ENV_VEHICLE_TX);
    } else if (strcmp(line, "wire test") == 0) {
        if (can_env == ENV_BENCH) {
            wire_request = 2;
        } else if (can_env == ENV_VEHICLE_TX) {
            /* 実車のバスに GPIO の dominant は入れない（バス妨害） */
            uart_puts("err: vehicle-tx mode\r\n");
            can_wire_ok = WIRE_UNKNOWN;
            wire_reason = 5;
            wire_trigger = 0;
            wire_tick = g_tick;
        } else {
            uart_puts("err: monitor mode\r\n");
            can_wire_ok = WIRE_UNKNOWN;
            wire_reason = 5;
            wire_trigger = 0;
            wire_tick = g_tick;
        }
    }
}

/* UART の受信をポーリングする（非ブロック） */
static char cmd_buf[64];
static int cmd_len = 0;

static void uart_poll_command(void)
{
    for (int guard = 0; guard < 128; guard++) {
        if (rx_tail == rx_head) {
            break;
        }
        char c = rx_ring[rx_tail];
        rx_tail = (rx_tail + 1u) % RX_RING;
        if (c == '\r' || c == '\n') {
            cmd_buf[cmd_len] = '\0';
            if (cmd_len > 0) {
                can_handle_command(cmd_buf);
            }
            cmd_len = 0;
        } else if (cmd_len < (int)sizeof(cmd_buf) - 1) {
            cmd_buf[cmd_len++] = c;
        }
    }
}


/* どの経路で抜けても、ここで一度だけモードを揃える */
static void can_restore_normal(void)
{
    can_apply_mode();
}

static void can_wire_recheck(uint32_t tickn, int trigger)
{
    /* bench 以外では絶対に dominant を出さない（二重の防御。monitor・vehicle-tx とも実車のバス扱い） */
    if (can_env != ENV_BENCH) {
        wire_request = 0;
        can_wire_ok = WIRE_UNKNOWN;
        wire_trigger = 0;
        wire_reason = 5; /* vehicle */
        return; /* 測っていないので wire_tick は更新しない */
    }

    /* 静かだと証明できないときは dominant を入れない。wire は「未確認(2)」にする */
    if (!can_bus_quiet()) {
        can_wire_ok = WIRE_UNKNOWN;
        wire_trigger = trigger; /* 操作はしたが未確認、として記録 */
        wire_tick = tickn;
        if (wire_reason == 0) {
            wire_reason = 7; /* unknown */
        }
        can_restore_normal();
        return;
    }

    /* MON のまま、最後の観測の直後にテストする。
     * ただしテスト中はコアを INIT で止める（自分が dominant を出した分を
     * エラーとして数え、REC がバスオフまで上がってしまうため）。 */
    FDCAN_REG(FDCAN_CCCR) = CCCR_INIT | CCCR_CCE;
    delay_loop(1000);
    int r = can_wire_test();
    can_wire_ok = r;
    wire_reason = 0;
    wire_trigger = trigger; /* 1=起動 / 2=操作 */
    wire_tick = tickn;
    can_restore_normal();

    if (wire_last < 0) {
        /* 起動直後は変化とみなさない */
        wire_last = r;
        wire_last_change = tickn;
    } else if (r != wire_last) {
        /* 変化時刻を記録（古いものを後ろへ） */
        for (int i = 7; i > 0; i--) {
            wire_changes[i] = wire_changes[i - 1];
        }
        wire_changes[0] = tickn + 1u;
        if (wire_nchanges < 8) {
            wire_nchanges++;
        }

        int cnt = 0;
        for (int i = 0; i < wire_nchanges; i++) {
            if ((tickn + 1u - wire_changes[i]) < WIRE_STABLE_TICKS) {
                cnt++;
            }
        }
        if (cnt >= WIRE_FAULT_COUNT) {
            wire_fault = 1;
        }

        wire_last = r;
        wire_last_change = tickn;
    } else if (wire_fault && (tickn - wire_last_change) >= WIRE_STABLE_TICKS) {
        wire_fault = 0; /* 14 tick 安定したので解除 */
        wire_nchanges = 0;
    }

}

int main(void)
{
    uart_init();

    uart_puts("\r\n");
    uart_puts("=== " FW_NAME " " FW_VERSION " ===\r\n");
    uart_puts("board  : NUCLEO-G474RE (STM32G474RE)\r\n");
    uart_puts("--------------------------------\r\n");

    uint32_t rx_id = 0;
    uint32_t rx_data = 0;
    int lp = can_loopback(&rx_id, &rx_data);
    loop_ok = (lp & 4) ? 1 : 0;

    uart_puts("loop   : ");
    uart_puts((lp & 4) ? "TX+RX ok" : ((lp & 2) ? "TX only" : "failed"));
    uart_puts("  id=");
    uart_put_hex(rx_id);
    uart_puts(" data=");
    uart_put_hex(rx_data);
    uart_puts("\r\n");

    /* T7-4（0.3.5）: まず HSE（X3 24 MHz）を試す。立たなければ HSI のまま（今までどおり） */
    can_clk_hse = can_try_hse();
    int can_ok = can_init(500000);
    can_apply_mode(); /* 既定は MON（ACK を返さない） */
    /* 起動時は env=vehicle 固定なので、経路テストは実行しない
     * env を不揮発にしたら、ここで bench のときだけ wire_request = 1 にする。 */
    uart_puts("can    : ");
    uart_puts(can_ok ? "500kbps (FDCAN1 PB9/PB8)" : "init failed");
    uart_puts(can_bus_ok ? "  bus: idle" : "  bus: waiting");
    uart_puts(can_clk_hse ? "  clk: HSE 24MHz" : "  clk: HSI 16MHz");
    uart_puts("\r\n");
    uart_puts("--------------------------------\r\n");

    /* 経路テストはループ内の can_wire_recheck() に一本化（起動時は触らない） */
    uint32_t n = 0;
    for (;;) {
        g_tick = n;
        uart_poll_command();
        can_rx_poll();
        /* T7: エラーの種類を数える（LEC は読むと消えるので、毎回・1 回だけ読む） */
        (void)can_poll_errors();
        if (wire_request != 0) {
            int trigger = wire_request;
            wire_request = 0;
            can_wire_recheck(n, trigger);
        }

        uint32_t pb8_hi = 0;
        for (int k = 0; k < 32; k++) {
            if ((GPIOB->IDR >> 8) & 1u) {
                pb8_hi = 1;
                break;
            }
        }

        uart_puts("tick ");
        uart_put_u32(n);
        uart_puts(" pwr ");
        uart_put_u32(pb8_hi);
        uart_puts(" wire ");
        uart_put_u32((uint32_t)can_wire_ok);
        uart_puts(" wirer ");
        uart_put_u32((uint32_t)wire_reason);
        uart_puts(" wiret ");
        uart_put_u32((uint32_t)wire_trigger);
        uart_puts(" wireage ");
        uart_put_u32((uint32_t)(n - wire_tick));
        uart_puts(" flap ");
        uart_put_u32((uint32_t)wire_fault);
        /* T7-5（0.3.7）: ここで毎 tick `pb8_raw()` を呼んでいた（PB8 の MODER を
         * AF → 入力 → AF と切り替える）。それが CAN の受信を乱していた。
         * `raw` の項目も出さない（サーバー・画面・MCP は使っていない）。
         *
         * **2026-12-12 の測定で確定**（0.3.7 を書き込んで、同じ配線・同じ手順で測った）:
         *   - エラーフレーム: 0.3.6 で 457〜508 本（63%）→ **1 本（0.1%）**
         *     （その 1 本は開始直後に USB-CAN が「パッシブのまま」と知らせたもの）
         *   - NUCLEO のエラー合計: +272〜+311 → **0**（TEC・REC も 0）
         *   - 送っていないとき（monitor）: `en` が 200 tick で **0**（0.3.6 は +190〜+209）
         *   - 送った 756 / 完了 756、`rxCount` 728〜756
         * クロック・終端・GND・配線・トランシーバーは、それぞれ測って除外した。 */
        uart_puts(" tx ");
        uart_put_u32((uint32_t)((GPIOB->IDR >> 9) & 1u));
        /* env と mode は毎回出す（T2 追加）。20 tick に 1 回だけだと、サーバーが
         * env を最大 6 秒古く見て、bench → monitor の直後に送ってしまう。 */
        uart_puts(" env ");
        uart_puts(env_names[can_env]);
        uart_puts(" mode ");
        can_put_mode();

        if ((n % 20u) == 0u) {
            uart_puts(" fw " FW_VERSION);
            uart_puts(can_ok ? " can 1 br 500000" : " can 0");
            uart_puts(" bus ");
            uart_put_u32((uint32_t)can_bus_ok);
            uart_puts(" loop ");
            uart_put_u32((uint32_t)loop_ok);
            uart_puts(" rx ");
            uart_put_u32(can_rx_count);
            uart_puts(" wiret ");
            uart_put_u32((uint32_t)wire_trigger);
            uart_puts(" wireage ");
            uart_put_u32((uint32_t)(n - wire_tick));
            uart_puts(" wire ");
            uart_put_u32((uint32_t)can_wire_ok);
            /* T7: エラーの手がかり（読むだけ）。既存の項目の後ろに足すだけで、並びは変えない */
            uint32_t ecr = FDCAN_REG(FDCAN_ECR);
            uint32_t psr = FDCAN_REG(FDCAN_PSR);
            uart_puts(" tec ");
            uart_put_u32((ecr & ECR_TEC_Msk) >> ECR_TEC_Pos);
            uart_puts(" rec ");
            uart_put_u32((ecr & ECR_REC_Msk) >> ECR_REC_Pos);
            uart_puts(" ep ");
            uart_put_u32((psr & PSR_EP) ? 1u : 0u);
            uart_puts(" ew ");
            uart_put_u32((psr & PSR_EW) ? 1u : 0u);
            uart_puts(" bo ");
            uart_put_u32((psr & PSR_BO) ? 1u : 0u);
            uart_puts(" es ");
            uart_put_u32(err_stuff);
            uart_puts(" ef ");
            uart_put_u32(err_form);
            uart_puts(" ea ");
            uart_put_u32(err_ack);
            uart_puts(" e1 ");
            uart_put_u32(err_bit1);
            uart_puts(" e0 ");
            uart_put_u32(err_bit0);
            uart_puts(" ec ");
            uart_put_u32(err_crc);
            uart_puts(" et ");
            uart_put_u32(err_cel_total);   /* **合計**（ECR.CEL の累積） */
            uart_puts(" en ");
            uart_put_u32(err_sample_ticks); /* 見本を取った回数（es..ec の合計） */
            /* T7-4: FDCAN のクロック源（hse = X3 24 MHz / hsi = 内蔵 16 MHz） */
            uart_puts(" clk ");
            uart_puts(can_clk_hse ? "hse" : "hsi");
        }
        uart_puts("\r\n");
        n++;
        delay_poll(600000u);
    }
}
