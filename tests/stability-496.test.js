'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const {applyProviderChanges,withSettingsLock}=require('../electron/plugin/settings-update');
const noop=()=>{},clone=value=>JSON.parse(JSON.stringify(value));
function fn(file,name){const text=fs.readFileSync(path.join(__dirname,'..',file),'utf8'),ast=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true);return ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name).getText(ast);}
function settingsContext(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cdr-settings-496-')),file=path.join(dir,'config.json');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const notifications=[];
 const ctx=vm.createContext({fs,path,process,structuredClone,withSettingsLock,applyProviderChanges,ensureBridgeConfigPath:()=>file,defaultBridgeSettings:()=>({general:{theme:'dark'}}),migrateHub:x=>x,migrateBridgeSettings:x=>x,
  decryptSettings:noop,encryptSettings:noop,encryptSettingsAsync:async()=>{},decryptSettingsAsync:async()=>{},safeStorage:{},pluginDataRoot:dir,registerOcrHotkey:noop,registerProofHotkey:noop,registerSnipHotkey:noop,registerToolHotkeys:noop,
  resultStore:{configure:()=>['old-result']},sendToAllWindows:(...args)=>notifications.push(args)});
 // 第六轮 V1：readBridgeSettings 不再同步解密（同步 DPAPI 会 spawnSync PowerShell，最长
 // 15 秒卡死主进程），改成后台解密 + 广播；写路径单独走 async 的 readBridgeSettingsFresh。
 // 这里把新增的三个函数一并拉进沙箱，并补上它们用到的模块级变量。
 vm.runInContext('let bridgeReadFailed=false,settingsCache=null,settingsStamp="",lastSentSettings="",settingsPending=false,settingsLoading=null;'
  +fn('electron/main.js','deepMerge')+fn('electron/main.js','hasEncryptedToken')+fn('electron/main.js','scheduleSettingsRead')
  +fn('electron/main.js','readBridgeSettingsFresh')+fn('electron/main.js','readBridgeSettings')+fn('electron/main.js','writeBridgeSettings'),ctx);
 // read 现在是异步的：它只排一次后台解密，解密完成才落缓存/发通知。等它 settle 之后
 // 把这次"预热"产生的通知清掉，后面断言的才是写路径自己发出来的那两条。
 const read=async()=>{const value=vm.runInContext('readBridgeSettings()',ctx);await new Promise(resolve=>setImmediate(resolve));notifications.length=0;return value;};
 return {ctx,file,notifications,read,write:()=>vm.runInContext('writeBridgeSettings({general:{theme:"light"}})',ctx)};
}
// writeBridgeSettings and withSettingsLock are async (P0-4: settings saves no longer
// block the main thread on a synchronous PowerShell/DPAPI round trip), so a throw deep
// inside them surfaces as a rejected promise, not a synchronous exception.
test('save re-reads under lock: corrupt or undecryptable config is preserved and retry recovers',async t=>{
 const h=settingsContext(t);fs.writeFileSync(h.file,'{"privateSetting":"keep"}');await h.read();
 fs.writeFileSync(h.file,'{broken');await assert.rejects(h.write,/阻止保存/);assert.equal(fs.readFileSync(h.file,'utf8'),'{broken');
 fs.writeFileSync(h.file,'{"modelHub":{"providers":[{"id":"A","token":"win-dpapi:unreadable"}]}}');const encrypted=fs.readFileSync(h.file,'utf8');await assert.rejects(h.write,/阻止保存/);assert.equal(fs.readFileSync(h.file,'utf8'),encrypted);
 fs.writeFileSync(h.file,'{"privateSetting":"keep"}');await h.write();assert.equal(JSON.parse(fs.readFileSync(h.file)).privateSetting,'keep');assert.equal(JSON.parse(fs.readFileSync(h.file)).general.theme,'light');
 assert.deepEqual(h.notifications[0],['data:evicted',['old-result']]);assert.equal(h.notifications[1][0],'plugin:settings');assert.equal(fs.existsSync(h.file+'.lock'),false);
});
test('first run may save, encryption or rename failure leaves prior file intact',async t=>{
 const h=settingsContext(t);await h.write();const before=fs.readFileSync(h.file,'utf8');
 h.ctx.encryptSettingsAsync=async()=>{throw Error('encrypt failed');};await assert.rejects(h.write,/encrypt failed/);assert.equal(fs.readFileSync(h.file,'utf8'),before);
 h.ctx.encryptSettingsAsync=async()=>{};h.ctx.fs={...fs,renameSync(){throw Error('rename failed');}};await assert.rejects(h.write,/rename failed/);assert.equal(fs.readFileSync(h.file,'utf8'),before);assert.equal(fs.existsSync(h.file+'.lock'),false);
});
test('unreadable path is not treated as first run even when existsSync cannot see it',async t=>{
 const h=settingsContext(t);h.ctx.fs={...fs,statSync(){throw Object.assign(Error('denied'),{code:'EACCES'});},existsSync:()=>false};
 await assert.rejects(vm.runInContext('readBridgeSettingsFresh()',h.ctx),/阻止保存/);
});
// 每窗口配置（窗口位置/缩放/草稿）读写现在带一层按 mtime+size 的缓存，用来省掉"每次写
// 之前先 JSON.parse 一遍整份配置"。features/<key>/ 下这个文件在多个 CDR 实例之间是共享的，
// 所以缓存必须能看见别人写过——无条件的内存缓存会把另一个实例刚写的字段整份盖掉。
test('per-window config cache still picks up another CDR instance writing the same file',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cdr-config-cache-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'electron-config.json');
 // markSync 是 main.js 模块作用域里的取证探针（第六轮 Y1），沙箱里给一个直通实现。
 const ctx=vm.createContext({fs,path,process,Map,markSync:(_name,run)=>run(),defaultConfig:()=>({theme:'light'}),configPathFor:()=>file});
 vm.runInContext('const configCache=new Map();const configReadFailed=new Map();'
  +fn('electron/main.js','configStamp')+fn('electron/main.js','readConfigFor')+fn('electron/main.js','writeConfigFor'),ctx);
 assert.equal(vm.runInContext('writeConfigFor("ocr",{zoom:1.2})',ctx).zoom,1.2);
 assert.equal(vm.runInContext('readConfigFor("ocr")',ctx).zoom,1.2,'本进程刚写的值要读得回来（这一次是缓存命中）');
 // 另一个 CDR 实例直接改了盘上的同一个文件
 fs.writeFileSync(file,JSON.stringify({zoom:1.2,splitRatio:0.4,extra:'from-another-instance'}));
 assert.equal(vm.runInContext('readConfigFor("ocr")',ctx).splitRatio,0.4,'时间戳变了就该重新读盘，而不是给出缓存里的旧值');
 const merged=vm.runInContext('writeConfigFor("ocr",{zoom:1.5})',ctx);
 assert.equal(merged.zoom,1.5);
 assert.equal(merged.extra,'from-another-instance','本进程接下来的写要合并别人的字段，不能抹掉');
 assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).extra,'from-another-instance');
});
test('第七轮 E2：宿主矩形要从物理像素换算成 DIP 之后再用',()=>{
 // CDR 侧是 GetWindowRect 出来的物理像素，Electron 的 setBounds 吃 DIP。150% 缩放下
 // 不换算就会按 1.5 倍坐标去摆收起的标题条，直接飞出屏幕。100% 时两者相等，所以
 // 这条一直没暴露——测试里必须显式造一个非 1 的缩放。
 const ctx=vm.createContext({screen:{screenToDipRect:(_win,r)=>({x:r.x/1.5,y:r.y/1.5,width:r.width/1.5,height:r.height/1.5})}});
 vm.runInContext(fn('electron/main.js','hostRectToDip'),ctx);
 const dip=vm.runInContext('hostRectToDip({x:2880,y:1200,width:1920,height:1080})',ctx);
 assert.deepEqual({...dip},{x:1920,y:800,width:1280,height:720});
 // 拿不到这个 API（非 Windows / 老版本）时原样返回，不能把矩形弄丢。
 const noApi=vm.createContext({screen:{}});
 vm.runInContext(fn('electron/main.js','hostRectToDip'),noApi);
 assert.deepEqual({...vm.runInContext('hostRectToDip({x:10,y:20,width:30,height:40})',noApi)},{x:10,y:20,width:30,height:40});
 // API 抛异常也要退回原值，不能让轮询挂掉。
 const throwing=vm.createContext({screen:{screenToDipRect(){throw new Error('boom');}}});
 vm.runInContext(fn('electron/main.js','hostRectToDip'),throwing);
 assert.deepEqual({...vm.runInContext('hostRectToDip({x:10,y:20,width:30,height:40})',throwing)},{x:10,y:20,width:30,height:40});
 assert.equal(vm.runInContext('hostRectToDip(null)',throwing),null);
});
test('第七轮 D1：读失败之后的保存不能拿默认值覆盖真实配置',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cdr-config-guard-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'electron-config.json');
 // 只在读这一个文件时按 mode 造错，其余 fs 行为原样透传。
 let mode='ok';
 const fakeFs={...fs,readFileSync(target,...rest){
  if(target===file){
   if(mode==='busy')throw Object.assign(new Error('EBUSY: resource busy or locked'),{code:'EBUSY'});
   if(mode==='corrupt')return '{ this is not json';
  }
  return fs.readFileSync(target,...rest);
 }};
 const ctx=vm.createContext({fs:fakeFs,path,process,Map,markSync:(_name,run)=>run(),defaultConfig:()=>({theme:'light'}),configPathFor:()=>file});
 vm.runInContext('const configCache=new Map();const configReadFailed=new Map();'
  +fn('electron/main.js','configStamp')+fn('electron/main.js','readConfigFor')+fn('electron/main.js','writeConfigFor'),ctx);
 // 文件不存在 = 正常首次运行，照写。
 assert.equal(vm.runInContext('writeConfigFor("ocr",{zoom:1.2})',ctx).zoom,1.2);
 vm.runInContext('writeConfigFor("ocr",{draft:{note:"用户写了很长一段草稿"},windowBounds:{x:10,y:20,width:300,height:400}})',ctx);
 const before=fs.readFileSync(file,'utf8');
 // IO 错误（文件被占用/杀软锁着）：这一次写必须跳过，盘上内容一个字节都不能变。
 mode='busy';
 vm.runInContext('configCache.clear()',ctx);   // 绕开缓存，强制读盘
 const skipped=vm.runInContext('writeConfigFor("ocr",{zoom:9})',ctx);
 assert.equal(fs.readFileSync(file,'utf8'),before,'读不出来的时候写入必须跳过，否则草稿和窗口位置就被默认值抹掉了');
 assert.equal(skipped.zoom,undefined,'跳过时返回的是这次读到的内容，不是合并结果');
 // 错误过去了：下一次保存要能正常写回，并且保留原有字段。
 mode='ok';
 vm.runInContext('configCache.clear()',ctx);
 const recovered=vm.runInContext('writeConfigFor("ocr",{zoom:1.5})',ctx);
 assert.equal(recovered.zoom,1.5,'瞬时错误过去之后要能恢复保存');
 assert.equal(recovered.draft.note,'用户写了很长一段草稿','原有字段还在');
 // 第七轮 G3：跳过写的时候，返回值必须是"上一次读到的真实内容"，不能是 defaultConfig()
 // ——渲染进程的 config:write 会把返回值当成"现在的配置"用，给它一份默认值等于骗它。
 mode='busy';
 vm.runInContext('configCache.clear()',ctx);
 const returned=vm.runInContext('writeConfigFor("ocr",{zoom:7})',ctx);
 assert.equal(returned.theme,'light');
 mode='ok';
 vm.runInContext('readConfigFor("ocr")',ctx);   // 先读成功一次，缓存里存下真实内容
 // 缓存是按 mtime+size 命中的：文件没变时它会直接挡住读，读根本不会失败（这本身是
 // 好性质）。要走到"读失败但缓存还在"那一路，必须先让 stamp 变掉制造一次未命中。
 fs.appendFileSync(file,' ');
 mode='busy';
 const withCache=vm.runInContext('writeConfigFor("ocr",{zoom:7})',ctx);
 assert.equal(withCache.draft.note,'用户写了很长一段草稿','跳过时要返回缓存里那份真实配置，不是 defaultConfig()');
 assert.equal(withCache.zoom,1.5,'不能带上这次没写成功的修改');
 mode='ok';
 // JSON 已经损坏：文件内容本来就没救了，这时候覆盖才是恢复，不该继续跳过。
 mode='corrupt';
 vm.runInContext('configCache.clear()',ctx);
 assert.equal(vm.runInContext('writeConfigFor("ocr",{zoom:2})',ctx).zoom,2,'损坏的 JSON 应该被覆盖修复，而不是永远拒绝保存');
});
test('live settings lock rejects overlapping writer and releases after an error',async t=>{
 const h=settingsContext(t);
 await withSettingsLock(h.file,async()=>{await assert.rejects(withSettingsLock(h.file,noop),/正在.*保存/);});
 await assert.rejects(withSettingsLock(h.file,()=>{throw Error('failed');}),/failed/);assert.equal(fs.existsSync(h.file+'.lock'),false);
});
test('provider patches preserve unrelated edits and reject same-field conflicts atomically',()=>{
 const settings={modelHub:{providers:[{id:'A',name:'A',apiUrl:'new URL',token:'saved'},{id:'B',name:'B'}]}};
 const result=applyProviderChanges(settings,[{id:'A',values:{name:'edited A'},base:{name:'A'}},{id:'B',values:{name:'edited B'},base:{name:'B'}}]);
 assert.equal(result[0].apiUrl,'new URL');assert.equal(result[0].token,'saved');assert.equal(result[1].name,'edited B');
 assert.throws(()=>applyProviderChanges(settings,[{id:'B',values:{name:'edited B'},base:{name:'B'}},{id:'A',values:{apiUrl:'my URL'},base:{apiUrl:'stale URL'}}]),/其他窗口修改/);
 assert.equal(settings.modelHub.providers[1].name,'B');
});
function modelContext(){
 const providers=[{id:'A',name:'A',protocol:'openai',apiUrl:'urlA',token:'',models:[]},{id:'B',name:'B',protocol:'openai',apiUrl:'urlB',token:'',models:[]}];let settings={modelHub:{providers:structuredClone(providers)}};
 const ctx=vm.createContext({structuredClone,hubDraft:{providers:structuredClone(providers)},hubBaseline:structuredClone(providers),hubProviderId:'B',hubInitialIds:new Set(['A','B']),hubSaveQueue:Promise.resolve(),bridgeSettings:settings,
  storeHubProvider:noop,refreshHubPickers:noop,renderHubProvider:noop,window:{cdrBridge:{providersSave:async changes=>{settings={modelHub:{providers:applyProviderChanges(settings,clone(changes))}};return {ok:true,settings};}}}});
 for(const name of ['providerChanges','persistHubProviders','fetchHubProvider'])vm.runInContext(fn('electron/renderer/model-ui.js',name),ctx);
 return {ctx,get settings(){return settings;}};
}
test('editing A then switching to B saves both providers, including new providers',async()=>{
 const h=modelContext();h.ctx.hubDraft.providers[0].name='edited A';h.ctx.hubDraft.providers[1].name='edited B';h.ctx.hubDraft.providers.push({id:'C',name:'C',protocol:'paddle',apiUrl:'urlC',token:'',models:[]});
 await vm.runInContext('persistHubProviders()',h.ctx);assert.deepEqual(h.settings.modelHub.providers.map(p=>p.name),['edited A','edited B','C']);
});
test('typing during provider save survives the response and can be saved next',async()=>{
 const h=modelContext();let complete;
 h.ctx.window.cdrBridge.providersSave=changes=>new Promise(resolve=>{complete=()=>resolve({ok:true,settings:{modelHub:{providers:applyProviderChanges(h.settings,clone(changes))}}});});
 h.ctx.hubDraft.providers[0].name='submitted';const pending=vm.runInContext('persistHubProviders()',h.ctx);await Promise.resolve();h.ctx.hubDraft.providers[0].name='typed later';complete();await pending;
 assert.equal(h.ctx.hubDraft.providers[0].name,'typed later');assert.equal(h.ctx.hubBaseline[0].name,'submitted');
});
test('late model list belongs to the requested provider, and changed credentials reject it',async()=>{
 const h=modelContext();let complete;h.ctx.window.cdrBridge.hubListModels=()=>new Promise(resolve=>{complete=resolve;});
 const pending=vm.runInContext('fetchHubProvider("A")',h.ctx);h.ctx.hubProviderId='B';complete({ok:true,models:[{id:'model-A'}]});await pending;
 assert.equal(h.ctx.hubDraft.providers[0].models[0].id,'model-A');assert.equal(h.ctx.hubDraft.providers[1].models.length,0);
 const stale=vm.runInContext('fetchHubProvider("A")',h.ctx);h.ctx.hubDraft.providers[0].apiUrl='changed';complete({ok:true,models:[{id:'stale'}]});await assert.rejects(stale,/参数已修改/);assert.equal(h.ctx.hubDraft.providers[0].models[0].id,'model-A');
});
test('shortcut OCR cannot reopen the window or deliver a result after history clear',async()=>{
 let opened=0,delivered=0;const store={generation:0,put(_kind,_result,_png,generation){return {canceled:generation!==this.generation};}};
 const ctx=vm.createContext({taskBusy:new Map(),Buffer,resultStore:store,captureSelectionPng:async()=>Buffer.from('mock'),recognizeOcrBase64:async()=>{store.generation++;return {ok:true};},pluginController:{host:{request:async()=>opened++}},featureWindows:new Map([['ocr',{win:{isDestroyed:()=>false,webContents:{isLoading:()=>false,send:()=>delivered++}}}]]),dialog:{showErrorBox:noop},setTimeout});
 vm.runInContext(fn('electron/main.js','snipHotkeyToOcr'),ctx);await vm.runInContext('snipHotkeyToOcr()',ctx);assert.equal(opened,0);assert.equal(delivered,0);assert.equal(ctx.taskBusy.has('ocr'),false);
});
test('P0-3: an in-flight OCR capture does not lock out a concurrent 图校 capture',async()=>{
 // P2-5c: captureAndRecognizeOcr now only holds taskBusy across the screenshot-framing
 // step (captureSelectionPng) — recognition itself is queued and fire-and-forget. Model
 // the shared captureSelectionPng as call-count-based: the first (OCR's) call stays
 // pending until released; later calls (图校's, and OCR's own retry attempt) resolve
 // immediately — same as the real function, which opens an independent snip window
 // per call rather than sharing one in-flight promise across features.
 let releaseOcrFraming,captureSelectionPngCalls=0;
 const ctx=vm.createContext({
  taskBusy:new Map(),Buffer,
  resultStore:{generation:1,put:()=>({ok:true})},
  ocrConfig:()=>({apiUrl:'https://example.test',token:'t'}),
  proofConfig:()=>({apiUrl:'https://example.test',token:'t'}),
  captureSelectionPng:()=>{captureSelectionPngCalls++;return captureSelectionPngCalls===1?new Promise(resolve=>{releaseOcrFraming=resolve;}):Promise.resolve(Buffer.from('mock-png'));},
  queueOcrRecognize:()=>{},
  queueProofReview:()=>{},
  crypto:{randomUUID:()=>'id-1'},
 });
 vm.runInContext(fn('electron/main.js','captureAndRecognizeOcr')+fn('electron/main.js','captureProofSelection'),ctx);
 const ocrPending=vm.runInContext('captureAndRecognizeOcr()',ctx);
 // taskBusy.set('ocr',true) runs synchronously before captureAndRecognizeOcr's first
 // await, so the lock is already visible the instant the call above returns.
 assert.equal(ctx.taskBusy.get('ocr'),true);assert.equal(ctx.taskBusy.has('proof'),false);
 const proofResult=await vm.runInContext('captureProofSelection()',ctx);
 assert.equal(proofResult.ok,true,'图校 must not be blocked by an in-flight, unrelated OCR capture (the pre-P0-3 global taskBusy flag did exactly this)');
 const busyOcrAgain=await vm.runInContext('captureAndRecognizeOcr()',ctx);
 assert.match(busyOcrAgain.error,/正在处理截图/,'a second concurrent capture on the SAME feature must still be rejected');
 releaseOcrFraming(Buffer.from('mock-png'));
 const ocrResult=await ocrPending;assert.equal(ocrResult.ok,true);
 assert.equal(ctx.taskBusy.has('ocr'),false);assert.equal(ctx.taskBusy.has('proof'),false);
});
// 上面那条守的是"OCR 正在识别时，图校仍然能开始截图"（taskBusy 按功能分开）。这条守的是
// 另一半：框选遮罩全局只有一个而且是复用的，两次框选同时挂上去会共用同一次拖拽结果、
// 并且互相把对方要隐藏的功能窗口提前恢复出来（拍进第二张图里）。所以"正在框选"期间
// 必须拒绝第二次；框选一结束（识别还在后台跑）就应该能立刻再截一次。
test('only one framing overlay at a time; a finished framing immediately allows the next',async()=>{
 let cores=0,releaseFirst;
 const shown=[];
 const win=name=>({isDestroyed:()=>false,isVisible:()=>true,hide(){shown.push('hide:'+name);},showInactive(){shown.push('show:'+name);},webContents:{invalidate(){}}});
 const ctx=vm.createContext({
  featureWindows:new Map([['ocr',{win:win('ocr'),lifecycle:{reveal(){}}}]]),
  withTimeout:(_ms,run)=>run(),
  captureSelectionPngCore:()=>{cores++;return cores===1?new Promise(resolve=>{releaseFirst=resolve;}):Promise.resolve(Buffer.from('second'));},
  markSync:(_name,run)=>run(),
  // 第六轮 AB：截图结束后会请 CDR 把前台还回来（pluginFocus/pluginHostFocus）。
  pluginController:{host:{request:async()=>({ok:true})}},
 });
 vm.runInContext('let snipInFlight=false;'+fn('electron/main.js','captureSelectionPng'),ctx);
 const first=vm.runInContext('captureSelectionPng()',ctx);
 await assert.rejects(vm.runInContext('captureSelectionPng()',ctx),/已经有一次框选截图在进行中/);
 assert.equal(cores,1,'第二次连 core 都不该进');
 releaseFirst(Buffer.from('first'));
 assert.equal((await first).toString(),'first');
 assert.equal((await vm.runInContext('captureSelectionPng()',ctx)).toString(),'second','框选结束后立刻可以再来一次');
 assert.deepEqual(shown,['hide:ocr','show:ocr','hide:ocr','show:ocr'],'每次框选都要把可见的功能窗口藏起来再原样恢复');
});
test('failed shortcut registration is retried on the next save',()=>{
 let calls=0;const ctx=vm.createContext({snipHotkeyRegistered:'',snipHotkeyToOcr:noop,globalShortcut:{unregister:noop,register:()=>++calls===2},ensureSnipWindow:async()=>{}});vm.runInContext(fn('electron/main.js','registerSnipHotkey'),ctx);
 vm.runInContext('registerSnipHotkey({general:{snipShortcut:"F8"}})',ctx);assert.equal(ctx.snipHotkeyRegistered,'');vm.runInContext('registerSnipHotkey({general:{snipShortcut:"F8"}})',ctx);assert.equal(ctx.snipHotkeyRegistered,'F8');
});
test('unrelated screen captures cannot prefill CDR text or overwrite a manual edit',async()=>{
 const entry={blocks:[{text:'screen from A',find:'typed manually'}]};let reads=0;const ctx=vm.createContext({ocrResults:[entry],window:{cdrBridge:{readCdrText:async()=>{reads++;return {ok:true,items:[{text:'unrelated B'}]};}}}});
 vm.runInContext(fn('electron/renderer/renderer.js','prefillOcrFindText'),ctx);await vm.runInContext('prefillOcrFindText()',ctx);assert.equal(reads,0);assert.equal(entry.blocks[0].find,'typed manually');
});
