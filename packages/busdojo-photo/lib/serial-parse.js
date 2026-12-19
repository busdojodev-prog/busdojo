/**
 * BusDojo :: シリアルの 1 行を読む（純粋な関数だけ。I/O なし）
 *
 * ファームは serial.ps1 経由で 1 行 1 JSON を出す（{event:"line", line:"..."} など）。
 * ここでは「line」の中身（tick 行・can rx 行・=== fw === 等）と、serial.ps1 からの JSON 行そのものを
 * 解釈する。server.js から切り出す目的：
 *   - powershell.exe を差し替える重い結合テスト（tests/tx-env-fresh.integration.js）のうち、
 *     「行の読み方」だけを単体テストで確かめられるようにする
 *   - 本番のコードにテスト用の入口を増やさない
 *
 * 返す値は「サーバーが serial に反映したい差分」だけ。時刻は呼び出し側から渡す（now）。
 */
'use strict';

/**
 * serial.ps1 が出す 1 行（JSON）を読む。
 * 戻り: { kind: 'line'|'open'|'error'|'unknown'|'invalid', ... }
 *  - line  : { line, ts }
 *  - open  : { port }
 *  - error : { message }
 *  - invalid/unknown は中身を捨てる（サーバーは何もしない）
 */
function parseSerialEvent(raw) {
  const invalid = { kind: 'invalid' };
  if (typeof raw !== 'string') return invalid;
  const s = raw.trim();
  if (!s) return invalid;
  let msg;
  try { msg = JSON.parse(s); } catch { return invalid; }
  if (!msg || typeof msg !== 'object') return invalid;
  if (msg.event === 'open') return { kind: 'open', port: typeof msg.port === 'string' ? msg.port : null };
  if (msg.event === 'error') return { kind: 'error', message: typeof msg.message === 'string' ? msg.message : String(msg.message ?? '') };
  if (msg.event === 'line') {
    if (typeof msg.line !== 'string') return invalid;
    return { kind: 'line', line: msg.line, ts: Number.isFinite(msg.ts) ? msg.ts : null };
  }
  // event が無い行は形が違う → invalid（知らない event 名だけ unknown）
  if (msg.event === undefined || msg.event === null) return invalid;
  return { kind: 'unknown', event: msg.event };
}

/**
 * tick 行の本体（tick 行でなければ null）。
 * 例: "tick 12 pwr 1 wire 2 wirer 5 wiret 0 wireage 12 flap 0 raw 1 tx 1 env bench mode mon"
 * 知らないキーは無視する（env の名前は決め打ちしない）。
 * 戻り: { tick, fw?, can?, bitrate?, bus?, loop?, rxCount?, powered?, wire?, wireReason?, wireTrigger?,
 *         wireAge?, flap?, participating?, mode?, env?, txEnabled?, raw?,
 *         tec?, rec?, errorPassive?, errorWarning?, busOff?,
 *         canErrorSamples?, canErrorSampleTicks?, canErrorTotal?, canClock? }
 */
function parseTick(line) {
  const m = /^tick (\d+)(.*)$/.exec(String(line ?? '').trim());
  if (!m) return null;
  const rest = m[2] || '';
  const int = (re) => { const x = re.exec(rest); return x ? Number(x[1]) : undefined; };
  const flag = (re) => { const x = re.exec(rest); return x ? x[1] === '1' : undefined; };
  const str = (re) => { const x = re.exec(rest); return x ? x[1].trim() : undefined; };
  const out = { tick: Number(m[1]) };
  const fw = str(/ fw (\S+)/); if (fw !== undefined) out.fw = fw;
  const can = flag(/ can (\d+)/); if (can !== undefined) out.can = can;
  const br = int(/ br (\d+)/); if (br !== undefined) out.bitrate = br;
  const bus = flag(/ bus (\d+)/); if (bus !== undefined) out.bus = bus;
  const loop = flag(/ loop (\d+)/); if (loop !== undefined) out.loop = loop;
  const rx = int(/ rx (\d+)/); if (rx !== undefined) out.rxCount = rx;
  const pwr = flag(/ pwr (\d+)/); if (pwr !== undefined) out.powered = pwr;
  const wire = int(/ wire (\d+)/); if (wire !== undefined) { out.wire = wire; out.wireOk = wire === 1; }
  const wirer = int(/ wirer (\d+)/); if (wirer !== undefined) out.wireReason = wirer;
  const wiret = int(/ wiret (\d+)/); if (wiret !== undefined) out.wireTrigger = wiret;
  const wireage = int(/ wireage (\d+)/); if (wireage !== undefined) out.wireAge = wireage;
  const flap = flag(/ flap (\d+)/); if (flap !== undefined) out.flap = flap;
  const mode = str(/ mode ([a-z][a-z0-9-]*)/); if (mode !== undefined) { out.mode = mode; out.participating = mode === 'normal'; }
  const env = str(/ env ([a-z][a-z0-9-]*)/); if (env !== undefined) out.env = env;
  const tx = flag(/ tx (\d+)/); if (tx !== undefined) out.txEnabled = tx;
  const raw = flag(/ raw (\d+)/); if (raw !== undefined) out.raw = raw;
  // T7（ファーム 0.3.2 以降）。エラーの手がかり。0.3.1 の行には無いので undefined のまま
  const tec = int(/ tec (\d+)/); if (tec !== undefined) out.tec = tec;
  const rec = int(/ rec (\d+)/); if (rec !== undefined) out.rec = rec;
  const ep = flag(/ ep (\d+)/); if (ep !== undefined) out.errorPassive = ep;
  const ew = flag(/ ew (\d+)/); if (ew !== undefined) out.errorWarning = ew;
  const bo = flag(/ bo (\d+)/); if (bo !== undefined) out.busOff = bo;
  // **es..ec は「見本」**（ループ 1 回 = 約 300 ms に 1 つしか見えない LEC のスナップショット）。
  // **合計は `et`**（ファームが ECR.CEL を足したもの）。0.3.2 には `en`（見本の回数）が無い
  const errs = {};
  const kinds = [['es', 'stuff'], ['ef', 'form'], ['ea', 'ack'], ['e1', 'bit1'], ['e0', 'bit0'], ['ec', 'crc']];
  let anyErr = false;
  for (const [key, name] of kinds) {
    const v = int(new RegExp(' ' + key + ' (\\d+)'));
    if (v !== undefined) { errs[name] = v; anyErr = true; }
  }
  if (anyErr) out.canErrorSamples = errs;
  const en = int(/ en (\d+)/); if (en !== undefined) out.canErrorSampleTicks = en;
  // T7-4（0.3.5 以降）: FDCAN のクロック源。'hse'（X3 24 MHz）か 'hsi'（内蔵 16 MHz）
  const clk = str(/ clk (hse|hsi)/); if (clk !== undefined) out.canClock = clk;
  const et = int(/ et (\d+)/); if (et !== undefined) out.canErrorTotal = et;
  return out;
}

/**
 * 1 行を読んで、サーバーが serial に反映する差分を返す（純粋。serial を触らない）。
 * 戻り: { tick?, fwVersion?, can?, bitrate?, bus?, loopback?, rxCount?, powered?, wire?, wireOk?,
 *         wireReason?, wireTrigger?, wireAge?, flap?, participating?, mode?, env?, txEnabled?, cmd?, err?,
 *         rxFrame?, isTick }
 *
 * - envPending は「env を変えた直後に止める」ため。ここでは「新しい env が届いたか」だけを返す
 *   （envPending を null にする判断は呼び出し側）。
 * - 時刻が要る値（ts）は入れない。呼び出し側が now を付ける。
 */
function parseLine(line, { envPending = null } = {}) {
  const s = typeof line === 'string' ? line : '';
  const out = { isTick: false };
  if (!s) return out;

  const tick = parseTick(s);
  if (tick) {
    out.isTick = true;
    Object.assign(out, tick);
    if (typeof tick.env === 'string' && tick.env === envPending) out.envSettled = true;
  }

  // ファームの版（バナー）
  const mFw = /^=== (.+) ===$/.exec(s);
  if (mFw) out.fwVersion = mFw[1].trim();

  if (s.startsWith('cmd: ')) out.cmd = s.slice(5).trim();
  else if (s.startsWith('err: ')) out.err = s.slice(5).trim();

  const mCanRx = /^can rx (\S+) (\d+)((?: [0-9a-fA-F]{2})*)$/.exec(s);
  if (mCanRx) {
    out.rxFrame = {
      id: mCanRx[1],
      dlc: Number(mCanRx[2]),
      data: (mCanRx[3] || '').trim().split(/\s+/).filter(Boolean),
    };
  }
  return out;
}

/** 受けた行のうち、ハートビート（tick 行）かどうか。tx-policy の「最後の tick」に使う */
function isHeartbeatLine(line) {
  return /^tick \d+(?:\s|$)/.test(String(line || ''));
}

module.exports = { parseSerialEvent, parseTick, parseLine, isHeartbeatLine };
