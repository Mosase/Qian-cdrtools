'use strict';
const assert=require('node:assert/strict');
async function run(context){
 const {createWindow,activateFeatureWindow,retireFeatureWindow,featureWindows,host,toggleFeatureCollapse,collapsedBars,screen}=context;
 const old=host.request,states={},registrations=[];const wait=ms=>new Promise(r=>setTimeout(r,ms));
 host.request=async(p,key)=>{
  key=key||host.windowKey;const state=states[key]||{ok:true,panel:'tools',tool:key,revision:1,action:0,theme:'light'};
  if(p.command==='pluginWindow'){states[key]=state;registrations.push(key);return state;}
  if(p.command==='pluginState')return {...state,windows:states};
  if(p.command==='pluginClosed')delete states[key];
  return {ok:true};
 };
 try{
  for(const key of ['same','layout','dimensions']){await createWindow({panel:'tools',tool:key,windowKey:key});await activateFeatureWindow(key);for(let n=0;n<40;n++){if(await featureWindows.get(key).win.webContents.executeJavaScript(`document.body.classList.contains('cdr-embedded')&&!!document.querySelector('#hubReload')`))break;await wait(50);}}
  for(let round=0;round<30;round++)for(const key of ['same','layout','dimensions']){const e=featureWindows.get(key);e.lifecycle.hide();assert.equal(e.win.isVisible(),false);e.lifecycle.reveal();assert.equal(e.win.isVisible(),true);}
  console.log('PASS 90 real Electron feature close/reopen cycles');
  const layout=featureWindows.get('layout').win;
  await layout.webContents.executeJavaScript(`window.cdrBridge.settingsSave({general:{fontSize:18,fontFamily:'Arial'}})`);await wait(100);
  for(const key of ['same','layout','dimensions']){const detail=await featureWindows.get(key).win.webContents.executeJavaScript(`({computed:getComputedStyle(document.querySelector('#toolExecute')).fontSize,root:document.documentElement.style.getPropertyValue('--content-font-size'),saved:bridgeSettings.general.fontSize,body:document.body.className,alert:document.querySelector('[role=alert]')?.textContent})`);assert.equal(detail.computed,'18px',JSON.stringify({key,...detail}));}
  await layout.webContents.executeJavaScript(`window.cdrBridge.settingsSave({general:{fontSize:14,fontFamily:'Microsoft YaHei UI'}})`);
  console.log('PASS saved font size updates all three open feature windows');
  const entry=featureWindows.get('same');entry.lifecycle.hide();states.same={...states.same,revision:2};
  for(let n=0;n<30&&!entry.win.isVisible();n++)await wait(100);
  assert.equal(entry.win.isVisible(),true,'state polling recovers a missed native show message');
  for(let round=0;round<3;round++){featureWindows.get('same').lifecycle.hide();retireFeatureWindow('same');assert.equal(featureWindows.has('same'),false);await createWindow({panel:'tools',tool:'same',windowKey:'same'});await activateFeatureWindow('same');assert.equal(featureWindows.get('same').win.isVisible(),true);}
  assert.equal(registrations.filter(k=>k==='same').length,4);
  console.log('PASS missed show message recovery and three recycle/recreate cycles');

  // 第六轮 AA5：非 dock 路径的"最小化"。这些窗口是 frame:true + skipTaskbar:true 的属窗，
  // 真的 minimize 之后没有任务栏按钮、找不回来；现在改成收起成只剩标题栏、吸附左下角，
  // 再点一次还原（和 dock 那边同一套语义）。
  const barEntry=featureWindows.get('layout');
  // dock 模式下 entry.win 是 DockManager 的门面对象（没有 getBounds），收起走的是
  // dock.js 的 toggleCollapse，由 tests/dock-ui.js 覆盖。这一段只测非 dock 那条路。
  if(typeof barEntry.win.getBounds==='function'){
  if(!barEntry.win.isVisible())barEntry.lifecycle.reveal();
  const beforeBar=barEntry.win.getBounds();
  assert.equal(toggleFeatureCollapse('layout'),true,'AA5: 收起要成功');
  const collapsed=barEntry.win.getBounds();
  const area=screen.getDisplayMatching(collapsed).workArea;
  assert.ok(collapsed.height<beforeBar.height,`AA5: 收起后要比原来矮，实得 ${collapsed.height}（原 ${beforeBar.height}）`);
  assert.ok(Math.abs(collapsed.x-(area.x+8))<=2,`AA5: 要吸附在左边缘，x=${collapsed.x}，工作区左边 ${area.x}`);
  assert.ok(collapsed.y+collapsed.height>area.y+area.height-60,`AA5: 要贴在底部，y=${collapsed.y} 高 ${collapsed.height}`);
  assert.equal(collapsedBars.has('layout'),true,'AA5: 收起状态要有记录');
  toggleFeatureCollapse('layout');
  assert.deepEqual(barEntry.win.getBounds(),beforeBar,'AA5: 再点一次要完整还原位置和大小');
  // 收起状态下点工具栏（lifecycle.reveal）必须自动展开，而不是把一条空条提到前面。
  toggleFeatureCollapse('layout');
  assert.equal(collapsedBars.has('layout'),true,'sanity: 又收起了');
  barEntry.lifecycle.reveal();
  assert.equal(collapsedBars.has('layout'),false,'AA5: reveal() 要自动展开收起的窗口');
  assert.deepEqual(barEntry.win.getBounds(),beforeBar,'AA5: reveal() 展开后也要回到原来的几何');
  console.log('PASS AA5 非 dock 窗口最小化 = 收到左下角的标题条，再点一次/点工具栏都能还原');
  }
 }finally{for(const key of ['same','layout','dimensions']){const e=featureWindows.get(key);if(e)retireFeatureWindow(key);}host.request=old;}
}
module.exports={run};
