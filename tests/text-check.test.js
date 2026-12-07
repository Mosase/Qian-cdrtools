'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compareDocument, classify, splitUnits, normalize } = require('../electron/plugin/text-check');

// 第五轮 T1：第四轮 M1 的"整段匹配不上就退回首段"是静默放宽——货号对上了，后面的码数、
// 产地一律不再检查、直接算匹配。本轮把"没检查过"和"检查通过"分开报：ok / partial /
// missing 三档。用户的真实形态：主稿只有货号（Excel 只有 57 个货号，没有产地也没有
// 码数），CDR 里是"货号 数量" + "MADE IN CHINA" 两行。
function partialFixtureItems() {
  return [
    { id: 'a', page: 1, x: 0, y: 0, w: 10, h: 10, text: '72353-12 30\nMADE IN CHINA' },
    { id: 'b', page: 1, x: 0, y: 20, w: 10, h: 10, text: '3928-5 31\nMADE IN CHINA' },
    { id: 'c', page: 1, x: 0, y: 40, w: 10, h: 10, text: '3928-1 39\nMADE IN CHINA' },
    { id: 'd', page: 1, x: 0, y: 60, w: 10, h: 10, text: '2028-1 55\nMADE IN CHINA' },
    { id: 'e', page: 1, x: 0, y: 80, w: 10, h: 10, text: '72353- 88\nMADE IN CHINA' },
  ];
}
test('T3.1: partial — head matches but the rest of the line is never covered by the master draft', () => {
  const result = compareDocument(partialFixtureItems(), '72353-12 3928-5 3928-1 2028-1 72353-', {});
  // 改之前跑这条一定是 found 5 条（M1 的静默放宽）；改之后必须是 partial 5 条。
  assert.deepEqual(result.found, []);
  assert.deepEqual(result.missing, []);
  assert.equal(result.partial.length, 5);
});

test('T3.2: unmatched lists the uncovered fragments, uncovered tallies them across entries (by count desc)', () => {
  const result = compareDocument(partialFixtureItems(), '72353-12 3928-5 3928-1 2028-1 72353-', {});
  const entryA = result.partialEntries.find(e => e.id === 'a');
  assert.ok(entryA.unmatched.includes('30'));
  assert.ok(entryA.unmatched.includes('MADE IN CHINA'));
  // "MADE IN CHINA" 在每一条里都出现（5 处），每个数量各只出现一次——按出现次数降序排第一。
  assert.equal(result.uncovered[0].text, 'MADE IN CHINA');
  assert.equal(result.uncovered[0].count, 5);
});

test('T3.3: wrong style number is still missing — T1 tightens, never loosens', () => {
  const items = [{ id: 'a', page: 1, x: 0, y: 0, w: 10, h: 10, text: '72354-12 30' }];
  const result = compareDocument(items, '72353-12 3928-5', {});
  assert.equal(result.entries[0].status, 'missing');
  assert.deepEqual(result.found, []);
  assert.deepEqual(result.partial, []);
  assert.deepEqual(result.missing, ['72354-12 30']);
});

test('T3.4: master draft with full detail (style + size + origin) stays fully ok, no false partials', () => {
  const items = [
    { id: 'a', page: 1, x: 0, y: 0, w: 10, h: 10, text: '9073-1 39\nMADE IN CHINA' },
  ];
  // 精确模式只做子串匹配（区间覆盖如"39-46码"是否包含"39"只有 AI 模式能判断），主稿把
  // 码数和产地原样写全时，逐字对上，整段直接命中，不走分段——不能收紧到把这种也变 partial。
  const result = compareDocument(items, '9073-1 39 MADE IN CHINA', {});
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.partial, []);
  assert.deepEqual(result.found, ['9073-1 39\nMADE IN CHINA']);
});

test('T3.5: a full-line exact hit is ok directly, never enters the split path', () => {
  const reference = normalize('随便一句包含 你好世界 的主稿', {});
  const verdict = classify('你好世界', reference, {});
  assert.deepEqual(verdict, { status: 'ok', unmatched: [] });
});

test('T3.6: a single-character fragment never counts as a hit', () => {
  const reference = normalize('A1 B2', {});
  const units = splitUnits('A1 5', reference, {});
  const five = units.find(u => u.text === '5');
  assert.equal(five.found, false);
});

test('T3.7: ignoreCase/ignorePunctuation apply on the split path too', () => {
  const options = { ignoreCase: true, ignorePunctuation: true };
  const reference = normalize('ABC-1 30', options);
  const verdict = classify('abc-1 99', reference, options);
  assert.equal(verdict.status, 'partial');
  assert.deepEqual(verdict.unmatched, ['99']);
});

// M3 抽出了 sortByReadingOrder()/dedupeMissing() 供 ai-check.js 复用——对整段直接命中/
// 整行都对不上的输入，精确模式的输出必须和重构前完全一致（阅读顺序排序 + 按 normalize
// 后文本去重计数），T1 的 ok/partial/missing 三分不改变这条契约。
test('M3 refactor: sortByReadingOrder/dedupeMissing extraction does not change output for whole-line ok/missing inputs', () => {
  const items = [
    // 阅读顺序：page 升序，同页 y 降序（CDR 是下往上），同行 x 升序。
    { id: 'b', page: 1, x: 50, y: 100, h: 10, text: '世界' },
    { id: 'a', page: 1, x: 0, y: 100, h: 10, text: '你好' },
    { id: 'c', page: 1, x: 0, y: 0, h: 10, text: '缺失甲' },
    { id: 'd', page: 1, x: 20, y: 0, h: 10, text: '缺失甲' }, // 重复文本 -> 去重计数
    { id: 'e', page: 2, x: 0, y: 0, h: 10, text: '缺失乙' },
  ];
  const result = compareDocument(items, '你好 世界', {});
  assert.deepEqual(result.found, ['你好', '世界'], 'reading order: same row, left (x=0) before right (x=50)');
  assert.deepEqual(result.missing, ['缺失甲', '缺失乙']);
  assert.equal(result.missingEntries[0].count, 2, '重复的缺失文本被去重并计数');
  assert.equal(result.missingEntries[1].count, 1);
});
