'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {applyProviderChanges}=require('../electron/plugin/settings-update');
const {resolveModel}=require('../electron/plugin/model-hub');
const {imageOptions}=require('../electron/plugin/image-options');
const {paddleJob,gemini}=require('../electron/plugin/vision-api');
const {Host}=require('../electron/plugin/host');
const {attach}=require('../electron/plugin/controller');
test('model visibility survives provider updates and blocks hidden selection',()=>{
 const p={id:'custom',name:'API',protocol:'openai',token:'test',models:[{id:'a'},{id:'b'}],hiddenModels:[]};
 const providers=applyProviderChanges({modelHub:{providers:[p]}},[{id:p.id,values:{hiddenModels:['a']},base:{hiddenModels:[]}}]);
 assert.deepEqual(providers[0].models,p.models);assert.deepEqual(p.hiddenModels,[]);
 assert.throws(()=>resolveModel({modelHub:{providers,selections:{ocr:{providerId:'custom',model:'a'}}}},'ocr'),/隐藏/);
 assert.equal(resolveModel({modelHub:{providers,selections:{ocr:{providerId:'custom',model:'b'}}}},'ocr').model,'b');
});
test('custom provider deletion is atomic and detects concurrent edits',()=>{
 const p={id:'custom',name:'API'},settings={modelHub:{providers:[{id:'paddle'},p]}};
 assert.deepEqual(applyProviderChanges(settings,[{id:'custom',remove:true,base:p}]),[{id:'paddle'}]);
 assert.equal(settings.modelHub.providers.length,2);
 assert.throws(()=>applyProviderChanges(settings,[{id:'custom',remove:true,base:{id:'custom',name:'old'}}]),/其他窗口/);
 assert.throws(()=>applyProviderChanges(settings,[{id:'paddle',remove:true,base:{id:'paddle'}}]),/内置/);
});
test('queued closed-window operations are skipped and other windows still work',async()=>{
 const h=new Host();h.setPid(1);let release;h.workQueue=new Promise(r=>release=r);
 const stale=h.request({command:'execute'},'same');h.cancelWindow('same');release();await assert.rejects(stale,/已关闭/);
 await h.workQueue;assert.equal(h.epochs.get('same'),1);assert.equal(h.epochs.get('ocr'),undefined);
});
test('closing during capture cannot enqueue execute; preview and direct same each use one request',async()=>{
 const handlers={},calls=[],old=Host.prototype.request;let release;
 Host.prototype.request=(p,key)=>{calls.push({p,key});return p.command==='capture'?new Promise(r=>release=r):Promise.resolve({ok:true,count:2,message:'selected'});};
 try{
  const c=attach({app:{getPath:()=>require('node:os').tmpdir()},ipcMain:{handle:(id,fn)=>handlers[id]=fn},keyForEvent:()=> 'same',getWindow:()=>null});
  const pending=handlers['plugin:execute']({}, {tool:'group',options:{}});c.host.cancelWindow('same');release({ok:true,documentToken:'d',page:1,items:[]});assert.equal((await pending).ok,false);assert.equal(calls.length,1);
  assert.equal((await handlers['plugin:preview']({}, {tool:'same',options:{fields:['outline']}})).nativeSelection,true);
  assert.equal((await handlers['plugin:execute']({}, {tool:'same',options:{fields:['outline']}})).ok,true);
  assert.deepEqual(calls.slice(1).map(c=>[c.p.command,c.key]),[['selectSame','same'],['selectSame','same']]);
 }finally{Host.prototype.request=old;}
});
test('Gemini supported size is submitted once with usage returned',async()=>{
 assert.equal(imageOptions('gemini-3.1-flash-image-preview','512').outputUsd,.045);
 assert.throws(()=>imageOptions('nano-banana-pro-preview','512'),/不支持/);
 let calls=0;const result=await gemini({model:'gemini-3.1-flash-image-preview',token:'test'},'test',null,{image:true,imageSize:'512',fetchImpl:async(_,o)=>{calls++;assert.deepEqual(JSON.parse(o.body).generationConfig.imageConfig,{imageSize:'512'});return new Response(JSON.stringify({usageMetadata:{totalTokenCount:12},candidates:[{content:{parts:[{inlineData:{mimeType:'image/png',data:'aGk='}}]}}]}));}});
 assert.equal(calls,1);assert.equal(result.usage.totalTokens,12);
});
test('Paddle polls promptly without resubmitting and exposes phase timings',async()=>{
 let step=0,posts=0;const waits=[];const pages=await paddleJob({model:'PaddleOCR-VL-1.6',token:'test'},Buffer.from('png'),{wait:async ms=>waits.push(ms),fetchImpl:async(_,o)=>{if(o.method==='POST')posts++;step++;return new Response(step===4?'[{"unused":1}]':JSON.stringify(step===1?{data:{jobId:'1'}}:step===2?{data:{state:'running'}}:{data:{state:'failed',errorMsg:'test'}}));}}).catch(e=>e);
 assert.match(pages.message,/失败/);assert.equal(posts,1);assert.deepEqual(waits,[1000]);
});
