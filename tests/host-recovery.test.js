'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {Host}=require('../electron/plugin/host'),{attach}=require('../electron/plugin/controller');
function hostWith(replies,timeout=100){
 const writes=[];const h=new Host({responseTimeoutMs:timeout,stateTimeoutMs:timeout,retryDelayMs:1,connect(){
  const s=new EventEmitter();s.setEncoding=()=>{};s.setTimeout=()=>{};s.destroy=()=>{};
  s.write=line=>{writes.push(JSON.parse(line));setImmediate(()=>replies.shift()(s));};
  setImmediate(()=>s.emit('connect'));return s;
 }});h.setPid(1);return {h,writes};
}
const ok=s=>s.emit('data','{"ok":true}\n');
test('abrupt close without end immediately frees queue and never repeats the sent mutation',async()=>{
 const {h,writes}=hostWith([s=>s.emit('close'),ok]);
 const failed=h.request({command:'execute'},'group'),next=h.request({command:'pluginState'},'ocr');
 await assert.rejects(failed,/中断/);assert.equal((await next).ok,true);
 assert.deepEqual(writes.map(w=>w.command),['execute','pluginState']);
});
test('stalled response times out; malformed and subsequent healthy replies are isolated (same work queue)',async()=>{
 const {h,writes}=hostWith([()=>{},s=>s.emit('data','broken\n'),ok],25);
 // All three are work-queue commands so they still run strictly in submission order,
 // unlike the state/work split covered below.
 const results=await Promise.allSettled(['capture','status','selectSame'].map(command=>h.request({command},'layout')));
 assert.deepEqual(results.map(r=>r.status),['rejected','rejected','fulfilled']);assert.equal(writes.length,3);
});
test('a stalled work-queue capture does not block the state queue (P0-2: pluginState still answers promptly)',async()=>{
 const {h,writes}=hostWith([()=>{},ok],200);
 const stuck=h.request({command:'capture'},'layout');
 const state=await h.request({command:'pluginState'},'layout');
 assert.equal(state.ok,true);
 assert.deepEqual(writes.map(w=>w.command),['capture','pluginState']);
 await assert.rejects(stuck,/超时/);
});
test('200 failed/successful cycles leave no pending state requests behind',async()=>{
 const {h,writes}=hostWith(Array.from({length:200},(_,i)=>i%2?ok:s=>s.emit('close')));
 for(let i=0;i<200;i++){
  const a=h.request({command:'pluginState'},'group'),b=h.request({command:'pluginState'},'group');assert.equal(a,b);
  if(i%2)await a;else await assert.rejects(a,/中断/);
  await h.stateQueue;
 }
 assert.equal(h.pending.size,0);assert.equal(writes.length,200);
});
test('per-window IPC routing survives a different focused feature, and requesting real curve tilt follows the live "跟随角度" checkbox, never a stale saved-to-disk value (P1-2)',async()=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
 const old=Host.prototype.request,calls=[],handlers={};Host.prototype.request=async(p,key)=>{calls.push({p,key});return {ok:true,documentToken:'d',page:1,items:[{id:'s',x:0,y:0,w:10,h:10,angle:0}]};};
 const appDataDir=fs.mkdtempSync(path.join(os.tmpdir(),'cdr-tilt-options-'));
 try{
  const c=attach({app:{getPath:()=>appDataDir},ipcMain:{handle:(id,fn)=>handlers[id]=fn},keyForEvent:e=>e.key,getWindow:()=>null});c.host.windowKey='unrelated';
  for(const [channel,payload] of [['plugin:status'],['plugin:locate',{id:'s',page:1,documentToken:'d'}],['plugin:clearDimensions'],['plugin:blackConvert',{}],['plugin:exportImage',{}],['plugin:record',{name:'contents'}],['plugin:preview',{tool:'layout',options:{}}]])await handlers[channel]({key:'center'},payload);
  assert.ok(calls.every(c=>c.key==='center'));
  // "跟随角度" is unchecked by default: geometry.js never reads .angle in that case,
  // so record/preview must not pay for DetectTilt's curve-node walk (P1-2).
  assert.equal(calls.find(c=>c.p.command==='capture').p.tilt,false,'plugin:record must not request real tilt when followAngle was never saved');
  assert.equal(calls.at(-1).p.tilt,false,'layout is not an angle-following tool and never requests tilt');
  calls.length=0;
  // plugin:record used to look up the last-saved-to-disk followAngle option, which races
  // against the renderer's own async save of a just-toggled checkbox (stale reads made
  // "跟随框倾斜角度" flaky). It must now trust only the live value the renderer passes in
  // the record call itself.
  await handlers['plugin:record']({key:'center'},{name:'contents',followAngle:true});
  assert.equal(calls.at(-1).p.tilt,true,'live followAngle:true in the record payload must request real tilt');
  await handlers['plugin:record']({key:'center'},{name:'source',followAngle:true});
  assert.equal(calls.at(-1).p.tilt,true,'source records honor their own live followAngle flag too');
  await handlers['plugin:record']({key:'center'},{name:'contents',followAngle:false});
  assert.equal(calls.at(-1).p.tilt,false,'unchecking follow-angle before recording must not request real tilt');
  const optionsDir=path.join(appDataDir,'CDRToolsPlugin','features','center');fs.mkdirSync(optionsDir,{recursive:true});
  fs.writeFileSync(path.join(optionsDir,'tool-options.json'),JSON.stringify({center:{followAngle:true},replace:{followAngle:false}}));
  await handlers['plugin:record']({key:'center'},{name:'contents'});
  assert.equal(calls.at(-1).p.tilt,false,'a stale saved-to-disk followAngle must never override a record call that omits the live flag');
  await handlers['plugin:preview']({key:'center'},{tool:'center',options:{}});
  assert.equal(calls.at(-1).p.tilt,false,'the live checkbox in options wins over whatever was last saved to disk');
  await handlers['plugin:preview']({key:'center'},{tool:'center',options:{followAngle:true}});
  assert.equal(calls.at(-1).p.tilt,true,'checking 跟随框倾斜角度 and previewing must request real tilt');
 }finally{Host.prototype.request=old;fs.rmSync(appDataDir,{recursive:true,force:true});}
});

// 第六轮 Y3/Y4：管道降级与"忙"的语义。
// 背景：状态管道原来是"一次连不上就永久回落到工作管道"，于是所有轻量命令（每秒一次的
// pluginState、窗口注册）重新排到 45 秒的 execute 后面——这就是用户说的"开久了忽然就卡
// 住、过一会儿又好"。而工作管道 maxInstances=1，execute 期间新连接拿到 ERROR_PIPE_BUSY，
// 原来被当成"连不上"，4.5 秒后报一句"请确认插件已安装"。
function pipeHost({fail,timeout=200}={}){
 const targets=[];
 const h=new Host({responseTimeoutMs:timeout,stateTimeoutMs:timeout,retryDelayMs:1,connect(target){
  targets.push(target);
  const s=new EventEmitter();s.setEncoding=()=>{};s.setTimeout=()=>{};s.destroy=()=>{};
  s.write=()=>setImmediate(()=>s.emit('data','{"ok":true}\n'));
  const error=fail(target,targets.length);
  if(error)setImmediate(()=>s.emit('error',error));
  else setImmediate(()=>s.emit('connect'));
  return s;
 }});h.setPid(1);return {h,targets};
}
const err=code=>Object.assign(new Error(code),{code});
test('Y3: 状态管道的一次瞬时失败不降级，重试的还是状态管道', async()=>{
 // accept 空窗/上一个连接刚断 = ECONNRESET，不是"这条管道不存在"。
 const {h,targets}=pipeHost({fail:(target,n)=>n===1?err('ECONNRESET'):null});
 assert.equal((await h.request({command:'pluginState'},'group')).ok,true);
 assert.deepEqual(targets.map(t=>t.endsWith('-state')),[true,true],'瞬时失败后仍然走状态管道');
 assert.equal(h.statePipeRetryAt,0,'瞬时失败不该记降级');
});
test('Y4: 工作管道忙（EBUSY）是排队，不是连不上——一直等到预算用完才报错，文案说的是实话',async()=>{
 let busy=3;
 // 退避是 100/200/400ms，所以预算要给够——这里测的是"忙会一直重试"，不是超时。
 const {h,targets}=pipeHost({fail:()=>busy-->0?err('EBUSY'):null,timeout:3000});
 assert.equal((await h.request({command:'execute'},'group')).ok,true);
 assert.equal(targets.length,4,'忙就退避重试，不是 5 次（CONNECTION_RETRIES）就放弃');
 // 一直忙下去：重试到这次请求自己的预算用完为止，报的是"CDR 正忙"，不是"插件没装好"。
 const always=pipeHost({fail:()=>err('EBUSY'),timeout:2000});
 await assert.rejects(always.h.request({command:'execute'},'group'),/CDR 正在执行上一个操作/);
 assert.ok(always.targets.length>=5,'预算用完之前一直在重试，实际 '+always.targets.length+' 次');
});

// 第七轮 F1：CDR 侧主动心跳的判定优先于被动的 lastOkAt。
test('主动心跳判定优先于"最近一次回应"这个被动判据',async()=>{
 const {Host}=require('../electron/plugin/host');
 const host=new Host();
 // 刚刚成功回过话（lastOkAt 是新的）——旧判据会说"活着"。
 host.lastOkAt=Date.now();
 assert.equal(host.responsive(),true,'没有心跳数据时退回旧判据');
 // 但 CDR 自己报告界面线程正卡着：必须以它为准。这正是第六轮 Y2 台架里
 // "窗口在 CDR 卡住之后才被唤醒，旧判据当时还显示活着"那个误判。
 host.health={at:Date.now(),busy:true,waitingMs:8000,pluginCommand:'execute'};
 assert.equal(host.responsive(),false,'CDR 报告忙，就不能去碰激活链');
 // 心跳说不忙，即使 lastOkAt 已经过期也算活着。
 host.lastOkAt=Date.now()-999999;
 host.health={at:Date.now(),busy:false,waitingMs:3,pluginCommand:''};
 assert.equal(host.responsive(),true);
 // 心跳数据本身过期了（比如 pluginHealth 连着几拍没答上来）：退回旧判据。
 host.health={at:Date.now()-999999,busy:false,waitingMs:0,pluginCommand:''};
 assert.equal(host.responsive(),false,'心跳过期 + lastOkAt 也过期 = 不安全');
});
test('pluginHealth 走状态管道，拿不到就把缓存清掉',async()=>{
 const {Host}=require('../electron/plugin/host');
 const host=new Host();
 const old=Host.prototype.request;
 try{
  let seen=null;
  Host.prototype.request=async p=>{seen=p;return {ok:true,busy:true,waitingMs:5000,pluginCommand:'capture'};};
  const health=await host.pollHealth();
  assert.equal(seen.command,'pluginHealth');
  assert.equal(health.busy,true);assert.equal(health.pluginCommand,'capture');
  assert.equal(host.responsive(),false);
  // 失败时不能留着旧结论——宁可退回被动判据，也不要拿一份过时的"不忙"去 focus。
  Host.prototype.request=async()=>{throw new Error('管道断了');};
  assert.equal(await host.pollHealth(),null);
  assert.equal(host.health,null);
 }finally{Host.prototype.request=old;}
});
