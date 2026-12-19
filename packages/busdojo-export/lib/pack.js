/**
 * BusDojo の書き出し用パック（依存なし。Node の zlib だけ）
 *
 * 形式（全体を gzip）:
 *   "BDPK1\n"
 *   くり返し: [u32 LE ヘッダの長さ][ヘッダ JSON { p: 相対パス（/ 区切り）, s: バイト数 }][中身 s バイト]
 *   終わり:   [u32 LE][{ "end": true, "n": ファイル数 }]
 *
 * 書くときも読むときも、先頭から順に流す（全部をメモリに載せない）。
 * launcher/main.js にも同じ読み方を埋め込んでいる（exe の中では require できないため）。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const MAGIC = Buffer.from('BDPK1\n');

/**
 * パックを書く。entries は { rel, abs }（abs は実ファイル）か { rel, data }（Buffer / 文字列）の並び。
 * @returns {Promise<{files:number, bytes:number, packed:number}>}
 */
function writePack(outFile, entries, { level = 6, onProgress } = {}) {
  return new Promise((resolve, reject) => {
    const gz = zlib.createGzip({ level });
    const out = fs.createWriteStream(outFile);
    gz.pipe(out);
    let failed = false;
    const fail = (e) => { if (!failed) { failed = true; reject(e); } };
    gz.on('error', fail);
    out.on('error', fail);

    let files = 0;
    let bytes = 0;
    const header = (obj) => {
      const h = Buffer.from(JSON.stringify(obj), 'utf8');
      const len = Buffer.alloc(4);
      len.writeUInt32LE(h.length, 0);
      return Buffer.concat([len, h]);
    };
    const writeChunk = (buf) => (gz.write(buf) ? Promise.resolve() : new Promise((r) => gz.once('drain', r)));

    (async () => {
      await writeChunk(MAGIC);
      for (const e of entries) {
        if (failed) return;
        const rel = String(e.rel).split(path.sep).join('/');
        if (!rel || rel.startsWith('/') || rel.split('/').includes('..')) throw new Error(`パックに入れられないパス: ${rel}`);
        const data = e.data !== undefined ? Buffer.from(e.data) : fs.readFileSync(e.abs);
        await writeChunk(header({ p: rel, s: data.length }));
        await writeChunk(data);
        files += 1;
        bytes += data.length;
        if (onProgress && files % 500 === 0) onProgress({ files, bytes });
      }
      await writeChunk(header({ end: true, n: files }));
      gz.end();
    })().catch(fail);

    out.on('finish', () => {
      if (!failed) resolve({ files, bytes, packed: fs.statSync(outFile).size });
    });
  });
}

/**
 * パックを読み出して destDir に展開する（パスが destDir の外に出るものは止める）。
 * input は読み取りストリーム（gzip のまま）。
 */
function readPack(input, destDir, { onProgress } = {}) {
  return new Promise((resolve, reject) => {
    const root = path.resolve(destDir);
    const gunzip = zlib.createGunzip();
    // 受けた塊を並べておき、要る分だけつなぐ（大きなファイルで毎回つなぎ直さない）
    const chunks = [];
    let avail = 0;
    const take = (n) => {
      const parts = [];
      let left = n;
      while (left > 0) {
        const c = chunks[0];
        if (c.length <= left) { parts.push(c); chunks.shift(); left -= c.length; } else { parts.push(c.subarray(0, left)); chunks[0] = c.subarray(left); left = 0; }
      }
      avail -= n;
      return parts.length === 1 ? parts[0] : Buffer.concat(parts, n);
    };
    let stage = 'magic';
    let cur = null;
    let need = MAGIC.length;
    let files = 0;
    let done = false;
    const madeDirs = new Set();

    function writeFile(rel, data) {
      const abs = path.resolve(root, rel);
      if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error(`パックのパスが外に出ます: ${rel}`);
      const dir = path.dirname(abs);
      if (!madeDirs.has(dir)) { fs.mkdirSync(dir, { recursive: true }); madeDirs.add(dir); }
      fs.writeFileSync(abs, data);
    }

    function step() {
      while (avail >= need) {
        const chunk = take(need);
        if (stage === 'magic') {
          if (!chunk.equals(MAGIC)) throw new Error('BusDojo のパックではありません');
          stage = 'len'; need = 4;
        } else if (stage === 'len') {
          need = chunk.readUInt32LE(0); stage = 'head';
        } else if (stage === 'head') {
          const h = JSON.parse(chunk.toString('utf8'));
          if (h.end) { done = true; resolve({ files }); return; }
          cur = h; need = h.s; stage = 'data';
          if (need === 0) { writeFile(cur.p, Buffer.alloc(0)); files += 1; stage = 'len'; need = 4; }
        } else {
          writeFile(cur.p, chunk);
          files += 1;
          if (onProgress && files % 500 === 0) onProgress({ files });
          stage = 'len'; need = 4;
        }
      }
    }

    gunzip.on('data', (d) => {
      if (done) return;
      chunks.push(d);
      avail += d.length;
      try { step(); } catch (e) { done = true; gunzip.destroy(); reject(e); }
    });
    gunzip.on('end', () => { if (!done) reject(new Error('パックが途中で切れています')); });
    gunzip.on('error', (e) => { if (!done) { done = true; reject(e); } });
    input.on('error', (e) => { if (!done) { done = true; reject(e); } });
    input.pipe(gunzip);
  });
}

module.exports = { writePack, readPack, MAGIC };
