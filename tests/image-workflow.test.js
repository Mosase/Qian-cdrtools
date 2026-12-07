const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {attachImageGeneration}=require('../electron/plugin/image-generation');
test('image preview defers import; direct generation imports once; vector return uses the same source token',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'cdr-image-flow-')),handlers={},requests=[],originalFetch=global.fetch;
 const vector=path.join(root,'selected.svg');fs.writeFileSync(vector,'<svg/>');
 global.fetch=async()=>new Response(JSON.stringify({data:[{b64_json:Buffer.from('generated').toString('base64')}]}));
 const service=attachImageGeneration({root,ipcMain:{handle:(key,fn)=>handlers[key]=fn},settings:()=>({imagegen:{apiUrl:'https://example.test/v1',token:'key',model:'test'}}),nativeImage:{createFromBuffer:()=>({isEmpty:()=>false,getSize:()=>({width:10,height:10}),toPNG:()=>Buffer.from('PNG')})},host:{request:async p=>{requests.push(p);if(p.command==='imageCapture'){fs.writeFileSync(p.path,'source');return {ok:true,token:'source-token'};}return {ok:true,message:'imported'};}},dialog:{showOpenDialog:async()=>({canceled:false,filePaths:[vector]})},getWindow:()=>null});
 try{
  const invoke=(channel,arg)=>handlers[channel](null,arg);
  assert.equal((await invoke('imagegen:capture')).ok,true);
  const preview=await invoke('imagegen:run',{prompt:'test',preview:true});assert.equal(preview.ok,true);assert.equal(requests.filter(p=>p.command==='imageImport').length,0);assert.match(preview.preview,/^data:image\/png/);
  assert.equal((await invoke('imagegen:import')).ok,true);
  // 用户反馈修复：再点一次"导入"不应该报错——已经导入过，直接把成功状态原样回一次，
  // 也不应该真的再调一次原生 imageImport（那会在画布里插入第二份）。
  const repeatImportCount=requests.filter(p=>p.command==='imageImport').length;
  assert.equal((await invoke('imagegen:import')).ok,true);
  assert.equal(requests.filter(p=>p.command==='imageImport').length,repeatImportCount,'重复点击导入不应该再次调用原生 imageImport');
  assert.equal((await invoke('imagegen:vectorImport')).ok,true);const imported=requests.filter(p=>p.command==='imageImport');assert.equal(imported[1].vector,true);assert.equal(imported[1].token,imported[0].token);assert.equal(path.extname(imported[1].path),'.svg');
  await invoke('imagegen:capture');assert.equal((await invoke('imagegen:run',{prompt:'test',preview:false})).ok,true);assert.equal(requests.filter(p=>p.command==='imageImport').length,3);
 }finally{service.close();global.fetch=originalFetch;fs.rmSync(root,{recursive:true,force:true});}
});

// 用户反馈修复：以前 imagegen:run 只查 busy，不查 job.importing——imagegen:import 本身
// 从不置 busy，所以导入进行中点"生成"撞的是一句文不对题的报错（"本次已有生成结果"），
// 看起来像卡住了。两个状态现在一起查。
test('imagegen:run is rejected with a clear message while an import is in flight', async () => {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'cdr-image-race-')),handlers={},originalFetch=global.fetch;
 global.fetch=async()=>new Response(JSON.stringify({data:[{b64_json:Buffer.from('generated').toString('base64')}]}));
 let releaseImport=()=>{};
 const importGate=new Promise(resolve=>{releaseImport=resolve;});
 const service=attachImageGeneration({root,ipcMain:{handle:(key,fn)=>handlers[key]=fn},settings:()=>({imagegen:{apiUrl:'https://example.test/v1',token:'key',model:'test'}}),nativeImage:{createFromBuffer:()=>({isEmpty:()=>false,getSize:()=>({width:10,height:10}),toPNG:()=>Buffer.from('PNG')})},host:{request:async p=>{if(p.command==='imageCapture'){fs.writeFileSync(p.path,'source');return {ok:true,token:'source-token'};}if(p.command==='imageImport'){await importGate;return {ok:true,message:'imported'};}return {ok:true};}},dialog:{},getWindow:()=>null});
 try{
  const invoke=(channel,arg)=>handlers[channel](null,arg);
  await invoke('imagegen:capture');
  await invoke('imagegen:run',{prompt:'test',preview:true});
  const importPromise=invoke('imagegen:import');
  await new Promise(r=>setImmediate(r)); // let importOutput() set job.importing=true first
  const raced=await invoke('imagegen:run',{prompt:'test again',preview:true});
  assert.equal(raced.ok,false);
  assert.match(raced.error,/导入/);
  releaseImport();
  assert.equal((await importPromise).ok,true);
 }finally{service.close();global.fetch=originalFetch;fs.rmSync(root,{recursive:true,force:true});}
});
