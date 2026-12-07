'use strict';
const {app}=require('electron');
const {markSync}=require('./stall-log');
const SHOW_FEATURE=0x8001,HOST_RECYCLE=0x8002,WAKE_POLL=0x8003;
// Closing a feature window only hides it for instant reopening. A hidden window that
// stays unused is recycled so resident Electron processes do not pile up (the CDR side
// also enforces an LRU cap); the CDR toolbar relaunches the feature on demand.
const IDLE_RECYCLE_MS=15*60*1000;
function attachWindowLifecycle(win,{save=()=>{},hidden=()=>{},onRecycle=null,onWake=null,key='window',hostResponsive=()=>true,requestHostFocus=()=>null,beforeReveal=()=>{}}={}){
 let recovering=false,lastCrash=0,recycleTimer=null;
  // With a shared backend, recycling destroys this window only; the default quits the app.
  // onRecycle runs first so the host learns the HWND is going away while it still exists.
  const recycle=()=>{if(onRecycle){try{onRecycle();}catch{}}else{try{win.destroy();}catch{}app.quit();}};
 const cancelRecycle=()=>{if(recycleTimer){clearTimeout(recycleTimer);recycleTimer=null;}};
 const scheduleRecycle=()=>{
  cancelRecycle();
  recycleTimer=setTimeout(()=>{
   recycleTimer=null;
   if(win.isDestroyed()||win.isVisible()||win.isMinimized())return;
   recycle();
  },IDLE_RECYCLE_MS);
  recycleTimer.unref?.();
 };
 // The CDR host asks hidden windows to exit when too many are parked or too idle.
 win.hookWindowMessage(HOST_RECYCLE,()=>setImmediate(()=>{if(!win.isDestroyed()&&!win.isVisible())recycle();}));
 // 第六轮 Y1/Y2：这几个调用（restore/show/focus）作用在**属窗**上——owner 是 CDR 主窗，
 // 见 Docker.cs 的 SetOwner。Windows 的激活链要 owner 线程配合，CDR 的 UI 线程一忙，它们
 // 就在这里同步等下去，把整个主进程的事件循环一起冻住（所有功能窗口一起「点什么都没
 // 反应」）。台架实测（tests/FreezeHarness.cs，宿主 UI 线程阻塞 30s）：
 //     慢块=show:dock:group 28507ms
 // 所以：show() 换成 showInactive()（SW_SHOWNOACTIVATE，不抢前台、不走激活链），focus()
 // 只在 CDR 刚刚还在回话时才做，而且推迟到下一个事件循环——真要卡，也先让这一拍的
 // IPC 处理完，别把它们一起搭进去。属窗本来就永远在 owner 之上，不 focus 也看得见。
 const reveal=()=>{
  if(win.isDestroyed())return;
  // 第六轮 AA5：收起成标题条的窗口，点工具栏要先展开，而不是只把一条空条提到前面
  // （dock 那边由 showKey 做同一件事）。
  try{beforeReveal();}catch{}
  if(win.webContents.isCrashed()&&!recovering){recovering=true;win.webContents.reload();}
  if(win.isMinimized())markSync('restore:'+key,()=>win.restore());
  markSync('showInactive:'+key,()=>win.showInactive());
  // 提到前台这件事交给 CDR 自己那条线程做（Docker.cs 的 pluginFocus）——它忙的时候这条
  // 命令根本轮不上，超时了事，这边一秒都不用等。老 DLL 不认识这条命令会回错误，而"能
  // 回错误"恰好证明它的界面线程刚刚是活的，这时候自己 focus 一次是安全的。
  const focusRequest=requestHostFocus();
  if(focusRequest)focusRequest.catch(()=>{if(!win.isDestroyed()&&hostResponsive())markSync('focus:'+key,()=>win.focus());});
  // Use Electron for both visibility and sizing. Win32 ShowWindow does not update Chromium's hidden state.
  const [width,height]=win.getContentSize();win.setContentSize(width,height);
  win.webContents.invalidate();
 };
 win.hookWindowMessage(SHOW_FEATURE,()=>setImmediate(reveal));
 win.hookWindowMessage(WAKE_POLL,()=>setImmediate(()=>{try{onWake?.();}catch{}}));
 win.on('show',cancelRecycle);
 win.on('hide',scheduleRecycle);
 win.on('closed',cancelRecycle);
 win.webContents.on('did-finish-load',()=>{recovering=false;});
 win.webContents.on('render-process-gone',()=>{
  const now=Date.now(),retry=now-lastCrash>30000;lastCrash=now;
  if(retry&&!recovering){recovering=true;setImmediate(()=>{if(!win.isDestroyed())win.webContents.reload();});}
 });
 return {reveal,hide(){save();win.hide();hidden();}};
}
module.exports={SHOW_FEATURE,HOST_RECYCLE,WAKE_POLL,attachWindowLifecycle};
