'use strict';
const net = require('node:net');
const CONNECTION_RETRIES = 5, RETRY_DELAY_MS = 900;
// 第六轮 Y3：状态管道连不上时的退避。ENOENT 才可能是"这条管道根本不存在"（老 DLL），
// 退避着重试；瞬时错误（accept 空窗、上一个连接刚断）绝不降级——一次瞬时失败就永久
// 回落到工作管道，正是"开久了忽然就卡"的机制。
const STATE_PIPE_BACKOFF_MS = 30000, STATE_PIPE_BACKOFF_MAX_MS = 300000, STATE_PIPE_TRANSIENT_MS = 100;
// 第六轮 Y4：工作管道 maxInstances=1，一次 execute 期间新连接拿到的是 ERROR_PIPE_BUSY
// （libuv 映射成 EBUSY），这是"排队"，不是"连不上"。原来两者混在一起：5×900ms 之后报
// 一句"请确认插件已安装、CDR Tools 工具栏可见"——一次正常的排队被说成了装错了。
const BUSY_BACKOFF_MS = 100, BUSY_BACKOFF_MAX_MS = 1000;
const BUSY_HELP = 'CDR 正在执行上一个操作，一直没有轮到这次请求。请等当前操作结束后再试；如果 CDR 长时间没有反应，可以在 CDR Tools 工具栏上右键「重启插件」。';
const CONNECTION_HELP = '与 CDR 的连接还没准备好：请确认目标 CDR 已打开且顶部能看到“CDR Tools”工具栏（视图 → 工具栏 → CDR Tools）。刚安装或更新插件后需要完全退出并重启 CDR；多个 CDR 同时打开时，请从要操作的那个 CDR 里打开本功能。';
// Lightweight state/lifecycle commands never touch the document and CDR answers them
// almost instantly. They run on their own queue with a short timeout so one window's
// slow capture/execute (workQueue, up to responseTimeoutMs) never delays another
// window's pluginState poll behind it — that shared single-file queue was the cause of
// every window's toolbar going unresponsive while one window was busy.
// 第六轮 V5：pluginWindow 也进来了——它只写一个 HWND 并做一次 SetOwner，不碰文档，却因为
// 排在 45s 的工作队列上，成了"新窗口注册被一次 execute 堵住 → 半开的壳 → 点了没反应"的
// 直接原因。名单要和 native/Docker.cs 的 StatePipeCommands 保持一致。
// 第六轮 Y2：pluginFocus 也在这条名单里——它只做一次 SetForegroundWindow，不碰文档，
// 而且必须由 CDR 自己的界面线程来做（运行时这边自己 focus 会被反向卡住，见 Docker.cs）。
const STATE_COMMANDS = new Set(['pluginState','pluginHello','pluginActivate','pluginEditing','pluginHidden','pluginClosed','pluginWindow','pluginFocus','pluginHostFocus','pluginHealth']);
// CDR 的界面线程多久没有回过话，就当它忙着/卡着。2 秒是拍出来的：状态管道的轮询是
// 1000ms 一次，两拍没回来就足够说明问题，而正常机器上一次状态往返是几毫秒。
const HOST_RESPONSIVE_MS = 2000;
class Host {
  constructor({connect=net.createConnection,responseTimeoutMs=45000,stateTimeoutMs=5000,retryDelayMs=RETRY_DELAY_MS}={}) { this.pid = null; this.token = ''; this.stateQueue = Promise.resolve(); this.workQueue = Promise.resolve(); this.pending=new Map();this.epochs=new Map();this.connect=connect;this.responseTimeoutMs=responseTimeoutMs;this.stateTimeoutMs=stateTimeoutMs;this.retryDelayMs=retryDelayMs;this.workInFlight=0; /* P4-2(d)-3: read by main.js's stall heartbeat log */
    // 第六轮 Y2：最近一次收到 CDR 回应的时刻——回的是错误也算，能回话就说明它的界面
    // 线程刚刚跑过我们的东西，而这正是这个时间戳要证明的事。窗口的 show()/focus() 作用
    // 在属窗上，要 owner（CDR 主窗）线程配合才能返回（台架实测宿主阻塞 30 秒时 show()
    // 同步卡了 28.5 秒），所以这类操作之前要拿它当判据。不需要任何 FFI。
    this.lastOkAt=0;
    // 第六轮 V5：状态管道（CdrTools-<pid>-state）连不上一次就永久回落到主管道。
    // 第六轮 Y3：这里原来是 statePipeMissing（一次连不上就永久回落）。改成"什么时候可以
    // 再试一次"，降级从此是可恢复的。
    this.statePipeRetryAt=0;this.statePipeFailures=0;
    // 第七轮 F1：CDR 侧主动心跳的判定结果（{at, busy, waitingMs, pluginCommand}）。
    // 见下面 responsive() 的注释。
    this.health=null; }
  // 第七轮 F1：向 CDR 问一次"你的界面线程现在忙不忙"。这条命令在 CDR 那边由**管道线程
  // 就地回答，不进 dispatcher**，所以 UI 线程正卡着的时候它照样答得上来——这正是它存在
  // 的意义。调用方（main.js 的 hostStateTick）不需要 await 它的结果。
  async pollHealth(){
    try{
      const result=await this.request({command:'pluginHealth'});
      this.health=result&&result.ok?{at:Date.now(),busy:!!result.busy,waitingMs:Number(result.waitingMs)||0,pluginCommand:String(result.pluginCommand||'')}:null;
    }catch{ this.health=null; }
    return this.health;
  }
  // 第六轮 Y2：true = CDR 刚刚还在正常回话，可以安全地做会走激活链的窗口操作。
  // 从没成功过（lastOkAt=0）时返回 false：宁可少抢一次焦点，也不要冒着冻住整个主进程
  // 的风险去 focus 一个 owner 可能已经卡住的窗口。
  //
  // 第七轮 F1：优先用 CDR 侧的**主动**心跳判定（pollHealth）。原来只有 lastOkAt 这个
  // 被动判据——"最近一次收到回应的时间"，它滞后，而且第六轮 Y2 的台架实测里明确误判过：
  // 窗口是在 CDR 卡住之后 1.5 秒才被唤醒的，那一刻 lastOkAt 还在 2 秒窗口内、判定"活着"，
  // 于是照样去 focus，照样同步卡了 28.5 秒。
  // CDR 那边是后台线程每秒往 UI 线程投一个空操作测延迟（Docker.cs 的 StartStallWatch），
  // 由管道线程不经 dispatcher 直接回报，卡住期间也答得上来。拿不到就退回旧判据。
  responsive() {
    const health=this.health;
    if(health&&Date.now()-health.at<HOST_RESPONSIVE_MS)return !health.busy;
    return this.lastOkAt > 0 && Date.now() - this.lastOkAt < HOST_RESPONSIVE_MS;
  }
  setPid(pid) { if (!/^\d{1,10}$/.test(String(pid))) throw new Error('无效的 CDR 实例'); this.pid = Number(pid); }
  cancelWindow(key){this.epochs.set(key,(this.epochs.get(key)||0)+1);}
  request(payload, windowKeyOverride) {
    const pid = this.pid;
    const key=windowKeyOverride||this.windowKey,queuedAt=Date.now();
    const epoch=this.epochs.get(key)||0;const canceled=()=>payload.command!=='pluginClosed'&&epoch!==(this.epochs.get(key)||0);
    const coalesce=payload.command==='pluginState'?payload.command+':'+key:null;
    if(coalesce&&this.pending.has(coalesce))return this.pending.get(coalesce);
    if (!pid) return Promise.reject(new Error('请安装插件后，从 CDR 顶部的 CDR Tools 工具栏打开功能页面'));
    const isState=STATE_COMMANDS.has(payload.command);
    const queue=isState?this.stateQueue:this.workQueue;
    const next = queue.then(() => new Promise((resolve, reject) => {
      if(!isState)this.workInFlight++;
      // 第六轮 Y4：整次请求的预算。管道忙（EBUSY）时一直重试到预算用完，而不是 5 次就
      // 放弃——排队本来就该等，等不到才是错误。
      const budgetEnd=Date.now()+(isState?this.stateTimeoutMs:this.responseTimeoutMs);
      let busyAttempts=0;
      if(canceled())return reject(new Error('功能窗口已关闭，待执行请求已取消'));
      if(Date.now()-queuedAt>10000)return reject(new Error('CDR 忙碌，请求已过期且未执行；请待 CDR 恢复后重试'));
      // The pipe server accepts one connection per request and CDR startup can be slow;
      // transient ENOENT/PIPEBUSY right after launch is normal, so retry a few times
      // before surfacing the not-connected error.
      let attempts = 0;
      const attempt = () => {
        if(canceled())return reject(new Error('功能窗口已关闭，待执行请求已取消'));
        attempts++;
        // 第六轮 V5：轻量命令走独立的状态管道，不再排在一次 execute 的 accept 后面。
        // 老版本 DLL 没有这条管道，连不上就退到主管道——绝不能因为它不存在而打不开功能。
        // 第六轮 Y3：这个降级是**有期限**的（statePipeRetryAt），到期自己会再探一次；
        // 原来是一个一旦置真就永不复位的布尔量。
        const useStatePipe = isState && Date.now() >= this.statePipeRetryAt;
        const socket = this.connect(`\\\\.\\pipe\\CdrTools-${pid}${useStatePipe?'-state':''}`); let buffer = '', completed = false, sent=false;
        const timeoutMs=isState?this.stateTimeoutMs:this.responseTimeoutMs;
        const deadline=setTimeout(()=>finish(new Error('CDR 响应超时，请检查对话框；操作结果不确定时请先检查画布')),timeoutMs);
        socket.setEncoding('utf8');
        const finish = (error, value) => { if (completed) return; completed = true;clearTimeout(deadline); socket.destroy(); if(!error){this.lastOkAt=Date.now();if(useStatePipe)this.statePipeFailures=0;} error ? reject(error) : resolve(value); };
        const retry = (error) => {
          if(completed)return;completed=true;clearTimeout(deadline);
          socket.destroy();
          // 第六轮 Y4：管道忙 ≠ 管道不存在。忙就是排队，退避着一直等到这次请求的预算用完。
          if(error&&error.code==='EBUSY'){
            busyAttempts++;
            const wait=Math.min(BUSY_BACKOFF_MAX_MS,BUSY_BACKOFF_MS*Math.pow(2,Math.min(busyAttempts-1,4)));
            if(Date.now()+wait<budgetEnd){attempts--;setTimeout(attempt,wait);return;}
            return reject(new Error(BUSY_HELP));
          }
          // 第六轮 Y3：只有 ENOENT 才当"这条状态管道不存在"，并且是可恢复的降级——退避
          // 到期后自己会再探一次。瞬时错误不降级，原管道过 100ms 再来。
          if(useStatePipe){
            if(error&&error.code==='ENOENT'){
              this.statePipeFailures++;
              const backoff=Math.min(STATE_PIPE_BACKOFF_MAX_MS,STATE_PIPE_BACKOFF_MS*Math.pow(2,Math.min(this.statePipeFailures-1,4)));
              this.statePipeRetryAt=Date.now()+backoff;
              // 下一次 attempt 换的是另一条管道（主管道），不用为一条不存在的管道白等。
              if(attempts<CONNECTION_RETRIES){setTimeout(attempt,0);return;}
            } else if(attempts<CONNECTION_RETRIES){setTimeout(attempt,STATE_PIPE_TRANSIENT_MS);return;}
            return reject(new Error(CONNECTION_HELP));
          }
          if (attempts < CONNECTION_RETRIES) setTimeout(attempt, this.retryDelayMs);
          else reject(new Error(CONNECTION_HELP));
        };
        socket.setTimeout(timeoutMs, () => finish(new Error('CDR 响应超时，请检查是否有对话框阻塞，执行状态不确定时先检查画布，不要重复执行')));
        socket.on('connect', () => {if(canceled())return finish(new Error('功能窗口已关闭，待执行请求已取消'));try{const line=JSON.stringify({...payload, sessionToken:this.token, windowKey:key, runtimePid:process.pid})+'\n';sent=true;socket.write(line);}catch(error){finish(error);}});
        socket.on('error', error => { if (sent) finish(new Error('CDR 连接中断，未自动重试，请检查画布：' + error.message)); else retry(error); });
        socket.on('data', chunk => { if(completed)return;buffer += chunk.toString('utf8'); if (buffer.length > 8 * 1024 * 1024) return finish(new Error('响应过大')); if (buffer.includes('\n')) { try { const result = JSON.parse(buffer.slice(0, buffer.indexOf('\n'))); this.lastOkAt=Date.now(); finish(result.ok ? null : new Error(result.error), result); } catch (e) { finish(e); } } });
        socket.on('end', () => { if (!completed) finish(new Error('CDR 连接已关闭，请检查画布后重试')); });
        socket.on('close', () => { if (!completed) finish(new Error('CDR 连接已中断，请检查画布后重试')); });
      };
      attempt();
    }));
    if(isState)this.stateQueue=next.catch(()=>{});else{this.workQueue=next.catch(()=>{});next.finally(()=>{this.workInFlight--;}).catch(()=>{});}
    if(coalesce){this.pending.set(coalesce,next);next.finally(()=>{if(this.pending.get(coalesce)===next)this.pending.delete(coalesce);}).catch(()=>{});}return next;
  }
}
module.exports = { Host };
