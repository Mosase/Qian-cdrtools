'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
async function run(win,root){
 const {ipcMain}=require('electron');let previewCalls=0,applyCalls=0,completePreview,delay=false;
 ipcMain.removeHandler('plugin:previewReplaceText');ipcMain.handle('plugin:previewReplaceText',(_event,payload)=>{
  previewCalls++;const result={ok:true,previewId:'test-'+previewCalls,documentName:'回归测试文档',scope:payload.scope,targets:[{id:'shape1',page:1,original:payload.pairs[0].find,replacement:payload.pairs[0].replace}],missed:0};
  return delay?new Promise(resolve=>{completePreview=()=>resolve(result);}):result;
 });
 ipcMain.removeHandler('plugin:replaceText');ipcMain.handle('plugin:replaceText',(_event,payload)=>{assert.ok(payload.previewId);assert.equal(payload.pairs,undefined);applyCalls++;return {ok:true,replaced:1,message:'已替换 1 处文本'};});
 const js=code=>win.webContents.executeJavaScript(code);
 await js(`activateTab('settings');activateSettingsPage('engineSettings');storeHubProvider();hubProviderId=hubDraft.providers[0].id;renderHubProvider();document.querySelector('#hubProviderName').value='接口 A 修改';document.querySelector('#hubProvider').value=hubDraft.providers[1].id;document.querySelector('#hubProvider').onchange();document.querySelector('#hubProviderName').value='接口 B 修改';saveSettings()`);
 const providers=(await js('window.cdrBridge.settingsGet()')).settings.modelHub.providers;assert.equal(providers[0].name,'接口 A 修改');assert.equal(providers[1].name,'接口 B 修改');
 await js(`(async()=>{const p=hubDraft.providers.find(p=>p.id===hubProviderId);await window.cdrBridge.providersSave([{id:p.id,base:{name:p.name},values:{name:'另一窗口修改'}}]);document.querySelector('#hubProviderName').value='本窗口未保存草稿';await saveSettings();})()`);
 assert.match(await js(`document.querySelector('#hubNotice').textContent`),/接口未保存/);
 assert.equal(await js(`document.querySelector('#hubProviderName').value`),'本窗口未保存草稿');
 assert.equal((await js('window.cdrBridge.settingsGet()')).settings.modelHub.providers[1].name,'另一窗口修改');
 await js(`document.querySelector('#hubReload').onclick()`);assert.equal(await js(`document.querySelector('#hubProviderName').value`),'另一窗口修改');
 await js(`activateTab('ocr');ocrResults=[];appendOcrResult({ok:true,id:'one',text:'新文字',blocks:[{text:'新文字'}],elapsedMs:5});`);
 assert.equal(await js(`document.querySelector('input[data-ocr-row="0"]').value`),'','screen OCR does not prefill unrelated CDR originals');
 await js(`(()=>{const input=document.querySelector('input[data-ocr-row="0"]');input.value='原文字';input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();input.setSelectionRange(1,2);const scope=document.querySelector('[data-ocr-scope="0"]');scope.value='selection';scope.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 await js(`appendOcrResult({ok:true,id:'two',text:'下一张',blocks:[{text:'下一张'}],elapsedMs:5})`);
 assert.deepEqual(await js(`({value:document.activeElement.value,start:document.activeElement.selectionStart,end:document.activeElement.selectionEnd,scope:document.querySelector('[data-ocr-scope="0"]').value})`),{value:'原文字',start:1,end:2,scope:'selection'});
 // P2-3/P2-5e: replaceOcrText(index) 直接替换——一次调用内部先 preview 再 apply，不再
 // 暴露单独的“预览”步骤或按钮。
 await js('replaceOcrText(0)');
 assert.equal(previewCalls,1);assert.equal(applyCalls,1,'a single replaceOcrText call must both preview and apply, with no separate confirm step');
 assert.equal(await js(`document.querySelector('[data-ocr-replace="0"]').textContent`),'替换');
 assert.equal(await js(`document.querySelector('[data-ocr-preview-button]')`),null,'the preview button is gone');
 assert.match(await js(`document.querySelector('#ocrNotice').textContent`),/已替换 1 处/);
 await new Promise(resolve=>setTimeout(resolve,200));
 fs.writeFileSync(path.join(root,'tests/artifacts/ocr-replacement-preview-496.png'),(await win.capturePage()).toPNG());
 // Stale-input race: edit the input while a replace is mid-flight (delayed preview
 // response); the pending call must notice the revision bump and bail out before apply.
 delay=true;await js('window.pendingReplace=replaceOcrText(0);void 0');
 for(let i=0;i<100&&!completePreview;i++)await new Promise(r=>setTimeout(r,20));assert.ok(completePreview);
 await js(`(()=>{const input=document.querySelector('input[data-ocr-row="0"]');input.value='用户新输入';input.dispatchEvent(new Event('input',{bubbles:true}));})()`);completePreview();await js('window.pendingReplace');
 assert.equal(applyCalls,1,'a stale preview (input changed mid-flight) must not go on to apply');
 assert.equal(await js(`document.querySelector('input[data-ocr-row="0"]').value`),'用户新输入');
 delay=false;
 await js(`(()=>{const scope=document.querySelector('[data-ocr-scope="0"]');scope.value='document';scope.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 await js(`(()=>{const input=document.querySelector('input[data-ocr-row="1"]');input.value='第二条输入';input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();input.setSelectionRange(2,3);pruneDisplayedResults(['one']);})()`);
 assert.deepEqual(await js(`({value:document.activeElement.value,start:document.activeElement.selectionStart})`),{value:'第二条输入',start:2});
 await js('window.cdrBridge.dataClear()');
 console.log('PASS stability UI: cross-provider bottom save, OCR direct replace, stale-input race, scope, focus and eviction');
}
module.exports={run};
