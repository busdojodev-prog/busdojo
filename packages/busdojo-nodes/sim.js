/**
 * シミュレーション（通信する / しない）の切り替え。同じ Node-RED プロセスの中で 1 つだけ（global に置く）。
 *
 * BusDojo（開発用）では、起動したときは止まっている（通信しない）。
 *   画面の上の「シミュレーション」ボタン（写真タブの帯・Node-RED エディタの帯）で始める・止める。
 * 止まっている間：
 *   - can in / can out（デモバス・USB-CAN とも）はバスを閉じる（USB-CAN はほかのプログラムが使える）
 *   - nucleo in はフレームを出さない、nucleo out は送らない
 *   - フローの inject・Function などは動くが、CAN には何も出ていかない
 * 書き出した exe は、いつも通信する（起動部が BUSDOJO_SIM=1 にする）。
 */
'use strict';

const { EventEmitter } = require('events');

const KEY = Symbol.for('busdojo.sim');
const SIM_OFF_TEXT = 'シミュレーション停止中';

class Simulation extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(0);
    this.running = process.env.BUSDOJO_SIM === '1';
    this.since = Date.now();
  }

  get active() { return this.running; }

  set(v) {
    const next = !!v;
    if (next === this.running) return false;
    this.running = next;
    this.since = Date.now();
    this.emit('change', next);
    return true;
  }

  snapshot() { return { on: this.running, since: this.since }; }
}

function sim() {
  if (!global[KEY]) global[KEY] = new Simulation();
  return global[KEY];
}

module.exports = { sim, SIM_OFF_TEXT };
