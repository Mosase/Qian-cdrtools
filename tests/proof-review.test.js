const test = require('node:test');
const assert = require('node:assert/strict');
const {proofPrompt,extractResponseText,parseJsonObject,finalizeProofReview,normalizeProofReview} = require('../electron/plugin/proof-review');

test('parseJsonObject accepts plain, fenced and prose-wrapped JSON', () => {
  assert.deepEqual(parseJsonObject('{"a":1}'), {a:1});
  assert.deepEqual(parseJsonObject('```json\n{"a":1}\n```'), {a:1});
  assert.deepEqual(parseJsonObject('好的，结果如下：\n{"a":1}\n以上。'), {a:1});
});

test('parseJsonObject scans past a broken object to the next balanced one', () => {
  const raw = '说明 {"broken": {"unclosed" 后面还有 {"a":1} 可解析';
  assert.deepEqual(parseJsonObject(raw), {a:1});
});

test('parseJsonObject error includes a snippet of the raw text', () => {
  assert.throws(() => parseJsonObject('完全不是 JSON'), /不是有效 JSON/);
});

test('extractResponseText joins output_text chunks', () => {
  const data = {output: [
    {type:'reasoning', summary:[]},
    {type:'message', content:[{type:'output_text', text:'{"layout"'}]},
    {type:'output_text', text:':"horizontal"}'},
  ]};
  assert.equal(extractResponseText(data), '{"layout"\n:"horizontal"}');
});

test('nested model response is unwrapped into real pairs', () => {
  // 复现 gpt-5.6-luna 的套娃返回：把真正要返回的 JSON 塞进 rightText 字段值里。
  const inner = {layout:'horizontal',leftItems:['祝你生日快乐'],rightItems:['祝你生曰快乐'],pairs:[
    {leftText:'祝你生日快乐',rightText:'祝你生曰快乐',status:'mismatch',reason:'曰 应为 日',targetLabel:'区域 B'},
  ],summary:{total:1,ok:0,diff:1}};
  const outer = {layout:'horizontal',leftItems:['祝你生日快乐'],rightItems:['```json\n'+JSON.stringify(inner)],pairs:[
    {leftText:'祝你生日快乐',rightText:'```json\n'+JSON.stringify(inner),status:'mismatch',reason:'x',targetLabel:'区域 B'},
  ]};
  const reviewed = finalizeProofReview(JSON.stringify(outer));
  assert.equal(reviewed.pairs.length, 1);
  assert.equal(reviewed.pairs[0].rightText, '祝你生曰快乐');
  assert.equal(reviewed.pairs[0].status, 'mismatch');
  assert.equal(reviewed.summary.diff, 1);
});

test('unrecoverable embedded JSON is truncated and marked uncertain', () => {
  const junk = '```json\n{"layout": "horizontal", "leftItems": ["祝你生日快乐"], "pairs": [{"broken'; // 内层无法解析，无法自愈
  const reviewed = normalizeProofReview({pairs:[{leftText:'原文',rightText:junk,status:'ok'}]});
  assert.equal(reviewed.pairs[0].status, 'uncertain');
  assert.match(reviewed.pairs[0].rightText, /模型把 JSON 当文字返回/);
  assert.ok(reviewed.pairs[0].rightText.length < 120);
  assert.equal(reviewed.summary.uncertain, 1);
});

test('normal review passes through untouched', () => {
  const reviewed = normalizeProofReview({layout:'vertical',pairs:[
    {leftText:'A',rightText:'A',status:'ok',targetLabel:'区域 B'},
    {leftText:'甲',rightText:'乙',status:'mismatch',reason:'不同'},
  ]});
  assert.equal(reviewed.summary.ok, 1);
  assert.equal(reviewed.summary.diff, 1);
  assert.equal(reviewed.pairs[0].targetLabel, '区域 B');
  assert.equal(reviewed.pairs[1].status, 'mismatch');
});

test('proof prompt forbids embedding JSON into field values', () => {
  assert.match(proofPrompt(true), /绝不要把 JSON 或代码放进字段值里/);
  assert.match(proofPrompt(false), /保留空格差异/);
});
