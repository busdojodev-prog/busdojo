/**
 * 書き出すフローを選ぶ（選んだタブ＋それが使う設定ノード・サブフロー・ダッシュボードのページ）
 */
'use strict';

/** 値の中に出てくる文字列を全部集める（設定ノードの id を探すため） */
function strings(v, out) {
  if (typeof v === 'string') out.add(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => strings(x, out));
  return out;
}

/**
 * @param {object[]} flows  flows.json の中身
 * @param {string[]} tabIds 書き出すタブ
 * @returns {{ flows: object[], tabs: object[], dashboard: string|null }}
 */
function selectFlows(flows, tabIds) {
  const byId = new Map(flows.map((n) => [n.id, n]));
  const want = new Set(tabIds);
  const tabs = flows.filter((n) => n.type === 'tab' && want.has(n.id));
  if (!tabs.length) throw new Error('書き出すタブを 1 つ以上選んでください');
  const keep = new Set(tabs.map((t) => t.id));

  // タブの中のノード、使っているサブフロー（入れ子もたどる）
  const queue = flows.filter((n) => keep.has(n.z));
  queue.forEach((n) => keep.add(n.id));
  for (let i = 0; i < queue.length; i += 1) {
    const n = queue[i];
    const m = /^subflow:(.+)$/.exec(n.type);
    if (m && byId.has(m[1]) && !keep.has(m[1])) {
      keep.add(m[1]);
      flows.filter((x) => x.z === m[1]).forEach((x) => { if (!keep.has(x.id)) { keep.add(x.id); queue.push(x); } });
    }
  }

  // 設定ノード（z が無いもの）：使われているものを、設定ノード同士の参照もたどって入れる
  const configs = flows.filter((n) => !n.z && n.type !== 'tab' && n.type !== 'subflow');
  let grew = true;
  while (grew) {
    grew = false;
    const refs = strings(flows.filter((n) => keep.has(n.id)), new Set());
    for (const c of configs) {
      if (!keep.has(c.id) && (refs.has(c.id) || c.type === 'global-config')) { keep.add(c.id); grew = true; }
    }
  }

  const out = flows.filter((n) => keep.has(n.id));
  // 開くダッシュボードのページ（入れたページのうち order が一番小さいもの）
  const pages = out.filter((n) => n.type === 'ui-page').sort((a, b) => (a.order || 0) - (b.order || 0));
  const base = out.find((n) => n.type === 'ui-base');
  const dashboard = pages.length ? `${(base && base.path) || '/dashboard'}${pages[0].path || ''}` : null;
  return { flows: out, tabs, dashboard };
}

module.exports = { selectFlows };
