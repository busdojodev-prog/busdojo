/**
 * USB-CAN の受け渡し（同じ Node-RED プロセスの中で 1 つだけ）
 *
 * gs_usb の USB-CAN は、同時に 1 つのプロセスしか開けない。BusDojo では
 *   - Node-RED の can in / can out（バス設定の接続先が USB-CAN のもの）
 *   - 写真タブの確認フレーム（packages/busdojo-photo/plugin.js）
 * の 2 か所が使うので、ここで「いま誰が握っているか」を決める。
 *
 * 写真タブが見えている間は、写真タブが優先して握る（Node-RED 側はいったん閉じて待つ）。
 * 写真タブが離れたら、Node-RED 側が開き直す。
 *
 * 2 つのパッケージから require されるので、実体はプロセスに 1 つ（global に置く）。
 */
'use strict';

const { EventEmitter } = require('events');

const KEY = Symbol.for('busdojo.usbcan.broker');

class UsbCanBroker extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(0);
    this.holder = null; // null | 'photo'
    this.nodeRedUsers = new Set(); // { pause(): Promise, resume(): void }
  }

  /** Node-RED 側の USB-CAN バス（設定ノード）を登録する */
  addNodeRedUser(u) { this.nodeRedUsers.add(u); }

  removeNodeRedUser(u) { this.nodeRedUsers.delete(u); }

  /** 写真タブが握っているか */
  isPhotoHolding() { return this.holder === 'photo'; }

  /** 写真タブが握る。Node-RED 側の USB-CAN が全部閉じるまで待つ */
  async takeForPhoto() {
    if (this.holder === 'photo') return;
    this.holder = 'photo';
    this.emit('holder', 'photo');
    await Promise.all([...this.nodeRedUsers].map((u) => Promise.resolve(u.pause()).catch(() => {})));
  }

  /** 写真タブが手放す（写真側の USB-CAN を閉じたあとで呼ぶ） */
  releaseFromPhoto() {
    if (this.holder !== 'photo') return;
    this.holder = null;
    this.emit('holder', null);
    for (const u of this.nodeRedUsers) { try { u.resume(); } catch {} }
  }
}

function broker() {
  if (!global[KEY]) global[KEY] = new UsbCanBroker();
  return global[KEY];
}

module.exports = { broker };
