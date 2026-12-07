const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function run(win,root){
 const {ipcMain}=require('electron'),toolbarSaves=[];
 // Keep the real preload/IPC/renderer save path; substitute only the unavailable CDR host.
 ipcMain.removeHandler('plugin:toolbarSave');ipcMain.handle('plugin:toolbarSave',(_event,items)=>{toolbarSaves.push(items);return {ok:true,items,applied:true};});
 const out=path.join(root,'tests','artifacts');fs.mkdirSync(out,{recursive:true});
 const errors=[];win.webContents.on('console-message',(_e,level,message)=>{if(level>=3)errors.push(message);});
 for(let i=0;i<100;i++){if(await win.webContents.executeJavaScript('Boolean(document.querySelector("#toolSelect"))').catch(()=>false))break;await wait(100);}
 await wait(400);
 await win.webContents.insertCSS('*{animation:none!important;transition:none!important}');
 const initial=await win.webContents.executeJavaScript('({tabs:[...document.querySelectorAll(".tab")].map(e=>e.textContent),alert:[...document.querySelectorAll("[role=alert]")].find(el=>!el.hidden&&el.textContent.trim())?.textContent,tools:!!document.querySelector("#toolSelect")})');
 assert.equal(initial.tools,true);assert.equal(initial.tabs.at(-1),'设置');assert.equal(initial.alert,undefined);
 const separated=await win.webContents.executeJavaScript('({manager:!!document.querySelector("#pluginManagerBtn"),panel:!!document.querySelector("[data-panel=manager]"),installApi:typeof window.cdrBridge.pluginInstall,pin:document.querySelector(".pin-control").hidden})');
 assert.deepEqual(separated,{manager:false,panel:false,installApi:'undefined',pin:true});
 const signatures=new Set();let revision=100;
 for(const [tool,field] of Object.entries({same:'tolerance',group:'distance',layout:'columns',replace:'sizeMode',center:'rowTolerance',dimensions:'offset',unify:'width',black:'scope',export:'scope'})){
  const result=await win.webContents.executeJavaScript(`handlePluginLaunch({panel:'tools',tool:${JSON.stringify(tool)},theme:'dark'}).then(()=>({feature:document.body.dataset.feature,title:document.querySelector('[data-panel=tools] h2').textContent,field:!!document.querySelector('#tool-${field}'),shellHidden:getComputedStyle(document.querySelector('#tabs')).display==='none',inputs:[...document.querySelectorAll('#toolForm input,#toolForm select')].map(x=>x.id).join(',')}))`);
  assert.equal(result.feature,tool);assert.equal(result.field,true);assert.equal(result.shellHidden,true);signatures.add(result.inputs);
 }
 assert.equal(signatures.size,9);
 // Regression shots for dropdown-truncation fixes and the per-dimension size-compare grid.
 for(const tool of ['same','layout','replace','unify','black','export']){
  await win.webContents.executeJavaScript(`handlePluginLaunch({panel:'tools',tool:'${tool}',theme:'dark'})`);await wait(80);
  if(tool==='same')await win.webContents.executeJavaScript(`document.querySelector('[data-same=w]').checked=true`);
  if(tool==='same')assert.equal(await win.webContents.executeJavaScript(`document.querySelectorAll('[data-same-mode]').length`),2);
  assert.equal(await win.webContents.executeJavaScript(`document.querySelector('[data-panel=tools]').scrollWidth<=document.querySelector('[data-panel=tools]').clientWidth+1`),true,'tools overflow '+tool);
  assert.equal(await win.webContents.executeJavaScript(`![...document.querySelectorAll('#toolForm select')].some(s=>s.scrollWidth>s.clientWidth+1)`),true,'select truncation '+tool);
  fs.writeFileSync(path.join(out,`tool-${tool}.png`),(await win.capturePage()).toPNG());
 }
 // Exercise real Chromium editing instead of only assigning input.value.
 await win.webContents.executeJavaScript(`activateTab('settings');activateSettingsPage('engineSettings');document.querySelector('#hubUrl').value='';document.querySelector('#hubUrl').focus();`);
 await win.webContents.insertText('https://paste-test.example/v2/ocr/jobs');
 assert.equal(await win.webContents.executeJavaScript(`document.querySelector('#hubUrl').value`),'https://paste-test.example/v2/ocr/jobs');
 for(const width of [304,520]){
  win.setContentSize(width,500);await wait(100);
  for(const page of ['engineSettings','generalSettings','shortcutSettings','imageSettings']){
   await win.webContents.executeJavaScript(`activateSettingsPage('${page}')`);await wait(40);
   assert.equal(await win.webContents.executeJavaScript(`(()=>{const p=document.querySelector('[data-panel=settings]');return p.scrollWidth<=p.clientWidth+1;})()`),true,'settings overflow '+page+' at '+width);
  }
 }
 await win.webContents.executeJavaScript(`activateSettingsPage('engineSettings')`);await wait(80);fs.writeFileSync(path.join(out,'settings-engines-new.png'),(await win.capturePage()).toPNG());
 await win.webContents.executeJavaScript(`activateTab('tools');renderTool('group');document.querySelector('#tool-distance').value='';document.querySelector('#tool-distance').focus();`);
 await win.webContents.insertText('12.5');
 assert.equal(await win.webContents.executeJavaScript(`document.querySelector('#tool-distance').value`),'12.5');
 assert.equal(await win.webContents.executeJavaScript(`document.querySelector('#toolExecute').disabled`),false);
 assert.equal(await win.webContents.executeJavaScript(`document.querySelectorAll('#ocrModelSelect option').length`),4);
 await win.webContents.executeJavaScript(`activateTab('imagegen');document.querySelector('#imagePrompt').value='';document.querySelector('#imagePrompt').focus();`);
 await win.webContents.insertText('保留中文提示词');
 // D1: 草稿的 writeConfig 落盘现在带 400ms 防抖，等它落地再读，避免读到防抖前的旧值。
 await wait(450);
 assert.equal((await win.webContents.executeJavaScript(`window.cdrBridge.readConfig()`)).draft.imagePrompt,'保留中文提示词');
 assert.equal(await win.webContents.executeJavaScript(`JSON.parse(localStorage.getItem('feature-draft')||'{}').imagePrompt`),'保留中文提示词','localStorage 那份兜底草稿也要跟着落地');
 assert.equal(await win.webContents.executeJavaScript('document.querySelector("#toolbarBoard")===null'),true,'toolbar arrangement removed from settings');
 await win.webContents.executeJavaScript(`document.querySelector('#paddleTimeoutInput').value='240';document.querySelector('#paddleTimeoutInput').dispatchEvent(new Event('input',{bubbles:true}));saveSettings()`);
 assert.equal((await win.webContents.executeJavaScript('window.cdrBridge.settingsGet()')).settings.ocr.paddleTimeoutSeconds,240,'bottom Save Settings includes Paddle wait time');
 const imageGate=await win.webContents.executeJavaScript('window.cdrBridge.imageGenerate("test")');assert.equal(imageGate.ok,false);assert.match(imageGate.error,/API|模型/);
 assert.equal(await win.webContents.executeJavaScript('!!document.querySelector("#imageApiToken")&&!!document.querySelector("#imagePrompt")'),true);
 assert.equal(win.webContents.getZoomFactor(),1);
 win.webContents.sendInputEvent({type:'keyDown',keyCode:'=',modifiers:['control']});
 await wait(100);assert.ok(Math.abs(win.webContents.getZoomFactor()-1.1)<.001);
 assert.ok(Math.abs((await win.webContents.executeJavaScript('window.cdrBridge.readConfig()')).zoom-1.1)<.001);
 win.webContents.sendInputEvent({type:'keyDown',keyCode:'0',modifiers:['control']});await wait(80);
 assert.equal(await win.webContents.executeJavaScript('!!document.querySelector("#viewZoomBar,#toolPreset,#importPresets")'),false);
 await win.webContents.executeJavaScript(`renderTool('group');document.querySelector('#tool-distance').value='7.5';document.querySelector('#tool-distance').dispatchEvent(new Event('input',{bubbles:true}));`);
 assert.deepEqual(await win.webContents.executeJavaScript(`['lr','tb'].map(k=>document.querySelector('#tool-'+k).value)`),['7.5','7.5']);
 await win.webContents.executeJavaScript(`document.querySelector('#tool-lr').value='2';document.querySelector('#tool-lr').dispatchEvent(new Event('input',{bubbles:true}));renderTool('layout');renderTool('group');`);
 assert.equal(await win.webContents.executeJavaScript(`document.querySelector('#tool-lr').value`),'2');
 // D1: 参数保存现在带 250ms 防抖，等它落地再读，避免读到防抖前的旧值。
 await wait(300);
 const saved=await win.webContents.executeJavaScript('window.cdrBridge.pluginOptions()');assert.equal(saved.options.group.distance,'7.5');assert.equal(saved.options.group.lr,'2');
 win.webContents.reload();
 for(let i=0;i<100;i++){await wait(100);if(await win.webContents.executeJavaScript(`!!document.querySelector('#tool-distance') && document.querySelector('#tool-distance').value==='7.5'`).catch(()=>false))break;}
 assert.equal(await win.webContents.executeJavaScript(`document.querySelector('#tool-lr').value`),'2');
 win.setContentSize(244,250);
 await wait(100);
 const fit=await win.webContents.executeJavaScript(`(()=>{const panel=document.querySelector('[data-panel=tools]'),action=document.querySelector('#toolExecute').getBoundingClientRect(),row=document.querySelector('#tool-tb').getBoundingClientRect();return {overflow:panel.scrollWidth>panel.clientWidth,visible:action.bottom<=innerHeight&&row.bottom<action.top};})()`);
 if(!fit.visible){fs.writeFileSync(path.join(out,'compact-failure.png'),(await win.capturePage()).toPNG());console.log(await win.webContents.executeJavaScript(`({height:innerHeight,action:document.querySelector('#toolExecute').getBoundingClientRect().toJSON(),row:document.querySelector('#tool-tb').getBoundingClientRect().toJSON()})`));}
 assert.deepEqual(fit,{overflow:false,visible:true});
 fs.writeFileSync(path.join(out,'compact-group.png'),(await win.capturePage()).toPNG());
 win.setContentSize(560,480);
 await win.webContents.executeJavaScript('activateTab("imagegen")');await wait(100);fs.writeFileSync(path.join(out,'imagegen.png'),(await win.capturePage()).toPNG());
 await win.webContents.executeJavaScript('activateTab("settings");activateSettingsPage("generalSettings")');await wait(100);fs.writeFileSync(path.join(out,'settings-toolbar.png'),(await win.capturePage()).toPNG());
 // 设置页里的勾选项：框和字必须挨着。它们原来落进 .field 的 90px 标签列里，看着是
 // "☐        显示右下角通知"，和折叠里刚统一好的 .prompt-check 完全两个样子。
 const checkGaps=await win.webContents.executeJavaScript(`[...document.querySelectorAll('.settings-page.active .field.inline-check')].map(row=>{
   const box=row.querySelector('input[type=checkbox]').getBoundingClientRect();
   const text=row.querySelector('span').getBoundingClientRect();
   return Math.round(text.left-box.right);})`);
 assert.ok(checkGaps.length>=2,'外观页应该有若干勾选项，实测 '+checkGaps.length+' 个');
 assert.ok(checkGaps.every(gap=>gap>=0&&gap<=10),'勾选框和它的文字之间不该有大段空白，实测间距 '+checkGaps.join('/')+'px');
 await win.webContents.executeJavaScript('handlePluginLaunch({panel:"tools",tool:"group",theme:"dark"})');
 await win.webContents.executeJavaScript('activateTab("tools");renderTool("group")');await wait(100);fs.writeFileSync(path.join(out,'tools.png'),(await win.capturePage()).toPNG());
 win.setContentSize(310,445);
 await win.webContents.executeJavaScript('activateTab("tools");renderTool("dimensions")');await wait(100);fs.writeFileSync(path.join(out,'dimensions.png'),(await win.capturePage()).toPNG());
 assert.equal(await win.webContents.executeJavaScript(`(()=>{const p=document.querySelector('[data-panel=tools]');return p.scrollWidth<=p.clientWidth&&document.querySelector('#toolExecute').getBoundingClientRect().bottom<innerHeight;})()`),true,'compact dimensions fit');
 assert.equal(await win.webContents.executeJavaScript(`(()=>{setToolOptions({overall:true});const box=document.querySelector('#tool-totalSize');return !box.checked&&box.closest('.dim-color-row')!==null;})()`),true,'explicit total width and height checkbox stays visible and does not inherit legacy overall mode');
 assert.equal(await win.webContents.executeJavaScript(`(()=>{const box=document.querySelector('#tool-totalSize');box.checked=true;box.dispatchEvent(new Event('input',{bubbles:true}));return toolOptions().totalSize;})()`),true,'total size is only enabled when selected');
 await win.webContents.executeJavaScript(`document.querySelector('#tool-totalSize').checked=false;rememberToolOptions()`);
 const ocrGate=await win.webContents.executeJavaScript('window.cdrBridge.ocrCaptureRecognize()');assert.equal(ocrGate.ok,false);assert.match(ocrGate.error,/API/);
 const proofGate=await win.webContents.executeJavaScript('window.cdrBridge.proofCaptureSelection()');assert.equal(proofGate.ok,false);assert.match(proofGate.error,/API|模型/);
 await win.webContents.executeJavaScript('activateTab("ocr");appendOcrResult({ok:true,id:"smoke",text:"A001 A002 B001 B002",blocks:[{text:"A001",row:0,column:0},{text:"A002",row:0,column:1},{text:"B001",row:1,column:0},{text:"B002",row:1,column:1}],elapsedMs:50})');
 await wait(100);fs.writeFileSync(path.join(out,'ocr.png'),(await win.capturePage()).toPNG());
 const count=await win.webContents.executeJavaScript('document.querySelectorAll(".ocr-block").length');assert.equal(count,4);
 await win.webContents.executeJavaScript('window.cdrBridge.dataClear()');await wait(100);assert.equal(await win.webContents.executeJavaScript('document.querySelectorAll(".ocr-block").length'),0);
 await win.webContents.executeJavaScript('activateTab("settings");activateSettingsPage("dataSettings")');await wait(100);fs.writeFileSync(path.join(out,'settings-data.png'),(await win.capturePage()).toPNG());
 await win.webContents.executeJavaScript(`activateSettingsPage('engineSettings');document.querySelector('#hubProvider').value='paddle';document.querySelector('#hubProvider').dispatchEvent(new Event('change'));document.querySelector('#hubFetch').click();`);await wait(150);
 assert.equal(await win.webContents.executeJavaScript(`document.querySelectorAll('#hubModels option').length`),2);
 await win.webContents.executeJavaScript(`document.querySelector('#hubSave').click()`);await wait(150);
 assert.equal(await win.webContents.executeJavaScript(`document.querySelectorAll('#hub-model-imagegen optgroup[label="Paddle OCR"]').length`),0);
 const selected=await win.webContents.executeJavaScript(`(async()=>{const picker=document.querySelector('#hub-model-proof');picker.value=JSON.stringify({providerId:'paddle',model:'PP-OCRv6'});await picker.onchange({target:picker});await saveSettings();return (await window.cdrBridge.settingsGet()).settings.modelHub.selections;})()`);
 assert.equal(selected.proof.model,'PP-OCRv6');assert.equal(selected.ocr.model,'PaddleOCR-VL-1.6');
 // Exercise real image decoding and render the revised panels at their default sizes.
 const {nativeImage}=require('electron'),{optimizeImage}=require('../electron/plugin/image-input');
 const capture=await win.capturePage();assert.ok((await optimizeImage(nativeImage,capture.toPNG())).length>0);await assert.rejects(optimizeImage(nativeImage,Buffer.from('invalid')),/截图/);
 win.setContentSize(324,431);await win.webContents.executeJavaScript('activateTab("tools");renderTool("export")');await wait(120);
 fs.writeFileSync(path.join(out,'export-489.png'),(await win.capturePage()).toPNG());
 assert.equal(await win.webContents.executeJavaScript(`document.querySelector('#exportPickDir').getBoundingClientRect().bottom<document.querySelector('#toolExecute').getBoundingClientRect().top`),true,'default export shows directory and execute action');
 win.setContentSize(484,411);await win.webContents.executeJavaScript('activateTab("proof")');await wait(100);
 const widths=await win.webContents.executeJavaScript(`[...document.querySelectorAll('.proof-actions>button,.proof-actions>.proof-check')].map(e=>e.getBoundingClientRect().width)`);assert.ok(Math.max(...widths)-Math.min(...widths)<1,'proof buttons equal width');
 await win.webContents.executeJavaScript(`document.querySelector('#proofPromptInput').value='优先校对型号和数字';document.querySelector('#proofPromptSave').click()`);await wait(150);
 assert.equal((await win.webContents.executeJavaScript('window.cdrBridge.settingsGet()')).settings.proof.prompt,'优先校对型号和数字');
 fs.writeFileSync(path.join(out,'proof-489.png'),(await win.capturePage()).toPNG());
 assert.equal(await win.webContents.executeJavaScript(`(()=>{const strip=document.querySelector('#jumpStrip').getBoundingClientRect(),stream=document.querySelector('#resultStream').getBoundingClientRect();return stream.top>=strip.bottom&&stream.height>=100&&stream.bottom<=innerHeight+1;})()`),true,'proof result stream occupies the final row');
 fs.writeFileSync(path.join(out,'proof-compact-fixed.png'),(await win.capturePage()).toPNG());
 await hostNoticeVisibility(win);
 await editingStateDedupe(win);
 await promptFoldLayout(win,out,'proof','图校');
 await promptFoldLayout(win,out,'ocr','OCR');
 await checkRunCollapsing(win);
 await checkPanelLayout(win,out);
 assert.equal(await win.webContents.executeJavaScript(`(()=>{currentCdrSnapshot={documentToken:'test',items:[]};currentCdrText=true;resetCheck();return currentCdrSnapshot===null&&!currentCdrText;})()`),true,'reset discards the CDR snapshot');
 await require('./stability-ui').run(win,root);
 fs.writeFileSync(path.join(out,'smoke-result.json'),JSON.stringify({passed:true,checks:['last-settings-tab','all-tool-panels','ocr-api-gate','proof-api-gate','ocr-grid','clear-history'],consoleErrors:errors},null,2));
 assert.deepEqual(errors,[]);await require('./model-management-ui').run(win);await require('./ui-499').run(win,root);console.log('ELECTRON SMOKE PASSED');
}
// 2026-09-10 反馈整改：校对面板从"顶部范围下拉 + 上一条/下一条 + 结果占位"改成
// "空面板什么都不显示 → 出结果才显示 → 错误条目逐条点击定位"，设置折叠也统一成
// 一行一项。这些都是纯排版约定，只有截图 + 几何断言能守住，写成用例免得下一轮又走样。
async function checkPanelLayout(win,out){
 const js=s=>win.webContents.executeJavaScript(s);
 win.setContentSize(360,560);
 await js('activateTab("check")');await wait(120);
 // 本套件前面清过一次数据（onDataCleared → resetCheck → 状态"已重置"）。这里要断言的是
 // "刚打开、什么都没做过"的样子，所以先把状态清掉——setCheckStatus('') 收起整行本身
 // 就是这次要保住的新行为。
 await js("setCheckStatus('')");
 const bare=await js(`({nav:!!document.querySelector('#prevMissingBtn,#nextMissingBtn'),
   scopeInToolbar:!!document.querySelector('.check-tools #cdrTextScope'),
   scopeInFold:!!document.querySelector('#checkPromptFold #cdrTextScope'),
   statusShown:!document.querySelector('#checkStatus').hidden,
   resultShown:!document.querySelector('#checkResult').hidden,
   progressShown:!document.querySelector('#checkProgress').hidden})`);
 assert.deepEqual(bare,{nav:false,scopeInToolbar:false,scopeInFold:true,statusShown:false,resultShown:false,progressShown:false},
  '空校对面板上不该有导航行、顶部范围下拉，或任何状态/结果/进度占位');
 // 设置折叠：每项一行，标签列对齐，保存在左、恢复默认在右，两个等宽。
 await js(`document.querySelector('#checkPromptFold').open=true`);await wait(120);
 const fold=await js(`(()=>{const rows=[...document.querySelectorAll('#checkPromptFold .prompt-line,#checkPromptFold .feature-model-picker')];
   const labels=rows.map(r=>Math.round(r.querySelector('span').getBoundingClientRect().width));
   const controls=rows.map(r=>Math.round(r.querySelector('select,input').getBoundingClientRect().width));
   const actions=[...document.querySelectorAll('#checkPromptFold .prompt-actions button')];
   const box=document.querySelector('#checkPromptFold .prompt-row').getBoundingClientRect();
   return {rows:rows.length,labelSpread:Math.max(...labels)-Math.min(...labels),controlSpread:Math.max(...controls)-Math.min(...controls),
     actions:actions.map(b=>b.textContent),actionSpread:Math.round(Math.abs(actions[0].getBoundingClientRect().width-actions[1].getBoundingClientRect().width)),
     saveLeft:actions[0].getBoundingClientRect().left<actions[1].getBoundingClientRect().left,
     overflow:rows.some(r=>r.getBoundingClientRect().right>box.right+1),
     aiOnlyNote:document.querySelector('#checkPromptFold').textContent.includes('仅 AI 模式生效')};})()`);
 assert.equal(fold.rows,4,'校对方式 / 模型 / 校对范围 / 超时 各占一行');
 assert.ok(fold.labelSpread<=1,'标签列必须等宽对齐，实测差 '+fold.labelSpread);
 assert.ok(fold.controlSpread<=1,'控件都占满同一行剩余宽度，实测差 '+fold.controlSpread);
 assert.deepEqual(fold.actions,['保存','恢复默认']);
 assert.equal(fold.saveLeft,true,'保存在左、恢复默认在右');
 assert.ok(fold.actionSpread<=1,'保存/恢复默认等宽');
 assert.equal(fold.overflow,false,'折叠里的控件不能溢出面板');
 assert.equal(fold.aiOnlyNote,false,'"仅 AI 模式生效"已按反馈去掉');
 // 「校对范围」是折叠里唯一一个不走「保存」按钮的控件（改了立刻生效），所以要单独
 // 看住它确实被记住了——否则每次开窗口都退回"当前页"，用户会以为设置没保存。
 await js(`(()=>{const s=document.querySelector('#cdrTextScope');s.value='document';s.dispatchEvent(new Event('change'));})()`);
 await wait(200);
 assert.equal((await js('window.cdrBridge.settingsGet()')).settings.check.scope,'document','校对范围要写进设置');
 await js(`(()=>{const s=document.querySelector('#cdrTextScope');s.value='page';s.dispatchEvent(new Event('change'));})()`);
 await wait(200);
 assert.equal((await js('window.cdrBridge.settingsGet()')).settings.check.scope,'page');
 fs.writeFileSync(path.join(out,'check-settings.png'),(await win.capturePage()).toPNG());
 // 窄窗口（用户实际就在 ~350px 用，最小还能拖到 240px）：控件不许溢出，面板不许横向滚动。
 for(const width of [280,240]){
  win.setContentSize(width,560);await wait(140);
  const narrow=await js(`(()=>{const panel=document.querySelector('.check-panel');
    const box=panel.getBoundingClientRect();
    const rows=[...document.querySelectorAll('#checkPromptFold .prompt-line,#checkPromptFold .feature-model-picker,#checkPromptFold .prompt-actions,#checkPromptFold .prompt-block')];
    const over=rows.filter(r=>r.getBoundingClientRect().right>box.right+1).length;
    return {over,scroll:panel.scrollWidth>panel.clientWidth+1,
      labels:[...document.querySelectorAll('#checkPromptFold .prompt-line>span')].map(s=>Math.round(s.getBoundingClientRect().width))};})()`);
  assert.equal(narrow.over,0,width+'px 宽时设置折叠里有 '+narrow.over+' 行溢出面板');
  assert.equal(narrow.scroll,false,width+'px 宽时校对面板出现了横向滚动条');
  assert.ok(new Set(narrow.labels).size===1,width+'px 宽时标签列不再等宽：'+narrow.labels.join('/'));
 }
 win.setContentSize(360,560);await wait(140);
 await js(`document.querySelector('#checkPromptFold').open=false`);
 // 出结果之后：汇总带不匹配条数和耗时，错误条目逐条可点，底下不再有「当前 CDR 文字」。
 let located=null;
 const {ipcMain}=require('electron');
 ipcMain.removeHandler('plugin:locate');ipcMain.handle('plugin:locate',(_e,payload)=>{located=payload;return {ok:true};});
 await js(`(()=>{lastCheckResult={ok:true,mode:'exact',found:['UK12 EU30.5 US13'],missing:['260829 鑫文 1649W-188A 缩小'],partial:[],uncovered:[],
    missingEntries:[{text:'260829 鑫文 1649W-188A 缩小',count:2,id:'obj-1',page:1,status:'missing',unmatched:['款号多字母 W，主稿为 1649-188A']}],
    documentItems:[{text:'第 1 页占位',page:1,id:'obj-9'}],documentToken:'test',elapsedMs:1234};
   lastCheckReportText='report';missingItems=lastCheckResult.missingEntries;missingIndex=-1;renderCheckReport();})()`);
 await wait(80);
 const shown=await js(`({resultShown:!document.querySelector('#checkResult').hidden,
   summary:document.querySelector('.check-summary').textContent,
   elapsed:document.querySelector('.check-elapsed')?.textContent,
   cdrTextList:document.querySelector('#checkResult').textContent.includes('当前 CDR 文字'),
   locateButtons:document.querySelectorAll('#checkResult [data-locate-text]').length,
   clickable:document.querySelectorAll('#checkResult [data-missing-index]').length})`);
 assert.equal(shown.resultShown,true);
 assert.ok(shown.summary.includes('不匹配 1'),'汇总要写明不匹配多少条，实测 '+shown.summary);
 assert.ok(String(shown.elapsed||'').includes('耗时 1.2 秒'),'结果末尾要写明这次校对耗时，实测 '+shown.elapsed);
 assert.equal(shown.cdrTextList,false,'底下那份「当前 CDR 文字」清单已按反馈去掉');
 assert.equal(shown.locateButtons,0);
 assert.equal(shown.clickable,1,'错误条目本身就是可点的定位入口');
 await js(`document.querySelector('#checkResult [data-missing-index="0"]').click()`);await wait(80);
 assert.equal(located&&located.id,'obj-1','点错误条目要把这一条定位到 CDR');
 assert.equal(await js(`document.querySelector('#checkResult [data-missing-index="0"]').classList.contains('current')`),true);
 fs.writeFileSync(path.join(out,'check-panel.png'),(await win.capturePage()).toPNG());
}
// 每次 setEditing 都是一趟到 CDR 的命名管道往返，还是在 CDR 的 UI 线程上执行的。
// 在两个输入框之间点一下会连着触发 focusout + focusin，两次都报 true——纯属白跑。
// 这条用例守住"状态没变就不发"，以及"焦点离开输入控件必须报一次 false"（CDR 侧靠这个
// 字段决定要不要注册全局热键，漏了就会表现为"快捷键忽然按不出来"）。
async function editingStateDedupe(win){
 const {ipcMain}=require('electron');
 const calls=[];
 ipcMain.removeHandler('plugin:editing');
 ipcMain.handle('plugin:editing',(_event,editing)=>{calls.push(!!editing);return {ok:true};});
 const js=s=>win.webContents.executeJavaScript(s);
 await js("activateTab('check');document.querySelector('#checkPromptFold').open=true");await wait(140);
 // 离屏渲染的窗口不会派发 focusin/focusout（element.focus() 只改 activeElement）。
 // 监听器读的是真实的 document.activeElement，所以这里"真的移动焦点 + 手动补一个
 // 冒泡的 focusin"，被测的判断逻辑和真实浏览器里跑的完全一样。
 const focusTo=async id=>{await js("(()=>{document.querySelector('#"+id+"').focus();"
  +"document.dispatchEvent(new FocusEvent('focusin',{bubbles:true}));})()");await wait(60);};
 await focusTo('loadCompareBtn');            // 归一起点："不在输入"
 calls.length=0;
 await focusTo('checkTimeoutInput');
 assert.deepEqual(calls,[true],'聚焦输入框要报一次"正在输入"，实测 '+JSON.stringify(calls));
 calls.length=0;
 await focusTo('checkPromptInput');
 await focusTo('checkTimeoutInput');
 assert.deepEqual(calls,[],'输入框之间来回切换时"是否在输入"没变，不该再往 CDR 发 pluginEditing，实测 '+JSON.stringify(calls));
 await focusTo('loadCompareBtn');
 assert.deepEqual(calls,[false],'焦点离开输入控件必须报一次"不在输入"，实测 '+JSON.stringify(calls));
 await js("document.querySelector('#checkPromptFold').open=false;document.activeElement.blur()");await wait(60);
}
// 图校（proofPromptFold）/ 识别（ocrPromptFold）两个设置折叠与校对折叠共用一套排版：
// 每项一行、标签固定宽度靠左、控件占满剩余宽度，最后一排是「保存 | 恢复默认」。
async function promptFoldLayout(win,out,prefix,label){
 const js=s=>win.webContents.executeJavaScript(s);
 win.setContentSize(360,560);
 await js('activateTab('+JSON.stringify(prefix)+')');await wait(120);
 await js('document.querySelector("#'+prefix+'PromptFold").open=true');await wait(140);
 const fold=await js('(()=>{const root=document.querySelector("#'+prefix+'PromptFold");'
  +'const rows=[...root.querySelectorAll(".prompt-line")];'
  +'const labels=rows.map(r=>Math.round(r.querySelector("span").getBoundingClientRect().width));'
  +'const controls=rows.map(r=>Math.round(r.querySelector("select,input").getBoundingClientRect().width));'
  +'const actions=[...root.querySelectorAll(".prompt-actions:not(.prompt-actions-wide) button")];'
  +'const box=root.querySelector(".prompt-row").getBoundingClientRect();'
  +'return {rows:rows.length,labelSpread:Math.max(...labels)-Math.min(...labels),controlSpread:Math.max(...controls)-Math.min(...controls),'
  +'actions:actions.map(b=>b.textContent),saveLeft:actions[0].getBoundingClientRect().left<actions[1].getBoundingClientRect().left,'
  +'actionSpread:Math.round(Math.abs(actions[0].getBoundingClientRect().width-actions[1].getBoundingClientRect().width)),'
  +'overflow:[...root.querySelectorAll(".prompt-line,.prompt-actions,.prompt-block")].some(r=>r.getBoundingClientRect().right>box.right+1)};})()');
 assert.ok(fold.rows>=1,label+'设置里至少要有一行"标签 + 控件"');
 assert.ok(fold.labelSpread<=1,label+'设置的标签列必须等宽对齐，实测差 '+fold.labelSpread);
 assert.ok(fold.controlSpread<=1,label+'设置的控件必须都占满同一行剩余宽度，实测差 '+fold.controlSpread);
 assert.deepEqual(fold.actions,['保存','恢复默认'],label+'设置最后一排是「保存 | 恢复默认」');
 assert.equal(fold.saveLeft,true,label+'设置里保存在左、恢复默认在右');
 assert.ok(fold.actionSpread<=1,label+'设置里这两个按钮要等宽');
 assert.equal(fold.overflow,false,label+'设置里的控件不能溢出面板');
 fs.writeFileSync(path.join(out,prefix+'-settings.png'),(await win.capturePage()).toPNG());
 await js('document.querySelector("#'+prefix+'PromptFold").open=false');
}
// AI 模式下每跑一次校对都是真金白银。runCheckIfReady 被好几处调用（导入主稿、读 CDR
// 文本、改忽略标点/大小写、改校对范围、保存校对设置），连着改两个开关原来会连着发两次
// 模型请求——checkRevision 只保证"后一次的结果覆盖前一次"，先发出去的那次照样计费。
// 这条用例守住"连着触发 N 次，最多只发 2 次请求（当前这次 + 收尾那次）"。
async function checkRunCollapsing(win){
 const {ipcMain}=require('electron');
 let compares=0;
 ipcMain.removeHandler('check:compare');
 ipcMain.handle('check:compare',async()=>{
  compares++;
  await new Promise(resolve=>setTimeout(resolve,120));
  return {ok:true,mode:'exact',found:[],missing:[],partial:[],uncovered:[],entries:[],
   missingEntries:[],partialEntries:[],documentItems:[],documentToken:'t',elapsedMs:5,report:'r'};
 });
 const js=s=>win.webContents.executeJavaScript(s);
 await js("activateTab('check');mainDraftPaths=['master.txt'];currentCdrText=true;currentCdrSnapshot={documentToken:'t',items:[]};");
 await js("Promise.all([runCheckIfReady(),runCheckIfReady(),runCheckIfReady(),runCheckIfReady()])");
 await wait(250);
 assert.equal(compares,2,'连着触发 4 次校对，最多只该发出 2 次请求（当前这次 + 收尾那次），实测 '+compares);
 await js("resetCheck()");await wait(60);
}
// 2026-09-10：快捷键被别的程序占用时，原来只往「工具」面板里的 #pluginNotice 写一句，
// 用户在 OCR/图校/校对面板上按快捷键没反应却看不到任何解释。改成标签栏之上的横幅，
// 这条用例守住"任何面板都看得见"和"错误消失后自己收起来"。
async function hostNoticeVisibility(win){
 const js=s=>win.webContents.executeJavaScript(s);
 const shown=async()=>js(`(()=>{const el=document.querySelector('#hostNotice');
   if(!el||el.hidden)return null;
   const box=el.getBoundingClientRect();
   return box.width>0&&box.height>0?el.textContent:null;})()`);
 assert.equal(await shown(),null,'没有错误时横幅不该出现');
 for(const panel of ['ocr','proof','check','tools']){
  await js(`activateTab(${JSON.stringify(panel)},false);handlePluginLaunch({panel:${JSON.stringify(panel==='tools'?'tools':panel)},tool:'group',theme:'dark',shortcutError:'快捷键被其他程序占用'})`);
  await wait(60);
  const text=await shown();
  assert.ok(text&&text.includes('快捷键被其他程序占用'),panel+' 面板上也必须看得见快捷键错误，实测 '+JSON.stringify(text));
 }
 await js(`handlePluginLaunch({panel:'tools',tool:'group',theme:'dark',shortcutError:''})`);await wait(60);
 assert.equal(await shown(),null,'错误消失后横幅要自己收起来');
}
module.exports={run};
