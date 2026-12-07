'use strict';
// 第六轮 Y7：主线程被同步调用占住时，它自己的 setInterval 不会 fire——"卡了多久"只能由
// 另一条线程来测。这条测试真的把主线程堵死，验证 worker 仍然把这次停顿记了下来。
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {startStallWatchdog,startExternalWatchdog}=require('../electron/plugin/stall-watchdog');
test('看门狗在主线程被同步阻塞时仍然记下停顿（弹窗关掉，只验日志）',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cdr-watchdog-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const logFile=path.join(dir,'runtime-stall.log');
 const watchdog=startStallWatchdog({logFile,beatMs:50,logMs:400,noticeMs:1e9,notify:false});
 t.after(()=>watchdog.stop());
 await new Promise(resolve=>setTimeout(resolve,300));   // 先让心跳跑起来
 // 主线程同步自旋 1.2 秒：这期间任何 setTimeout/setInterval 都不会跑。
 const until=Date.now()+1200;while(Date.now()<until);
 await new Promise(resolve=>setTimeout(resolve,600));   // 给 worker 时间落盘 + 记录恢复
 const log=fs.existsSync(logFile)?fs.readFileSync(logFile,'utf8'):'';
 assert.match(log,/看门狗：主线程已经 \d+ms 没有心跳/,'停顿必须被 worker 记下来，实际日志：'+JSON.stringify(log));
 assert.match(log,/看门狗：主线程已恢复/,'恢复也要记一笔，否则日志里只有半截故事');
});

// 第七轮 G2：看门狗自身的可靠性。
test('看门狗留下启动痕迹，并且报告自己起不来',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cdr-watchdog-boot-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const logFile=path.join(dir,'runtime-stall.log');
 const watchdog=startStallWatchdog({logFile,beatMs:50,logMs:400,noticeMs:1e9,notify:false});
 t.after(()=>watchdog.stop());
 await new Promise(resolve=>setTimeout(resolve,400));
 const log=fs.readFileSync(logFile,'utf8');
 // 有了这一行，下一次"日志里什么都没有"就能立刻分清：是旧构建、还是它没起来。
 assert.match(log,/看门狗已启动 [|] pid=[0-9]+/,'启动痕迹是全案性价比最高的一行，实际日志：'+JSON.stringify(log));
 assert.equal(watchdog.isReady(),true,'worker 应当已经回报就绪');
 // worker 起不来时，主线程必须自己记一笔——原来 worker.on('error') 是空函数，全吞。
 const problems=[];
 const failing=startStallWatchdog({logFile,beatMs:50,logMs:400,noticeMs:1e9,notify:false,
  onProblem:line=>problems.push(line),
  Worker:class{constructor(){setImmediate(()=>this._error&&this._error(new Error('起不来')));}
   unref(){}terminate(){}
   on(event,cb){if(event==='error')this._error=cb;}}});
 t.after(()=>failing.stop());
 await new Promise(resolve=>setTimeout(resolve,100));
 assert.ok(problems.some(line=>/看门狗线程出错.*起不来/.test(line)),'worker 启动失败必须留下痕迹，实际：'+JSON.stringify(problems));
 assert.match(fs.readFileSync(logFile,'utf8'),/看门狗线程出错/,'而且要落盘，不能只在内存里');
});
test('心跳时间戳用 BigInt64，不会在 24.8 天后溢出',async t=>{
 // 原来是 Int32Array 存毫秒：跑满 2^31ms（约 24.8 天）翻负，之后每一拍算出来的 late
 // 都是天文数字，会直接误弹"要不要强制结束插件"的框。
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cdr-watchdog-int-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let captured=null;
 const watchdog=startStallWatchdog({logFile:path.join(dir,'x.log'),beatMs:50,logMs:400,noticeMs:1e9,notify:false,
  Worker:class{constructor(_file,options){captured=options.workerData;}unref(){}terminate(){}on(){}}});
 t.after(()=>watchdog.stop());
 assert.equal(captured.buffer.byteLength,8,'8 字节 = BigInt64，不是 4 字节的 Int32');
 const beat=new BigInt64Array(captured.buffer);
 // 超过 Int32 上限的值必须能存得下、读得回。
 const big=BigInt(2**31+5000);
 Atomics.store(beat,0,big);
 assert.equal(Atomics.load(beat,0),big);
 assert.ok(Number(Atomics.load(beat,0))>0,'读回来必须还是正数，Int32 在这里会翻负');
});

// 第七轮 H5：进程外看门狗。
test('worker 把心跳写进文件给进程外的看门狗读',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cdr-beat-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const logFile=path.join(dir,'runtime-stall.log');
 const watchdog=startStallWatchdog({logFile,beatMs:50,logMs:400,noticeMs:1e9,notify:false});
 t.after(()=>watchdog.stop());
 const beatFile=logFile+'.beat-'+process.pid;
 for(let i=0;i<40&&!fs.existsSync(beatFile);i++)await new Promise(r=>setTimeout(r,50));
 assert.ok(fs.existsSync(beatFile),'心跳文件必须被写出来，否则进程外的看门狗永远读不到东西');
 assert.match(fs.readFileSync(beatFile,'utf8'),/^[0-9]+$/,'内容是"主线程晚了多少毫秒"的纯数字');
 // 主线程同步堵住 1.2 秒：文件里的数字必须涨上去（进程外据此判定停顿）。
 const until=Date.now()+1200;while(Date.now()<until);
 await new Promise(r=>setTimeout(r,300));
 assert.ok(Number(fs.readFileSync(beatFile,'utf8'))>0,'主线程卡住时这个值要涨起来');
});
test('找不到 exe 时安静跳过，不影响任何功能',()=>{
 assert.equal(startExternalWatchdog({logFile:'x',exePath:'',dumpDir:'y'}),null);
 assert.equal(startExternalWatchdog({logFile:'x',exePath:path.join(os.tmpdir(),'绝对不存在.exe'),dumpDir:'y'}),null);
});
test('拉起进程外看门狗时传对参数',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cdr-ext-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const exe=path.join(dir,'fake.exe');fs.writeFileSync(exe,'');
 let seen=null;
 const child=startExternalWatchdog({logFile:path.join(dir,'s.log'),exePath:exe,dumpDir:path.join(dir,'dumps'),timeoutMs:12345,
  spawn:(file,args,options)=>{seen={file,args,options};return {unref(){}};}});
 assert.ok(child);
 assert.equal(seen.file,exe);
 assert.ok(seen.args.includes('--pid='+process.pid),'必须守着当前主进程');
 assert.ok(seen.args.some(a=>a.startsWith('--beat=')&&a.endsWith('.beat-'+process.pid)),'心跳文件路径要和 worker 写的那个一致');
 assert.ok(seen.args.includes('--timeout=12345'));
 assert.equal(seen.options.detached,true,'必须脱离父进程——主进程崩了它还得活着抓现场');
 assert.equal(seen.options.windowsHide,true,'不能给用户弹一个黑框');
});

test('启动时清掉已死进程留下的心跳/停顿标记，活着的和自己的都不动',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cdr-sweep-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const logFile=path.join(dir,'runtime-stall.log');
 // 造一个必然不存在的 pid（不用 99999999 这种可能被占的小数字）。
 const deadPid=2147480000;
 const dead=logFile+'.beat-'+deadPid, deadFlag=logFile+'.stalling-'+deadPid;
 const alive=logFile+'.beat-'+process.pid;   // 当前进程，活着
 const unrelated=path.join(dir,'runtime-stall.log.1');
 for(const f of [dead,deadFlag,unrelated])fs.writeFileSync(f,'0');
 const watchdog=startStallWatchdog({logFile,beatMs:50,logMs:400,noticeMs:1e9,notify:false});
 t.after(()=>watchdog.stop());
 for(let i=0;i<40&&!fs.existsSync(alive);i++)await new Promise(r=>setTimeout(r,50));
 assert.equal(fs.existsSync(dead),false,'已死进程的心跳文件必须被清掉——它每次启动都会新增一个，不清就一直堆');
 assert.equal(fs.existsSync(deadFlag),false,'已死进程的停顿标记也一样');
 assert.equal(fs.existsSync(alive),true,'自己这一份不能删');
 assert.equal(fs.existsSync(unrelated),true,'前缀不匹配的文件一个都不许碰');
});
