'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const {EventEmitter}=require('node:events'),{PassThrough,Writable}=require('node:stream'),realChildProcess=require('node:child_process'),crypto=require('node:crypto');
const {withSettingsLock,applyProviderChanges}=require('../electron/plugin/settings-update');
function fnFromFile(file,name){const text=fs.readFileSync(path.join(__dirname,'..',file),'utf8'),ast=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true);return ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name).getText(ast);}
const filename=path.join(__dirname,'../electron/plugin/credential-store.js');
function load(childProcess){const module={exports:{}};vm.runInNewContext(fs.readFileSync(filename,'utf8'),{module,require:name=>name==='child_process'?childProcess:require(name),__dirname:path.dirname(filename),Buffer,setTimeout,clearTimeout},{filename});return module.exports;}
const b64=value=>Buffer.from(value).toString('base64');
function fakeProtection({delay=15,respond}={}){
 const calls=[];
 function result(request){return respond?respond(request):request.values.map(value=>request.mode==='encrypt'?b64('sealed:'+value):Buffer.from(value,'base64').toString().replace(/^sealed:/,''));}
 const cp={spawnSync(_exe,_args,options){const request=JSON.parse(options.input);calls.push({kind:'sync',...request});return {status:0,stdout:JSON.stringify(result(request))};},spawn(_exe,args,options){
  const child=new EventEmitter();child.stdout=new PassThrough();child.kill=()=>true;
  child.stdin=new Writable({write(chunk,_encoding,done){const request=JSON.parse(chunk.toString());calls.push({kind:'async',...request,args,options});setTimeout(()=>{child.stdout.end(JSON.stringify(result(request)));child.emit('close',0);},delay);done();}});
  return child;
 }};
 return {store:load(cp),calls};
}
test('unchanged settings reuse ciphertext; only a changed credential is encrypted',async t=>{
 const {store,calls}=fakeProtection();const initial={models:[{token:'fake-first'},{token:'fake-second'},{token:'fake-first'}]};await store.encryptSettingsAsync(initial);
 assert.equal(calls.length,1);assert.equal(calls[0].values.length,2);assert.equal(initial.models[0].token,initial.models[2].token);
 const start=performance.now();for(let i=0;i<100;i++){const saved={models:[{token:'fake-first'},{token:'fake-second'}],fontSize:i};await store.encryptSettingsAsync(saved);assert.equal(saved.models[0].token,initial.models[0].token);}
 assert.equal(calls.length,1);t.diagnostic(`100 repeated saves: ${(performance.now()-start).toFixed(1)} ms, 0 additional PowerShell processes`);
 const changed={models:[{token:'fake-first'},{token:'fake-third'}]};await store.encryptSettingsAsync(changed);assert.equal(calls.length,2);assert.equal(calls[1].values.length,1);
 assert.equal(calls[0].options.windowsHide,true);assert.equal(calls[0].args.some(value=>value.includes('fake-first')),false);
});
test('encryption stays asynchronous and overlapping requests share one process',async()=>{
 const {store,calls}=fakeProtection({delay:40});let ticks=0;const timer=setInterval(()=>ticks++,2);
 try{await Promise.all(Array.from({length:20},()=>store.encryptSettingsAsync({token:'fake-shared'})));}finally{clearInterval(timer);}
 assert.equal(calls.length,1);assert.ok(ticks>=2,'event loop should keep processing timers while protection runs');
});
test('cold decryption primes both caches for later reads and unrelated saves',async()=>{
 const {store,calls}=fakeProtection();const original='win-dpapi:'+b64('sealed:'+b64('fake-loaded'));
 const copies=Array.from({length:12},()=>({token:original}));await Promise.all(copies.map(s=>store.decryptSettingsAsync(s)));
 assert.equal(calls.length,1);assert.ok(copies.every(s=>s.token==='fake-loaded'));
 await store.encryptSettingsAsync(copies[0]);assert.equal(copies[0].token,original);assert.equal(calls.length,1);
 const fresh={token:original};await store.decryptSettingsAsync(fresh);assert.equal(fresh.token,'fake-loaded');assert.equal(calls.length,1);
});
test('partial decryption failure is explicit and leaves every original token intact',async()=>{
 let failed=true;const {store,calls}=fakeProtection({respond:request=>request.values.map((_value,i)=>failed&&i===1?null:b64('fake-ok-'+i))});
 const settings={models:[{token:'win-dpapi:'+b64('cipher-1')},{token:'win-dpapi:'+b64('cipher-2')}]},before=JSON.stringify(settings);
 await assert.rejects(store.decryptSettingsAsync(settings),/无法解密.*原配置已保留/);assert.equal(JSON.stringify(settings),before);
 failed=false;await store.decryptSettingsAsync(settings);assert.equal(calls.length,2);assert.deepEqual(settings.models.map(s=>s.token),['fake-ok-0','fake-ok-1']);
});
test('invalid or incomplete protection output cannot alter settings',async()=>{
 for(const respond of [()=>[b64('sealed'),null],()=>[b64('sealed')],()=>({value:'wrong shape'})]){
  const {store}=fakeProtection({respond}),settings={models:[{token:'fake-a'},{token:'fake-b'}]},before=JSON.stringify(settings);
  await assert.rejects(store.encryptSettingsAsync(settings),/密钥/);assert.equal(JSON.stringify(settings),before);
 }
 const {store}=fakeProtection({respond:()=>[b64(Buffer.from([255,254]))]});const settings={token:'win-dpapi:'+b64('cipher')};await assert.rejects(store.decryptSettingsAsync(settings),/解密/);assert.match(settings.token,/^win-dpapi:/);
});
test('legacy Electron ciphertext migrates through safeStorage and failure stays atomic',async()=>{
 const {store,calls}=fakeProtection();const legacy='dpapi:'+b64('legacy-cipher'),settings={token:legacy};let attempts=0;
 await store.decryptSettingsAsync(settings,{safeStorage:{decryptString(){attempts++;return 'fake-legacy';}}});assert.equal(settings.token,'fake-legacy');assert.equal(calls.length,0);
 const again={token:legacy};await store.decryptSettingsAsync(again,{safeStorage:{decryptString(){throw Error('should use memory cache');}}});assert.equal(attempts,1);
 await store.encryptSettingsAsync(settings);assert.match(settings.token,/^win-dpapi:/);assert.equal(calls.length,1);
 const invalid={models:[{token:legacy},{token:'dpapi:'+b64('broken')}]},before=JSON.stringify(invalid);await assert.rejects(store.decryptSettingsAsync(invalid),/解密/);assert.equal(JSON.stringify(invalid),before);
});
test('legacy v10 AES credential migrates using its old profile master key asynchronously',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cdr-credential-async-'));assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir())+path.sep+'cdr-credential-async-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const oldProfile=path.join(dir,'hosts','old-profile');fs.mkdirSync(oldProfile,{recursive:true});const secret=crypto.randomBytes(32),iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',secret,iv);
 const body=Buffer.concat([cipher.update('fake-old-profile-token'),cipher.final()]);const legacy='dpapi:'+Buffer.concat([Buffer.from('v10'),iv,body,cipher.getAuthTag()]).toString('base64');
 fs.writeFileSync(path.join(oldProfile,'Local State'),JSON.stringify({os_crypt:{encrypted_key:Buffer.concat([Buffer.from('DPAPI'),Buffer.from('sealed:'+secret.toString('base64'))]).toString('base64')}}));
 const {store,calls}=fakeProtection(),settings={models:[{token:legacy},{token:legacy}]};await store.decryptSettingsAsync(settings,{root:dir,safeStorage:{decryptString(){throw Error('profile changed');}}});
 assert.ok(settings.models.every(model=>model.token==='fake-old-profile-token'));assert.equal(calls.length,1);assert.equal(calls[0].kind,'async');assert.equal(calls[0].values.length,1);
 await store.encryptSettingsAsync(settings);assert.ok(settings.models.every(model=>model.token.startsWith('win-dpapi:')));assert.equal(calls.length,2);
});
test('spawn failure is explicit and does not leave a stuck pending operation',async()=>{
 let attempts=0;const store=load({spawn(){attempts++;throw Error('private details must not leak');}}),settings={token:'fake-unavailable'};
 for(let i=0;i<2;i++)await assert.rejects(store.encryptSettingsAsync(settings),error=>/Windows 密钥保护不可用/.test(error.message)&&!error.message.includes('private details'));
 assert.equal(attempts,2);assert.equal(settings.token,'fake-unavailable');
});
test('large batches stay correct when the bounded cache evicts early entries',async()=>{
 const {store}=fakeProtection();for(const asyncMode of [true,false]){const settings={models:Array.from({length:300},(_,i)=>({token:'fake-large-'+asyncMode+'-'+i}))};const original=JSON.stringify(settings);
  if(asyncMode)await store.encryptSettingsAsync(settings);else store.encryptSettings(settings);assert.ok(settings.models.every(s=>s.token?.startsWith('win-dpapi:')));
  if(asyncMode)await store.decryptSettingsAsync(settings);else store.decryptSettings(settings);assert.equal(JSON.stringify(settings),original);
 }
});
test('encrypted token with whitespace or Bearer prefix never reaches an API',()=>{
 const {store}=fakeProtection();for(const value of [' win-dpapi:abc ','Bearer dpapi:abc','Bearer   ',' '])assert.throws(()=>store.requireToken(value),/解密/);
 assert.equal(store.requireToken(' Bearer fake-plain '),'fake-plain');
});
test('real Windows DPAPI remains responsive and works from a cold module', {skip:process.platform!=='win32'},async t=>{
 let launches=0,ticks=0;const cp={...realChildProcess,spawn(...args){launches++;return realChildProcess.spawn(...args);}};
 const encryptor=load(cp),settings={token:'regression-async-only-fake-key'},timer=setInterval(()=>ticks++,5);const start=performance.now();
 try{await encryptor.encryptSettingsAsync(settings);const decryptor=load(cp);await decryptor.decryptSettingsAsync(settings,{root:os.tmpdir(),safeStorage:{decryptString(){throw Error('different profile');}}});
  assert.equal(settings.token,'regression-async-only-fake-key');assert.equal(launches,2);assert.ok(ticks>2);
  const repeatedStart=performance.now();for(let i=0;i<100;i++)await decryptor.encryptSettingsAsync({token:settings.token});assert.equal(launches,2);
  t.diagnostic(`Windows cold encrypt + cold decrypt: ${(performance.now()-start).toFixed(0)} ms; event-loop ticks: ${ticks}; 100 cached saves: ${(performance.now()-repeatedStart).toFixed(1)} ms; extra processes: 0`);
 }finally{clearInterval(timer);}
});
test('main.js writeBridgeSettings never calls spawnSync: saving settings must not freeze the main thread',async t=>{
 let spawnSyncCalls=0;
 const cp={spawnSync(){spawnSyncCalls++;throw Error('writeBridgeSettings must not use the synchronous DPAPI path');},spawn(_exe,_args,options){
  const child=new EventEmitter();child.stdout=new PassThrough();child.kill=()=>true;
  child.stdin=new Writable({write(chunk,_encoding,done){
   const request=JSON.parse(chunk.toString());
   const values=request.values.map(value=>request.mode==='encrypt'?b64('sealed:'+value):Buffer.from(value,'base64').toString().replace(/^sealed:/,''));
   setTimeout(()=>{child.stdout.end(JSON.stringify(values));child.emit('close',0);},5);done();
  }});
  return child;
 }};
 const store=load(cp);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cdr-write-async-')),file=path.join(dir,'config.json');
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const notifications=[];
 const ctx=vm.createContext({fs,path,process,structuredClone,withSettingsLock,applyProviderChanges,
  ensureBridgeConfigPath:()=>file,defaultBridgeSettings:()=>({general:{theme:'dark'},modelHub:{providers:[],selections:{}}}),migrateHub:x=>x,migrateBridgeSettings:x=>x,
  decryptSettings:store.decryptSettings,encryptSettings:()=>{throw Error('synchronous encryptSettings must not be called from the save path');},
  decryptSettingsAsync:store.decryptSettingsAsync,encryptSettingsAsync:store.encryptSettingsAsync,
  safeStorage:{},pluginDataRoot:dir,registerSnipHotkey:()=>{},registerToolHotkeys:()=>{},
  resultStore:{configure:()=>[]},sendToAllWindows:(...args)=>notifications.push(args)});
 vm.runInContext('let bridgeReadFailed=false,settingsCache=null,settingsStamp="",lastSentSettings="",settingsPending=false,settingsLoading=null;'
  +fnFromFile('electron/main.js','deepMerge')+fnFromFile('electron/main.js','hasEncryptedToken')+fnFromFile('electron/main.js','scheduleSettingsRead')
  +fnFromFile('electron/main.js','readBridgeSettingsFresh')+fnFromFile('electron/main.js','readBridgeSettings')+fnFromFile('electron/main.js','writeBridgeSettings'),ctx);
 const first=await vm.runInContext('writeBridgeSettings({modelHub:{providers:[{id:"A",name:"A",token:"brand-new-plain-key"}]}})',ctx);
 assert.equal(spawnSyncCalls,0,'first save (a fresh, never-before-seen token) must encrypt through the async spawn path');
 assert.equal(first.modelHub.providers[0].token,'brand-new-plain-key','the in-memory cache keeps the plain token; only the file on disk is encrypted');
 const onDisk=JSON.parse(fs.readFileSync(file,'utf8'));
 assert.match(onDisk.modelHub.providers[0].token,/^win-dpapi:/);
 const second=await vm.runInContext('writeBridgeSettings({general:{theme:"light"}})',ctx);
 assert.equal(spawnSyncCalls,0,'a later save must not need a synchronous DPAPI round trip either, once the credential cache is warm');
 assert.equal(second.general.theme,'light');
 assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).modelHub.providers[0].token,onDisk.modelHub.providers[0].token);
});
test('main.js readBridgeSettings never blocks the main process on a slow DPAPI round trip',async t=>{
 let spawnSyncCalls=0;
 const cp={spawnSync(){spawnSyncCalls++;throw Error('the cold-start read must not use the synchronous DPAPI path');},spawn(_exe,_args,options){
  const child=new EventEmitter();child.stdout=new PassThrough();child.kill=()=>true;
  child.stdin=new Writable({write(chunk,_encoding,done){
   const request=JSON.parse(chunk.toString());
   const values=request.values.map(value=>request.mode==='encrypt'?b64('sealed:'+value):Buffer.from(value,'base64').toString().replace(/^sealed:/,''));
   setTimeout(()=>{child.stdout.end(JSON.stringify(values));child.emit('close',0);},30);done();
  }});
  return child;
 }};
 const store=load(cp);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cdr-cold-start-')),file=path.join(dir,'config.json');
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 // Simulate a config file already on disk from a previous run, holding an encrypted token.
 fs.writeFileSync(file,JSON.stringify({modelHub:{providers:[{id:'A',name:'A',token:'win-dpapi:'+b64('sealed:'+b64('previously-saved-key'))}]}}));
 const notifications=[];
 const ctx=vm.createContext({fs,path,process,structuredClone,
  ensureBridgeConfigPath:()=>file,defaultBridgeSettings:()=>({general:{theme:'dark'},modelHub:{providers:[],selections:{}}}),migrateHub:x=>x,migrateBridgeSettings:x=>x,
  decryptSettings:store.decryptSettings,decryptSettingsAsync:store.decryptSettingsAsync,
  safeStorage:{},pluginDataRoot:dir,resultStore:{configure:()=>[]},lastSentSettings:'',
  sendToAllWindows:(...args)=>notifications.push(args)});
 vm.runInContext('let bridgeReadFailed=false,settingsCache=null,settingsStamp="",settingsPending=false,settingsLoading=null;'
  +fnFromFile('electron/main.js','deepMerge')+fnFromFile('electron/main.js','hasEncryptedToken')
  +fnFromFile('electron/main.js','scheduleSettingsRead')+fnFromFile('electron/main.js','readBridgeSettings'),ctx);
 // 第六轮 V1：这条保证从"只有冷启动的第一次"扩大到"每一次读"——同步 DPAPI 会
 // spawnSync 一个 PowerShell（最长 15s），而 readBridgeSettings 挂在窗口激活、
 // bridge:settingsGet 这些热路径上，真机日志里那次 86 秒的主进程停顿就是这么来的。
 const cold=vm.runInContext('readBridgeSettings()',ctx);
 assert.equal(spawnSyncCalls,0,'a plain read must return synchronously without touching spawnSync');
 assert.equal(cold.modelHub.providers.length,0,'defaults are returned immediately, before the real (encrypted) settings are decrypted');
 for(let i=0;i<50&&!notifications.length;i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(notifications.length,1,'the real settings are pushed once the background decrypt completes');
 assert.equal(notifications[0][0],'plugin:settings');
 assert.equal(notifications[0][1].modelHub.providers[0].token,'previously-saved-key');
 assert.equal(spawnSyncCalls,0,'the background decrypt must use the async spawn path too');
});
