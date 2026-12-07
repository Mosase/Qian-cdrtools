'use strict';
// P2-4: 排版“每行/行数”两个箭头统一用同一套内联 SVG（此前是 ➜ U+279C 与 ⬇ U+2B07，
// 不同字族、粗细差一大截）。字段标签里用 {ARROW_R}/{ARROW_D} 占位，渲染时替换。
const ARROW_R='<svg class="fx-arrow" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 8h10"/><path d="M9 4.5 12.5 8 9 11.5"/></svg>';
const ARROW_D='<svg class="fx-arrow" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.5v10"/><path d="M4.5 9 8 12.5 11.5 9"/></svg>';
let toolName = 'group', previewId = null, lastToolOptions = {};
const {titles, toolOrder, panelOrder} = (typeof CDR_FEATURES !== 'undefined' ? CDR_FEATURES : require('../plugin/features'));
const toolNames = Object.fromEntries(toolOrder.map(id => [id, titles[id]]));
const schemas = {
 same:[['scope','范围','select','page',{selection:'当前选中',page:'当前页',layer:'当前图层'}],['tolerance','容差','number',0.01]],
 // P4-4: scope had an empty label so embedded.css's `span:empty{display:none}` dropped
 // its 15px label row entirely, leaving it ~15px shorter than the "左右 mm"/"上下 mm"
 // cells beside it in .group-row and visibly out of line with them.
 group:[['scope','范围','select','selection',{selection:'当前选中',page:'当前页',layer:'当前图层'}],['distance','统一 mm','number',5],['lr','左右 mm','number',5],['tb','上下 mm','number',5]],
 unify:[['scope','范围','select','selection',{selection:'当前选中',page:'当前页',layer:'当前图层'}],['width','宽 mm','number',50],['height','高 mm','number',50],['mode','缩放方式','select','both',{both:'宽高相同',height:'高等比',width:'宽等比'}]],
 black:[['scope','范围','select','selection',{selection:'当前选中',page:'当前页',layer:'当前图层',document:'全文档'}]],
 export:[['scope','范围','select','page',{page:'当前页',selection:'当前选中'}],['fileName','文件名','text',''],['autoName','自动命名','checkbox',true],['fileFormat','格式','select','png',{png:'PNG',jpg:'JPG'}],['dpi','分辨率 dpi','number',300],['exportDir','导出路径','text',''],['transparent','透明背景（PNG）','checkbox',false],['smooth','光滑处理','checkbox',true]],
 layout:[['mode','排列方式','select','duplicate',{duplicate:'复制所选整体',arrange:'整理现有对象',pack:'按目标宽度排满'}],['columns','每行 {ARROW_R}','number',4],['rows','行数 {ARROW_D}','number',3],['gapX','水平净空 mm','number',5],['gapY','垂直净空 mm','number',5],['fitW','目标宽度 mm','number',0],['fitH','目标高度 mm','number',0]],
 replace:[['styleOnly','只复制填充与轮廓样式','checkbox',false],['sizeMode','元素替换尺寸','select','fit',{source:'保持源尺寸',fit:'等比适配目标',stretch:'拉伸至目标尺寸'}],['followAngle','跟随目标倾斜角度（保留朝上/朝下）','checkbox',false]],
 center:[['rowTolerance','容差 mm','number',1],['reverse','反转目标框顺序','checkbox',false],['resize','等比适配框','checkbox',false],['followAngle','跟随框倾斜角度（保留朝上/朝下）','checkbox',false],['copy','复制入框','checkbox',false]],
 dimensions:[['offset','字离边距','number',10],['fontSize','字体大小','number',12],['font','字体','text','Arial'],['decimals','小数位','number',0],['width','横向','checkbox',true],['height','纵向','checkbox',true],['gaps','间距','checkbox',false],['totalSize','同时标注总宽、总高','checkbox',false],['unit','单位','text','mm'],['color','颜色','text','#ed2435'],['position','位置','text','top-left'],['autoOffset','自动间距','checkbox',false],['autoFont','自动字号','checkbox',false],['scope','范围','text','auto']],
};
function pluginMessage(text, error = false) {
 const el=$('#pluginNotice');if(el){el.textContent=text;el.classList.toggle('bad',error);}
}
function checkedResult(result) { if(!result?.ok)throw new Error(result?.error || '操作取消');return result; }
function toolOptions() {
 const result={}; for(const [key,,type] of schemas[toolName]){const input=$(`#tool-${key}`);result[key]=type==='checkbox'?input.checked:type==='number'?Number(input.value):input.value;}
 if(toolName==='same'){result.fields=[...document.querySelectorAll('[data-same]:checked')].map(e=>e.dataset.same);for(const key of ['w','h'])result[key+'Compare']=document.querySelector(`[data-same-mode="${key}"]`)?.value||'same';}
 if(toolName==='dimensions'){result.showUnit=result.unit!=='none';result.contentOnly=false;}
 return result;
}
function setToolOptions(opts) {for(const [key,,type] of schemas[toolName])if(opts[key]!==undefined){const input=$(`#tool-${key}`);if(type==='checkbox')input.checked=!!opts[key];else input.value=opts[key];} if(Array.isArray(opts.fields))document.querySelectorAll('[data-same]').forEach(el=>el.checked=opts.fields.includes(el.dataset.same)); if(toolName==='same')for(const key of ['w','h']){const select=document.querySelector(`[data-same-mode="${key}"]`);if(select)select.value=['same','greater','less'].includes(opts[key+'Compare'])?opts[key+'Compare']:(['greater','less'].includes(opts.sizeCompare)?opts.sizeCompare:'same');} if(toolName==='group'){if(opts.lr===undefined&&opts.left!==undefined)$('#tool-lr').value=opts.left;if(opts.tb===undefined&&opts.up!==undefined)$('#tool-tb').value=opts.up;} invalidatePreview();}
function invalidatePreview() { previewId=null; }
// D1: 主进程每次保存都是同步的 读→写→rename，敲字符时不防抖会拖住轮询和其它 IPC。
// 本地状态（lastToolOptions）要立刻更新——invalidatePreview 等逻辑依赖它是最新值。
function debounce(fn, ms) {
 let timer = null, pendingArgs = null;
 const run = () => { timer = null; const a = pendingArgs; pendingArgs = null; fn(...a); };
 const wrapped = (...args) => { pendingArgs = args; if (timer) clearTimeout(timer); timer = setTimeout(run, ms); };
 wrapped.flush = () => { if (timer) { clearTimeout(timer); run(); } };
 return wrapped;
}
// tool 由调用方在排期那一刻传入并原样带到执行时——不能读执行时的全局 toolName，
// 否则排期后、防抖触发前切换了工具，保存就会挂到错的 tool 键下。
const saveToolOptionsNow=(tool,options)=>window.cdrBridge.pluginSaveOptions({tool,options}).then(r=>{if(!r.ok)pluginMessage('参数未保存：'+r.error,true);}).catch(e=>pluginMessage('参数未保存：'+e.message,true));
const debouncedSaveToolOptions=debounce(saveToolOptionsNow,250);
function rememberToolOptions() {
 const options=toolOptions();
 // Preserve the actual text while editing, including an empty numeric field.
 for(const [key,,type] of schemas[toolName])if(type==='number')options[key]=$('#tool-'+key).value;
 lastToolOptions[toolName]=options;
 debouncedSaveToolOptions(toolName,options);
}
function changeToolOptions(event) {
 if(toolName==='group'&&event.target.id==='tool-distance'){$('#tool-lr').value=event.target.value;$('#tool-tb').value=event.target.value;}
 if(toolName==='export'&&event.target.id==='tool-autoName')$('#tool-fileName').disabled=$('#tool-autoName').checked;
 if(toolName==='layout'&&event.target.id==='tool-mode'){
  // “按目标宽度排满”自己算每行数量，隐藏“每行”输入。
  $('#tool-columns').closest('label').style.display=event.target.value==='pack'?'none':'';
 }
 invalidatePreview();rememberToolOptions();
}
function bindToolExecuteButton(){
 const button=$('#toolExecute');
 button.disabled=false;
 button.textContent=toolName==='export'?'导图':toolName==='black'?'执行转换':'执行';
 button.onclick=async()=>{
  debouncedSaveToolOptions.flush();
  if(toolName==='black')return runBlackConvert();
  if(toolName==='export')return runExportImage();
  invalidatePreview();button.disabled=true;pluginMessage('正在执行…');
  try{const r=checkedResult(await window.cdrBridge.pluginExecute({tool:toolName,options:toolOptions()}));pluginMessage(r.message);}
  catch(e){pluginMessage(e.message,true);}
  finally{button.disabled=false;}
 };
}
// 标签文字对读屏保留，视觉上隐藏，改挂到控件的 title/aria-label 上——
// 下拉框自己的选项已经说明了含义时，再放一个文字标签就是重复。
function compactField(html, label) {
 return html
  .replace('<select ', `<select title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}" `)
  .replace('<input ', `<input title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}" `)
  .replace('<span>', '<span class="sr-only">');
}
function renderTool(name) {
 debouncedSaveToolOptions.flush();
 toolName=toolNames[name]?name:'group';invalidatePreview();
 $('#toolSelect').value=toolName;
 // P4-3: checkboxes get their own template with the box FIRST and the label text
 // after, so the DOM order itself reads "box then text" — no longer relying on a CSS
 // row-reverse per usage site (which only some checkbox groups, like export's, ever had).
 const fields=schemas[toolName].map(([key,label,type,value,choices])=>{
  const labelHtml=escapeHtml(label).replace('{ARROW_R}',ARROW_R).replace('{ARROW_D}',ARROW_D);
  if(type==='checkbox')return `<label class="plugin-check"><input id="tool-${key}" type="checkbox" ${value?'checked':''}><span>${labelHtml}</span></label>`;
  return `<label class="plugin-field"><span>${labelHtml}</span>${type==='select'?`<select id="tool-${key}">${Object.entries(choices).map(([v,t])=>`<option value="${v}" ${v===value?'selected':''}>${t}</option>`).join('')}</select>`:`<input id="tool-${key}" type="${type}" ${type==='number'?'step="any"':''} value="${escapeHtml(value)}"/>`}</label>`;
 });
 let inputs=fields.join('');
 if(toolName==='group')inputs=`<div class="group-head">${fields[1]}${compactField(fields[0],'范围')}</div><div class="group-row" aria-label="群组间距（毫米）">${fields[2]}${fields[3]}</div>`;
 if(toolName==='same')inputs=`<div class="same-scope-row">${compactField(fields[0],'范围')}${fields[1]}</div>`;
 if(toolName==='layout')inputs=`<div class="layout-mode-row">${compactField(fields[0],'排列方式')}</div>${fields.slice(1).join('')}`;
 // P4-3(2): all three checkboxes (自动命名/透明背景/光滑处理) now live together in
 // .export-checks instead of 自动命名 sitting alone in .export-name-row with its own
 // row-reverse — one layout rule for all three instead of three different ones.
 if(toolName==='export')inputs=`<div class="export-section">${fields[0]}<div class="export-pair">${fields[3]}${fields[4]}</div></div><div class="export-section">${fields[1]}${fields[5]}<button id="exportPickDir" type="button">选择导出文件夹…</button></div><div class="export-checks">${fields[2]}${fields[6]}${fields[7]}</div>`;
 const records={replace:[['source','提取源元素']]}[toolName] || [];
 // P4-5: sizeMode's three options already say what it does ("等比适配目标" etc.), so its
 // own label text is redundant next to "提取源元素" on the same row — hide it visually
 // (kept for screen readers) and move it to a title/aria-label tooltip on the <select>.
 const sizeModeCompact=toolName==='replace'?compactField(fields[1],'元素替换尺寸'):null;
 const formBody=toolName==='dimensions'?dimensionForm()
  :toolName==='replace'?`<div class="replace-head"><button data-record="source" type="button">提取源元素</button>${sizeModeCompact}</div>${fields[0]}${fields[2]}`
  :toolName==='center'?`<div class="center-head"><button data-record="contents" type="button">记录居中的内容</button>${fields[0]}</div>${fields.slice(1).join('')}`
  :(records.map(([id,label])=>`<button data-record="${id}" type="button">${label}</button>`).join('')+inputs);
 document.querySelector('[data-panel=tools]').dataset.tool=toolName;
 pluginMessage('');
 const toolForm=$('#toolForm');
 toolForm.innerHTML=formBody+'<div class="tool-actions"><button id="toolExecute" class="primary" type="button"></button></div>';
 if(toolName==='same')toolForm.querySelector('.tool-actions').insertAdjacentHTML('beforebegin',`<div class="same-fields">${Object.entries({type:'类型',fill:'填充色',outline:'轮廓色',outlineWidth:'轮廓粗细',font:'字体',fontSize:'字号',w:'宽度',h:'高度'}).map(([key,label])=>key==='w'||key==='h'?`<label class="same-size-field"><span><input type="checkbox" data-same="${key}"> ${label}</span><select data-same-mode="${key}"><option value="same">相同大小</option><option value="greater">尺寸大于</option><option value="less">尺寸小于</option></select></label>`:`<label><input type="checkbox" data-same="${key}" ${key==='type'?'checked':''}>${label}</label>`).join('')}</div>`);
 toolForm.querySelectorAll('[data-record]').forEach(button=>button.addEventListener('click',async()=>{try{const result=checkedResult(await window.cdrBridge.pluginRecord({name:button.dataset.record,followAngle:!!$('#tool-followAngle')?.checked}));button.textContent=`已记录 ${result.items.length} 个`;invalidatePreview();pluginMessage(`${result.documentName}：记录完成。请回 CDR 选择下一组对象。`);}catch(e){pluginMessage(e.message,true);}}));
 toolForm.oninput=changeToolOptions;
 toolForm.onfocusout=()=>debouncedSaveToolOptions.flush();
 bindToolExecuteButton();
 setToolOptions(lastToolOptions[toolName]||{});
 if(toolName==='dimensions')bindDimensionForm();
 if(toolName==='export'){$('#tool-fileName').disabled=$('#tool-autoName').checked;$('#exportPickDir').onclick=async()=>{const r=await window.cdrBridge.openOutputDirectory();if(r?.ok){$('#tool-exportDir').value=r.dir;rememberToolOptions();}};}
 if(toolName==='layout')$('#tool-columns').closest('label').style.display=$('#tool-mode').value==='pack'?'none':'';
 invalidatePreview();
}
async function runBlackConvert(){pluginMessage('正在转换四色黑…');try{const r=await window.cdrBridge.blackConvert({scope:toolOptions().scope});if(!r.ok)throw new Error(r.error);pluginMessage(r.message);}catch(e){pluginMessage(e.message,true);}}
async function runExportImage(){const options=toolOptions();pluginMessage('正在导出图片…');try{const r=await window.cdrBridge.exportImage({scope:options.scope,fileName:options.fileName,autoName:options.autoName,format:options.fileFormat,dpi:options.dpi,transparent:options.transparent,smooth:options.smooth,directory:options.exportDir});if(!r.ok)throw new Error(r.error);pluginMessage(r.message);if(r.directory&&r.directory!==$('#tool-exportDir').value){$('#tool-exportDir').value=r.directory;rememberToolOptions();}}catch(e){pluginMessage(e.message,true);}}
// 第七轮 H1：失败原来只在界面上闪一下就没了，事后无从复盘"到底是限流、是密钥、
// 还是网络"。这里把落盘的记录读出来，按状态码小计——429 扎堆就是限流，401 就是密钥。
async function refreshFailures(){
 const box=$('#failureList'),summary=$('#failureSummary'),tail=$('#failureTail');
 if(!box)return;
 const r=await window.cdrBridge.dataFailures?.(30);
 if(!r?.ok){box.textContent='读取失败记录出错';return;}
 if(tail)tail.textContent=r.total?String(r.total)+' 条':'无';
 if(!r.entries.length){summary.textContent='暂无失败记录。';box.innerHTML='';return;}
 const parts=Object.entries(r.byStatus).map(([k,v])=>k+'：'+v+' 次');
 summary.textContent='共 '+r.total+' 条（显示最近 '+r.entries.length+' 条）· 按状态码：'+parts.join('，');
 box.innerHTML=r.entries.map(e=>{
  const when=new Date(e.at).toLocaleString();
  return '<div>'+escapeHtml(when)+' · '+escapeHtml(e.kind)+(e.model?' · '+escapeHtml(e.model):'')
   +(e.status?' · HTTP '+e.status:'')+' · '+Math.round(e.elapsedMs/100)/10+'s<br><span class="muted-line">'+escapeHtml(e.error)+'</span></div>';
 }).join('');
}
async function refreshDataStats(){const r=await window.cdrBridge.dataStats();if(!r.ok)return;$('#cacheStats').textContent=`${r.count} 条结果 · ${(r.bytes/1048576).toFixed(2)} MB`;refreshFailures().catch(()=>{});$('#retainCount').value=r.policy.count;$('#retainHours').value=r.policy.hours;$('#retainMB').value=r.policy.megabytes;}
let lastFeatureRevision=null,lastHostTheme='dark';
function applyHostTheme(theme='dark'){
 theme=bridgeSettings.general?.popupTheme==='host'?lastHostTheme:(bridgeSettings.general?.popupTheme||'light');
 const dark=theme==='dark'||theme==='black';setTheme(dark?'dark':'light',false);document.body.dataset.corelTheme=theme;
 const color=bridgeSettings.general?.popupTheme==='host'?'':bridgeSettings.general?.popupColor;document.body.style.setProperty('--popup-color',/^#[a-f0-9]{6}$/i.test(color||'')?color:'');
}
async function handlePluginLaunch(info){
 lastHostTheme=info.theme||lastHostTheme;document.body.classList.add('cdr-embedded');applyHostTheme(lastHostTheme);
 setHostNotice(info.shortcutError||'');
 if(info.action!==undefined&&info.action!==lastAction){const previous=lastAction;lastAction=info.action;if(previous!==null)runCurrentFeature();}
 const key=info.revision===undefined?(info.panel+':'+info.tool):info.revision;
 if(key===lastFeatureRevision)return;const unchanged=document.body.dataset.feature===(info.panel==='tools'?info.tool:info.panel);lastFeatureRevision=key;if(unchanged)return;
 activateTab(info.panel||'tools',false);document.body.dataset.feature=info.panel==='tools'?info.tool:info.panel;
 if(info.panel==='tools'){renderTool(info.tool);document.querySelector('[data-panel="tools"] h2').textContent=toolNames[toolName];}
 if(Number.isInteger(info.revision))window.cdrBridge.pluginRendered({revision:info.revision,feature:document.body.dataset.feature});

}
async function initPluginUI() {
 tabs.unshift({id:'tools',label:'工具'});tabs.push({id:'imagegen',label:'生图'},{id:'settings',label:'设置'});renderTabs();
 $('#settingsBtn').hidden=true;
 $('.pin-control').hidden=true;
 $('.pin-control').style.display='none';
 $('#exitBtn').textContent='关闭页面';
 $('#backToMainBtn').style.display='none';
 for(const id of ['themeSelect','closeTrayCheck']){const field=$('#'+id)?.closest('label');if(field)field.style.display='none';}
 $('main.content').insertAdjacentHTML('afterbegin',`<section class="panel plugin-panel" data-panel="tools"><h2>CDR 效率工具</h2><select id="toolSelect">${Object.entries(toolNames).map(([id,name])=>`<option value="${id}">${name}</option>`).join('')}</select><div id="toolForm"></div><p id="pluginNotice" role="status"></p></section>`);
 $('#toolSelect').onchange=()=>renderTool($('#toolSelect').value);
 $('.settings-tabs').insertAdjacentHTML('beforeend','<button class="settings-tab" data-settings-tab="dataSettings">数据</button>');
 $('.settings-pages').insertAdjacentHTML('beforeend',`<section class="settings-page" data-settings-page="dataSettings"><fieldset><legend>数据自动回收</legend><label class="field"><span>结果上限（条）</span><input id="retainCount" type="number" min="1" max="100"></label><label class="field"><span>最长保留（小时）</span><input id="retainHours" type="number" min="0.1" max="168" step="0.1"></label><label class="field"><span>缓存上限（MB）</span><input id="retainMB" type="number" min="10" max="1000"></label><p id="cacheStats"></p><details class="prompt-fold" id="failureFold"><summary>最近识别/校对失败<span class="fold-tail" id="failureTail"></span></summary><div class="prompt-row"><p id="failureSummary" class="hub-help"></p><div id="failureList" class="data-folders"></div></div></details><div class="prompt-actions"><button id="saveRetention" class="primary" type="button">保存回收规则</button><button id="clearAllData" type="button">清空结果与截图</button></div><p id="dataFolders" class="data-folders"></p><p>仅回收本插件生成的数据；不删除原始稿件、CDR 文档和导出结果。退出时清理本次结果。</p></fieldset></section>`);
 $('#saveRetention').onclick=async()=>{const r=await window.cdrBridge.dataPolicy({count:$('#retainCount').value,hours:$('#retainHours').value,megabytes:$('#retainMB').value});if(r.ok){bridgeSettings.retention=r.policy;await refreshDataStats();}else $('#cacheStats').textContent='回收规则未保存：'+(r.error||'请重试');};
 // 用户反馈：生成出来的东西存在哪要能直接打开，自己清理，防止越堆越多、越用越卡。
 window.cdrBridge.dataFolders?.().then(r=>{
  if(!r?.ok)return;
  const strip=$('#dataFolders');
  strip.innerHTML=r.folders.map(f=>'<button type="button" data-folder="'+f.path.replace(/"/g,'&quot;')+'">打开'+f.label+'</button>').join(' ');
  strip.onclick=event=>{const button=event.target.closest('[data-folder]');if(button)window.cdrBridge.openPath(button.dataset.folder);};
 });
 $('#clearAllData').onclick=async()=>{if(confirm('清空本插件的计算结果、OCR、图校记录与缓存截图？原始文档不会被删除。')){await window.cdrBridge.dataClear();await refreshDataStats();}};
 const saved=await window.cdrBridge.pluginOptions();lastToolOptions=saved.options||{};renderTool('group');await refreshDataStats();
 window.cdrBridge.onPluginLaunch(handlePluginLaunch);
 installModelUI();
 installShortcutUI();
 // Toolbar arrangement now happens directly on the CDR toolbar.
 installImageGenerationUI();
 installHubFeaturePickers();
 restoreImageDraft();
 await handlePluginLaunch(await window.cdrBridge.pluginLaunch());
 await window.cdrBridge.pluginViewReady();
}

// 工具栏排列现在直接在 CDR 顶部工具栏上做（右键菜单），设置页里那套拖拽编辑器
// 早就不再挂载了（initPluginUI 里那句注释就是当时留下的，tests/electron-smoke.js 还
// 专门断言 #toolbarBoard 不存在）。这里原来还留着 toolbarNames / toolbarItems /
// renderToolbarItems / rebuildToolbarFromBoard / saveToolbarSettings /
// installToolbarSettings 整套约 50 行没人调用的代码和配套 CSS，一并删掉。
// window.cdrBridge.toolbarGet/toolbarSave 这条通往原生 ToolbarLayout 的桥保留（各一行），
// 原生侧的工具栏布局命令仍然在用。

// 轮询每秒都会带一次 shortcutError，只有内容变了才动 DOM。
let lastHostNotice=null;
function setHostNotice(text){
 if(text===lastHostNotice)return;
 lastHostNotice=text;
 const el=$('#hostNotice');if(!el)return;
 el.textContent=text?'快捷键未生效：'+text+'（设置 → 快捷键 里可以换一个组合）':'';
 el.hidden=!text;
}

let lastAction=null;
function runCurrentFeature(){
 if(document.hasFocus()&&document.activeElement?.matches('input,textarea,select'))return;
 const buttons={tools:'toolExecute',ocr:'ocrCaptureBtn',proof:'captureProofBtn',imagegen:'generateImage',check:'loadCompareBtn',calc:'divideBtn'};
 const button=activeTab==='calc'?document.querySelector('[data-calc="'+(localStorage.getItem('last-calc-action')||'layout')+'"]'):document.getElementById(buttons[activeTab]);if(button&&!button.disabled)button.click();
}
function installShortcutUI(){
 $('.settings-tabs').insertAdjacentHTML('afterbegin','<button class="settings-tab" data-settings-tab="shortcutSettings">快捷键</button>');
 $('.settings-pages').insertAdjacentHTML('beforeend','<section class="settings-page" data-settings-page="shortcutSettings"><fieldset><legend>统一快捷键</legend><p>在输入框中直接按下想要的按键组合即可（例如按 ·、F2 或 Ctrl+Alt+G；退格键清除）。仅在 CDR 和已打开的功能窗口中生效；多个功能同时打开时执行最近使用的功能；输入文字时不拦截。</p><label class="field"><span>执行当前功能</span><input id="unifiedShortcut" placeholder="按下一个按键组合"></label><label class="field"><span>截图识别</span><input id="snipShortcut" placeholder="按下后全屏框选识别"></label><p class="hub-help">截图识别：任意界面按下该快捷键，弹出全屏遮罩后拖动框选区域，松开即用 OCR 顶部所选模型识别并打开 OCR 窗口显示结果。留空表示不启用。</p><button id="saveToolKeys">保存快捷键</button><p id="shortcutNotice" role="status"></p></fieldset></section>');
 $('#unifiedShortcut').value=displayHotkey(bridgeSettings.general?.shortcut??'·');
 $('#snipShortcut').value=displayHotkey(bridgeSettings.general?.snipShortcut||'');
 bindHotkeyCapture($('#unifiedShortcut'),{allowBare:true});
 bindHotkeyCapture($('#snipShortcut'),{allowBare:true});
 $('#saveToolKeys').onclick=async()=>{
  const value=displayHotkey($('#unifiedShortcut').value.trim());
  const snip=displayHotkey($('#snipShortcut').value.trim());
  if(!value){$('#shortcutNotice').textContent='请先按下一个按键组合';return;}
  const result=await window.cdrBridge.settingsSave({general:{shortcut:value,snipShortcut:snip}});
  if(result.ok){
   bridgeSettings=result.settings;
   const notice=$('#shortcutNotice');
   notice.textContent='已保存并注册：'+value+(snip?'；截图识别 '+snip:'')+'。在 CDR 中按下即可执行当前功能窗口的主动能。';
   pluginMessage('快捷键已更新为 '+value,false);
  }else $('#shortcutNotice').textContent=result.error||'保存失败';
 };
 const editingNow=()=>!!document.activeElement?.matches('input,textarea,select,[contenteditable=true]');
 let lastEditingSent=null;
 const reportEditing=(value,{force=false}={})=>{
  if(!force&&value===lastEditingSent)return;
  lastEditingSent=value;
  window.cdrBridge.setEditing(value);
 };
 document.addEventListener('focusin',()=>reportEditing(editingNow()));
 document.addEventListener('focusout',()=>setTimeout(()=>reportEditing(editingNow()),0));
 window.addEventListener('blur',()=>reportEditing(false,{force:true}));
 window.addEventListener('focus',()=>reportEditing(editingNow()));
 installFeaturePreferences();
 document.querySelectorAll('[data-calc]').forEach(button=>button.addEventListener('click',()=>{if(['layout','sum','divide'].includes(button.dataset.calc))localStorage.setItem('last-calc-action',button.dataset.calc);}));
}
function installFeaturePreferences(){
 document.querySelector('[data-settings-page="generalSettings"] fieldset').insertAdjacentHTML('beforeend','<label class="field"><span>弹窗主题</span><select id="popupTheme"><option value="light">浅色</option><option value="dark">深色</option><option value="host">跟随 CDR</option></select></label><label class="field"><span>弹窗底色</span><input id="popupColor" type="color"></label>');
 $('#popupTheme').value=bridgeSettings.general?.popupTheme||'light';$('#popupColor').value=bridgeSettings.general?.popupColor||'#f1f1f1';
 for(const id of ['popupTheme','popupColor'])$('#'+id).oninput=async()=>{if(id==='popupTheme')$('#popupColor').value=$('#popupTheme').value==='dark'?'#282828':'#f1f1f1';else{const rgb=$('#popupColor').value.slice(1).match(/../g).map(x=>parseInt(x,16));$('#popupTheme').value=(rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722)<135?'dark':'light';}const result=await window.cdrBridge.settingsSave({general:{popupTheme:$('#popupTheme').value,popupColor:$('#popupColor').value}});if(result.ok){bridgeSettings=result.settings;applyHostTheme(lastHostTheme);}};
 let draft=appConfig.draft||{};try{if(!appConfig.draft)draft=JSON.parse(localStorage.getItem('feature-draft')||'{}');}catch{}
 const remember=element=>element.id&&!element.closest('[data-panel=settings]')&&!element.id.startsWith('tool-')&&element.type!=='password'&&element.type!=='file';
 document.querySelectorAll('input,textarea,select').forEach(el=>{if(remember(el)&&draft[el.id]!==undefined){if(el.type==='checkbox')el.checked=!!draft[el.id];else el.value=draft[el.id];}});
 const persistDraft=()=>{
  try{localStorage.setItem('feature-draft',JSON.stringify(draft));}catch{}
  window.cdrBridge.writeConfig({draft});
 };
 const debouncedWriteDraft=debounce(persistDraft,400);
 document.addEventListener('input',event=>{const el=event.target;if(!remember(el))return;draft[el.id]=el.type==='checkbox'?el.checked:el.value;appConfig.draft=draft;debouncedWriteDraft();});
 window.addEventListener('beforeunload',()=>debouncedWriteDraft.flush());
 window.cdrBridge.onSettings(next=>{bridgeSettings=next;applyInterfaceFont(next);applyHostTheme(document.body.dataset.corelTheme);refreshHubPickers();syncCheckMode();});
}
