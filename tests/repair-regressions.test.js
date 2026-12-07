const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Host}=require('../electron/plugin/host'),{attach}=require('../electron/plugin/controller');
const credentials=require('../electron/plugin/credential-store'),{supportsImageOutput}=require('../electron/plugin/image-models');
test('center records only content and captures the selected frames at execution',async()=>{
 const old=Host.prototype.request,handlers={},dir=fs.mkdtempSync(path.join(os.tmpdir(),'cdr-center-'));let selection=[{id:'content',x:0,y:0,w:10,h:10,angle:20}],execution;
 Host.prototype.request=async p=>p.command==='capture'?{ok:true,documentToken:'doc',page:1,items:selection}:(execution=p,{ok:true});
 try{attach({app:{getPath:()=>dir},ipcMain:{handle:(id,fn)=>handlers[id]=fn}});await handlers['plugin:record'](null,{name:'contents'});selection=[{id:'frame',x:100,y:100,w:30,h:30,angle:35}];const r=await handlers['plugin:execute'](null,{tool:'center',options:{followAngle:true}});assert.equal(r.ok,true);assert.equal(execution.plan.moves[0].frameId,'frame');assert.equal(execution.plan.moves[0].targetAngle,35,'第六轮 AB：发的是目标框的绝对角度（35），不再是差值（35−20=15）——源对象记录时的角度会过期，拿它算差值就是入框时对时错的来源');}finally{Host.prototype.request=old;fs.rmSync(dir,{recursive:true,force:true});}
});
test('center keeps upside-down content upside-down through the record → execute path',async()=>{
 // 第七轮 A1（2026-09-10 反馈"跟随角度需要分为朝上和朝下，按照读取内容计算"）：
 // 记录的内容本身是倒着的（180°），入一个 35° 的框，应该落在 35+180 = -145，
 // 而不是被强行转正到 35。走的是和上面那条同一条 record → execute 真实链路。
 const old=Host.prototype.request,handlers={},dir=fs.mkdtempSync(path.join(os.tmpdir(),'cdr-flip-'));
 let selection=[{id:'content',x:0,y:0,w:10,h:10,angle:180}],execution;
 Host.prototype.request=async p=>p.command==='capture'?{ok:true,documentToken:'doc',page:1,items:selection}:(execution=p,{ok:true});
 try{
  attach({app:{getPath:()=>dir},ipcMain:{handle:(id,fn)=>handlers[id]=fn}});
  await handlers['plugin:record'](null,{name:'contents',followAngle:true});
  selection=[{id:'frame',x:100,y:100,w:30,h:30,angle:35}];
  const r=await handlers['plugin:execute'](null,{tool:'center',options:{followAngle:true}});
  assert.equal(r.ok,true);
  assert.equal(execution.plan.moves[0].targetAngle,-145,'倒着的内容跟随 35° 的框，落在 35+180，不被转正');
 }finally{Host.prototype.request=old;fs.rmSync(dir,{recursive:true,force:true});}
});
test('encrypted credentials cannot be sent as API keys',()=>{for(const token of ['dpapi:v10','win-dpapi:abc'])assert.throws(()=>credentials.requireToken(token),/解密/);assert.equal(credentials.requireToken(' Bearer real-key '),'real-key');});
test('Windows credentials survive an unrelated Electron profile', {skip:process.platform!=='win32'},()=>{const s={models:[{token:'regression-only-key'}]};credentials.encryptSettings(s);assert.match(s.models[0].token,/^win-dpapi:/);credentials.decryptSettings(s,{safeStorage:{decryptString(){throw Error('different profile');}},root:os.tmpdir()});assert.equal(s.models[0].token,'regression-only-key');});
test('generic models cannot reach image endpoints',()=>{assert.equal(supportsImageOutput('openai','gpt-5.6-terra'),false);assert.equal(supportsImageOutput('gemini','gemini-3.8-flash'),false);assert.equal(supportsImageOutput('openai','gpt-image-2'),true);assert.equal(supportsImageOutput('gemini','gemini-3.1-flash-image'),true);});
test('full API endpoint settings normalize to image edits',()=>{const {endpoint}=require('../electron/plugin/image-generation');for(const suffix of ['responses','chat/completions','models','images/generations'])assert.equal(endpoint({apiUrl:'https://example.test/v1/'+suffix,token:'key',model:'image'}).pathname,'/v1/images/edits');});
