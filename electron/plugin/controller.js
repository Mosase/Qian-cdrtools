'use strict';
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { Host } = require('./host');
const geometry = require('./geometry');
const { cleanToolOptions } = require('./store');
const { titles: FEATURE_TITLES } = require('./features');
// One shared backend process hosts every feature window. All per-feature state
// (launch info, recorded selections, preview, tool options) is keyed by the
// calling window's windowKey so windows never see each other's work.
function attach({ app, ipcMain, dialog, root, keyForEvent, getWindow }) {
  const host = new Host();
  const argKey=(process.argv.find(v=>v.startsWith('--window-key='))||'').split('=')[1];
  const stateByWindow = new Map(); // key -> {launch, records, preview, optionsPath}
  function windowKeyOf(event){
    const fromEvent=keyForEvent?keyForEvent(event):null;
    return fromEvent||argKey||'group';
  }
  function stateFor(key){
    let state=stateByWindow.get(key);
    if(!state){state={launch:{panel:['tools','calc','check','proof','ocr','imagegen','settings'].includes(key)?key:'tools',tool:key&&['same','group','layout','replace','center','dimensions','unify','black','export'].includes(key)?key:'group',pid:host.pid},records:{},preview:null,optionsPath:path.join(app.getPath('appData'),'CDRToolsPlugin','features',key,'tool-options.json')};stateByWindow.set(key,state);}
    return state;
  }
  const optionsStamp=file=>{const stat=fs.statSync(file);return stat.mtimeMs+':'+stat.size;};
  function getOptions(state) {
    // 参数输入停 250ms 就存一次，每次保存前都要读盘 + JSON.parse + 逐工具清洗。按
    // mtime+size 缓存跳过这一段；但 features/<key>/tool-options.json 在多个 CDR 实例
    // 之间是共享的，所以不能无条件用内存里那份——时间戳变了就重新读，正常合并。
    let stamp='';
    try{stamp=optionsStamp(state.optionsPath);}catch{stamp='';}
    if(state.options&&state.optionsStamp===stamp)return state.options;
    let options={};
    try {
      const legacy=path.join(app.getPath('appData'),'CDRToolsPlugin','tool-options.json');
      const stored=JSON.parse(fs.readFileSync(fs.existsSync(state.optionsPath)?state.optionsPath:legacy,'utf8'));
      for(const [tool,value] of Object.entries(stored))try{options[tool]=cleanToolOptions(tool,value);}catch{}
    } catch { options={}; }
    state.optionsStamp=stamp;
    return state.options=options;
  }
  function handle(channel, fn) { ipcMain.handle(channel,async (event,...args) => { try { return await fn(event,...args); } catch(e) { return { ok:false,error:e.message }; } }); }
  const names=FEATURE_TITLES;
  function updateLaunch(info, key, win) {
    const state=stateFor(key||argKey||'group');
    state.launch={...state.launch,...info};
    const target=win||getWindow();
    if(!target||target.isDestroyed())return;
    try{
      target.setTitle('千 · '+(names[state.launch.panel==='tools'?state.launch.tool:state.launch.panel]||'功能'));
      const contents=target.webContents;
      if(!contents||contents.isDestroyed())return;
      contents.send('plugin:launch',state.launch);
      contents.invalidate();
    }catch{}
  }
  function processArgs(args) {
    const value = key => String(args.find(s=>s.startsWith(`--${key}=`)) || '').split('=').slice(1).join('=');
    const pid = value('cdr-pid');
    if (pid && host.pid && Number(pid)!==host.pid) throw new Error('插件窗口不能切换到其他 CDR 实例');
    host.windowKey=value('window-key');
    if (pid) { host.setPid(pid); host.token=value('cdr-session'); }
    const panel=value('panel');
    const launch = { panel:['tools','calc','check','proof','ocr','imagegen','settings'].includes(panel)?panel:'tools', tool:value('tool') || 'group', pid:host.pid };
    const key=host.windowKey||argKey||'group';
    stateFor(key).launch=launch;
    getWindow()?.webContents.send('plugin:launch',launch);
  }
  handle('plugin:launch',event=>stateFor(windowKeyOf(event)).launch);
  handle('plugin:toolbarGet',event=>host.request({command:'toolbarGet'},windowKeyOf(event)));
  handle('plugin:toolbarSave',(event,items)=>host.request({command:'toolbarSave',items},windowKeyOf(event)));
  handle('plugin:open',(event,payload)=>host.request({command:'pluginOpen',panel:String(payload.panel),tool:String(payload.tool||'')},windowKeyOf(event)));
  handle('plugin:rendered',(event,payload)=>host.request({command:'pluginRendered',revision:payload.revision,feature:payload.feature},windowKeyOf(event)));
  handle('plugin:viewReady',(event)=>host.request({command:'pluginViewReady'},windowKeyOf(event)));
  handle('plugin:fault',(event,message)=>host.request({command:'pluginFault',error:String(message).slice(0,800)},windowKeyOf(event)));
  handle('plugin:status',event=>host.request({command:'status'},windowKeyOf(event)));
  handle('plugin:readText',(event,scope)=>host.request({command:'text',scope:['page','selection','document'].includes(scope)?scope:'page'},windowKeyOf(event)));
  handle('plugin:locate',(event,payload)=>host.request({command:'locate',id:String(payload.id),page:Number(payload.page),documentToken:String(payload.documentToken)},windowKeyOf(event)));
  handle('plugin:record',async (event,payload)=>{
    if (!['sample','source','contents','frames'].includes(payload.name)) throw new Error('无效记录');
    const key=windowKeyOf(event),epoch=host.epochs.get(key)||0;
    // 真实倾斜角只在用户勾选了"跟随角度"时才会被 center/replace 用到（geometry.js 里
    // 未勾选时完全不读 angle 字段），默认不勾选是常态，不要为此白付出遍历曲线节点的代价。
    // followAngle 直接取自渲染进程调用时传来的复选框实时状态，不再读盘上次保存的
    // 选项——保存是另一个异步 IPC，读盘值可能还是勾选前的旧值，导致"跟随框倾斜角度"
    // 时好时坏。
    const needsTilt=(payload.name==='contents'||payload.name==='source')&&!!payload.followAngle;
    const result = await host.request({command:'capture',scope:'selection',tilt:needsTilt},key);
    if((host.epochs.get(key)||0)!==epoch)throw Error('窗口已关闭，记录已取消');
    if (!result.items.length) throw new Error('请先在 CDR 选择对象');
    if (['sample','source'].includes(payload.name) && result.items.length !== 1) throw new Error('源元素/样本必须只选一个对象（可为一个群组）');
    const state=stateFor(windowKeyOf(event));
    state.records[payload.name] = result; state.preview = null; return result;
  });
  async function prepare(event,payload){
    const key=windowKeyOf(event),epoch=host.epochs.get(key)||0;
    const active=()=>{if((host.epochs.get(key)||0)!==epoch)throw Error('窗口已关闭，操作未执行');};
    const state=stateFor(key);
    state.preview = null;
    const {tool,options = {}} = payload;
    let current = await host.request({command:'capture',scope:options.scope || 'selection',extremes:tool==='dimensions',tilt:['center','replace'].includes(tool)&&!!options.followAngle},key);active();
    const requireRecord = name=>{
      const r = state.records[name]; if (!r || r.documentToken !== current.documentToken || r.page !== current.page) throw new Error('请在当前文档、当前页重新记录：' + name);
      // 数值字段带 1e-9 容差：CDR 两次 GetBoundingBox 可能有末位浮点抖动，严格相等会误报"已变化"。
      for(const before of r.items){const now=current.items.find(s=>s.id===before.id);if(now&&Object.keys(before).some(k=>typeof before[k]==='number'?Math.abs(before[k]-now[k])>1e-9:before[k]!==now[k]))throw new Error('记录对象已变化，请重新记录：'+name);}
      return r.items;
    };
    let plan;
    if (tool === 'group') plan = geometry.smartGroup(current.items,options);
    else if (tool === 'layout') plan = geometry.layout(current.items,options);
    else if (tool === 'replace') plan = geometry.replace(requireRecord('source')[0],current.items,options);
    else if (tool === 'center') plan = geometry.center(requireRecord('contents'),current.items,options);
    else if (tool === 'same') {
      // The sample is whatever is selected in CDR right now; candidates come from the chosen scope.
      const scope = options.scope || 'page';
      const selection = scope === 'selection' ? current : await host.request({command:'capture',scope:'selection'},key);active();
      if (!selection.items.length) throw new Error('请先在 CDR 选择一个对象作为对比基准');
      plan = geometry.selectSame(selection.items[0],current.items,options);
    }
    else if (tool === 'dimensions') plan = geometry.dimensions(current.items,options);
    else if (tool === 'unify') plan = geometry.unify(current.items,options);
    else if (tool === 'black' || tool === 'export') throw new Error('此工具直接执行，无需预览');
    else throw new Error('未知工具');
    const id = crypto.randomUUID(); state.preview = { id, plan, epoch, documentToken:current.documentToken, page:current.page, createdAt:Date.now() };
    const items = [...new Map([...current.items,...Object.values(state.records).filter(r=>r.documentToken===current.documentToken).flatMap(r=>r.items)].map(s=>[s.id,s])).values()];
    return {ok:true,id,plan,items,documentName:current.documentName,skipped:current.skipped};
  }
  handle('plugin:preview',async(event,payload)=>{if(payload.tool==='same'){const result=await host.request({command:'selectSame',options:payload.options||{}},windowKeyOf(event));return {...result,nativeSelection:true};}return prepare(event,payload);});
  handle('plugin:clearDimensions',event=>host.request({command:'clearDimensions'},windowKeyOf(event)));
  // 四色黑转单色黑 / 一键导出图片 / OCR 替换文本：直接在 CDR 端执行，不走预览管线。
  handle('plugin:blackConvert',(event,payload)=>host.request({command:'blackConvert',scope:String(payload?.scope||'selection')},windowKeyOf(event)));
  handle('plugin:exportImage',(event,payload)=>host.request({command:'exportImage',scope:String(payload?.scope||'page'),fileName:String(payload?.fileName||''),autoName:!!payload?.autoName,format:String(payload?.format||'png'),dpi:Number(payload?.dpi)||300,transparent:!!payload?.transparent,smooth:!!payload?.smooth,directory:String(payload?.directory||'')},windowKeyOf(event)));
  handle('plugin:previewReplaceText',(event,payload)=>host.request({command:'previewReplaceText',scope:String(payload?.scope||'page'),wholeWord:payload?.wholeWord!==false,pairs:Array.isArray(payload?.pairs)?payload.pairs.slice(0,200):[]},windowKeyOf(event)));
  handle('plugin:replaceText',(event,payload)=>host.request({command:'replaceText',previewId:String(payload?.previewId||'')},windowKeyOf(event)));
  handle('plugin:execute',async (event,id)=>{
    const state=stateFor(windowKeyOf(event));
    if(id&&typeof id==='object'&&id.tool==='same')return host.request({command:'selectSame',options:id.options||{}},windowKeyOf(event));
    if(id && typeof id==='object'){const result=await prepare(event,id);id=result.id;}
    if(event?.sender?.isDestroyed())throw Error('窗口已关闭，操作未执行');
    const selected = state.preview; state.preview = null;
    if (!selected || selected.epoch !== (host.epochs.get(windowKeyOf(event))||0) || selected.id !== id || Date.now()-selected.createdAt > 120000) throw new Error('预览已过期，请重新预览');
    return await host.request({command:'execute',documentToken:selected.documentToken,page:selected.page,plan:selected.plan},windowKeyOf(event));
  });
  handle('plugin:options',event=>({ok:true,options:getOptions(stateFor(windowKeyOf(event)))}));
  handle('plugin:saveOptions',(event,input)=>{
    const state=stateFor(windowKeyOf(event));
    const options=cleanToolOptions(input.tool,input.options),values=getOptions(state);values[input.tool]=options;
    if(!state.optionsDirReady){fs.mkdirSync(path.dirname(state.optionsPath),{recursive:true});state.optionsDirReady=true;}
    fs.writeFileSync(state.optionsPath+'.tmp',JSON.stringify(values,null,2));
    fs.renameSync(state.optionsPath+'.tmp',state.optionsPath);
    // 刚写完的就是缓存该有的那份，记上时间戳，下一次保存前的读直接命中。
    try{state.optionsStamp=optionsStamp(state.optionsPath);}catch{state.optionsStamp='';}
    return {ok:true};
  });
  return { host, processArgs, updateLaunch, stateFor };
}
module.exports = { attach };
