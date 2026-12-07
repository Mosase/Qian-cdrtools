'use strict';
function normalize(text,{ignoreCase=false,ignorePunctuation=false}={}) {
  let value=String(text||'').replace(/\s+/g,'');
  if(ignoreCase)value=value.toLowerCase();
  if(ignorePunctuation)value=value.replace(/[\p{P}\p{S}]/gu,'');
  return value;
}
// Sort items by reading order: page asc, then top-to-bottom (y desc since CDR y-axis is
// bottom-up), then left-to-right (x asc). Shared by the exact-match path and M3's AI path
// (ai-check.js), so both present entries to the user — and number them for the model — in
// the same order.
function sortByReadingOrder(items){
  return [...items].sort((a,b)=>{
    if((a.page||1)!==(b.page||1))return (a.page||1)-(b.page||1);
    const ay=Number(a.y)||0, by=Number(b.y)||0, ah=Number(a.h)||0, bh=Number(b.h)||0;
    const aTop=ay+ah, bTop=by+bh;
    if(Math.abs(aTop-bTop)>1)return bTop-aTop; // higher top = earlier in reading order
    return (Number(a.x)||0)-(Number(b.x)||0);
  });
}
// Deduplicate missing/uncertain items: group by normalized text, keep first occurrence,
// record count. Shared by the exact-match path and M3's AI path.
function dedupeMissing(entries,options){
  const seen=new Map();
  const deduped=[];
  for(const entry of entries){
    const key=normalize(entry.text,options);
    if(seen.has(key)){seen.get(key).count+=1;}
    else{const item={...entry,count:1};seen.set(key,item);deduped.push(item);}
  }
  return deduped;
}
// 第五轮 T1：第四轮 M1 的"整段匹配不上就退回首段"是静默放宽——只要货号对得上，后面的
// 码数、产地一律不再检查、直接算匹配。用户的真实主稿（Excel 只有 57 个货号，没有产地
// 也没有码数）跑出来是"匹配 5 · 待核对 0"，等于把该看的全吞了。改成把"没检查过"和
// "检查通过"分开报：整段对得上 = ok；首段对得上、但还有段落主稿里根本没有 = partial
// （仅部分一致，并列出没对上的那几段）；首段都对不上 = missing（待核对，和以前一样）。
// 方向是收紧：以前报 missing 的现在还是 missing，一条都不会少。
function splitUnits(text, reference, options) {
  const units = [];
  for (const line of String(text || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean)) {
    if (reference.includes(normalize(line, options))) { units.push({ text: line, found: true }); continue; }
    const tokens = line.split(/\s+/).filter(Boolean);
    const marks = tokens.map(t => {
      const value = normalize(t, options);
      // 1 个字符的碎片几乎必然在主稿里撞上，不作为"对得上"的依据（沿用 M1 的这条保护）。
      return { text: t, found: value.length >= 2 && reference.includes(value) };
    });
    // 整行找不到才拆词，而且只有"部分词对得上"才按词报——一行里一个词都对不上
    // （MADE IN CHINA），拆成三条噪音不如原样报这一行。
    if (tokens.length > 1 && marks.some(m => m.found)) units.push(...marks);
    else units.push({ text: line, found: false });
  }
  return units;
}
function classify(text, reference, options) {
  const whole = normalize(text, options);
  if (!whole) return null;
  if (reference.includes(whole)) return { status: 'ok', unmatched: [] };
  const units = splitUnits(text, reference, options);
  const unmatched = units.filter(u => !u.found).map(u => u.text);
  const head = units[0];
  if (!head || !head.found) return { status: 'missing', unmatched };
  return { status: 'partial', unmatched };
}
function compareDocument(items,master,options={}) {
  const reference=normalize(master,options);
  if(!reference)throw new Error('主稿未提取到可校对文字');
  const sorted=sortByReadingOrder(items);
  const entries = sorted.map(item => {
    const verdict = classify(item.text, reference, options);
    return verdict && { ...item, ...verdict, matched: verdict.status === 'ok' };
  }).filter(Boolean);
  if (!entries.length) throw new Error('CDR 中没有可编辑文字，转曲或位图文字请使用 OCR');
  const dedupedMissing = dedupeMissing(entries.filter(e => e.status === 'missing'), options);
  const dedupedPartial = dedupeMissing(entries.filter(e => e.status === 'partial'), options);
  // 汇总"主稿里从头到尾就没出现过"的段落——用户那份数据里它就是
  // 「MADE IN CHINA（5 处）、30、31、39、55、88」，一眼就能看出主稿缺了产地和码数。
  const tally = new Map();
  for (const entry of entries) for (const text of entry.unmatched || []) tally.set(text, (tally.get(text) || 0) + 1);
  const uncovered = [...tally.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 20).map(([text, count]) => ({ text, count }));
  return {
    entries,
    found: entries.filter(e => e.status === 'ok').map(e => e.text),
    partial: dedupedPartial.map(e => e.text),
    partialEntries: dedupedPartial,
    missing: dedupedMissing.map(e => e.text),
    missingEntries: dedupedMissing,
    uncovered,
  };
}
module.exports={compareDocument,normalize,sortByReadingOrder,dedupeMissing,splitUnits,classify};
