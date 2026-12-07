const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {ResultStore,cleanToolOptions}=require('../electron/plugin/store');
test('100 results are bounded, late callback cannot resurrect after clear',()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'cdr-tools-test-')),store=new ResultStore(directory,{count:20});
 for(let i=0;i<100;i++)store.put('proof',{ok:true,text:String(i)},Buffer.from('test'),store.generation);
 assert.equal(store.entries.length,20);assert.equal(fs.readdirSync(directory).length,20);
 const generation=store.generation;store.clear();assert.equal(store.bytes(),0);assert.equal(fs.readdirSync(directory).length,0);
 assert.equal(store.put('ocr',{ok:true},null,generation).canceled,true);fs.rmdirSync(directory);
});
test('TTL and capacity prune disk and references',()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'cdr-tools-test-')),store=new ResultStore(directory,{count:100,megabytes:10,hours:1});
 for(let i=0;i<4;i++)store.put('proof',{ok:true},Buffer.alloc(4*1024*1024),store.generation);
 assert.equal(store.entries.length,2);assert.ok(store.bytes()<=10*1024*1024);
 store.prune(Date.now()+3600001);assert.equal(store.entries.length,0);assert.equal(fs.readdirSync(directory).length,0);fs.rmdirSync(directory);
});
test('remembered options reject credentials and object references',()=>{assert.deepEqual(cleanToolOptions('group',{distance:'5.5',directional:true,token:'secret',sourceId:'123',__proto__:{polluted:true}}),{distance:'5.5',directional:true});assert.throws(()=>cleanToolOptions('execute-code',{}));});

// 第七轮 H1：失败取证。
{
 const {test}=require('node:test'),assert=require('node:assert/strict');
 const fsx=require('node:fs'),osx=require('node:os'),pathx=require('node:path');
 const {configureFailureLog,recordFailure,readFailures,failureLogFile}=require('../electron/plugin/failure-log');
 test('失败落盘：抠出状态码、截断长文案、绝不写入内容或密钥',t=>{
  const dir=fsx.mkdtempSync(pathx.join(osx.tmpdir(),'cdr-fail-'));t.after(()=>fsx.rmSync(dir,{recursive:true,force:true}));
  configureFailureLog(dir);
  recordFailure({kind:'ocr',model:'PP-OCRv6',error:'API 请求失败（HTTP 429）：服务商限流或配额不足',elapsedMs:1200});
  recordFailure({kind:'proof',model:'gpt-5.5',error:'HTTP 401：API Key 无效',elapsedMs:300});
  recordFailure({kind:'ocr',model:'PP-OCRv6',error:'OCR 识别超时，请检查网络',elapsedMs:60000});
  // 取消不是失败，不该记。
  assert.equal(recordFailure({kind:'ocr',model:'x',error:'历史已清空',canceled:true}),null);
  const r=readFailures(10);
  assert.equal(r.total,3);
  assert.equal(r.byStatus['429'],1);assert.equal(r.byStatus['401'],1);assert.equal(r.byStatus['无状态码'],1);
  assert.equal(r.entries[0].kind,'ocr','最新的在最前面');
  // 长文案截断：服务商可能把整段响应塞进错误里。
  recordFailure({kind:'ocr',model:'m',error:'x'.repeat(5000),elapsedMs:1});
  assert.ok(readFailures(1).entries[0].error.length<=300);
  // 落盘的每一行都不许出现密钥形态的东西。
  const raw=fsx.readFileSync(failureLogFile(),'utf8');
  assert.equal(/sk-[A-Za-z0-9]{16,}|Bearer /.test(raw),false,'失败记录里绝不能出现密钥');
 });
 test('失败记录按条数自裁，不会无限长',t=>{
  const dir=fsx.mkdtempSync(pathx.join(osx.tmpdir(),'cdr-fail2-'));t.after(()=>fsx.rmSync(dir,{recursive:true,force:true}));
  configureFailureLog(dir);
  for(let i=0;i<620;i++)recordFailure({kind:'ocr',model:'m',error:'第 '+i+' 次失败',elapsedMs:1});
  const lines=fsx.readFileSync(failureLogFile(),'utf8').split(String.fromCharCode(10)).filter(Boolean);
  assert.ok(lines.length<=500,'实际 '+lines.length+' 行');
  assert.match(lines[lines.length-1],/第 619 次失败/,'留下的必须是最近的那些');
 });
}
