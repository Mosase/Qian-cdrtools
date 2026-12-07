const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
async function run(win,root){const {ipcMain}=require('electron'),js=s=>win.webContents.executeJavaScript(s).catch(e=>{throw Error('UI case: '+s+'\n'+e.message);}),wait=ms=>new Promise(r=>setTimeout(r,ms));let submitted,copied,latencyModel;
 ipcMain.removeHandler('modelhub:latency');ipcMain.handle('modelhub:latency',(_,p)=>{latencyModel=p.model;return {ok:true,firstTokenMs:123,headersMs:20,model:p.model};});
 await js(`activateTab('settings');activateSettingsPage('engineSettings');storeHubProvider();hubProviderId='paddle';renderHubProvider();document.querySelector('#hubModels').options[0].selected=true;document.querySelector('#hubFirstToken').onclick()`);
 assert.equal(latencyModel,'PaddleOCR-VL-1.6');assert.match(await js(`document.querySelector('#hubLatencyNotice').textContent`),/首 token 123 ms/);
 ipcMain.removeHandler('plugin:previewReplaceText');ipcMain.handle('plugin:previewReplaceText',(_,p)=>{submitted=p;return {ok:true,previewId:'499',targets:[{id:'a'}],missed:0};});
 ipcMain.removeHandler('clipboard:writeText');ipcMain.handle('clipboard:writeText',(_,text)=>{copied=text;return {ok:true};});
 win.setContentSize(400,500);
 await js(`activateTab('ocr');ocrResults=[];appendOcrResult(${JSON.stringify({ok:true,text:['FIRST','SECOND','THIRD'].join('\n'),blocks:[{text:['FIRST','SECOND','THIRD'].join('\n')}],elapsedMs:20})});`);await wait(80);
 assert.equal(await js(`document.querySelectorAll('.ocr-replace-row').length`),3);
 // P2-5c added a jump-strip (识别队列/结果跳转) between the notice/timing controls and
 // the result list, which the pre-P2-5 threshold below didn't account for.
 assert.equal(await js(`document.querySelector('.ocr-replace-row').getBoundingClientRect().top-document.querySelector('#ocrJumpStrip').getBoundingClientRect().bottom<60`),true,'first row follows the jump strip without blank stretch');
 await js(`(()=>{const fields=document.querySelectorAll('.ocr-replace-input');fields[0].value='123';fields[2].value='ABC';for(const field of fields)field.dispatchEvent(new Event('input',{bubbles:true}));})()`);
 await js('replaceOcrText(0)');assert.deepEqual(submitted.pairs,[{find:'123',replace:'FIRST'},{find:'ABC',replace:'THIRD'}]);assert.equal(submitted.wholeWord,false);
 await js(`copyOcrBlock({target:document.querySelectorAll('.ocr-block')[1]})`);assert.equal(copied,'SECOND');
 // 第七轮 A2（用户反馈"OCR 和图校返回的结果按照最新的在上面排列"）：三次截图之后，
 // 列表里第一行是最后一次识别的结果，跳转条也是"新在左"。下标（data-ocr-row）仍然指向
 // ocrResults 数组的真实位置，替换/复制不能因为倒序而错位。
 await js(`activateTab('ocr');ocrResults=[];ocrSeq=0;document.querySelector('#ocrJumpStrip').innerHTML='';`);
 for(const word of ['OLDEST','MIDDLE','NEWEST'])await js(`appendOcrResult({ok:true,text:'${word}',blocks:[{text:'${word}'}],elapsedMs:1})`);
 await wait(80);
 assert.deepEqual(await js(`Array.from(document.querySelectorAll('.ocr-block'),e=>e.textContent)`),['NEWEST','MIDDLE','OLDEST'],'OCR 结果最新的排在最上面');
 assert.deepEqual(await js(`Array.from(document.querySelectorAll('#ocrJumpStrip button'),e=>e.textContent)`),['3','2','1'],'OCR 跳转条最新的在最左');
 assert.deepEqual(await js(`Array.from(document.querySelectorAll('.ocr-block'),e=>e.dataset.ocrRow)`),['2','1','0'],'倒序显示，但下标仍指向数组真实位置');
 await js(`(()=>{const f=document.querySelector('.ocr-replace-input');f.value='TOP';f.dispatchEvent(new Event('input',{bubbles:true}));})()`);
 await js('replaceOcrText(2)');assert.deepEqual(submitted.pairs,[{find:'TOP',replace:'NEWEST'}],'最上面那行的输入框对应的是最新那条结果');
 await js(`activateTab('proof');proofSeq=0;document.querySelector('#jumpStrip').innerHTML='';document.querySelector('#resultStream').innerHTML='';`);
 for(const n of [1,2,3])await js(`appendProofResult({ok:true,id:'p${n}',summary:{diff:${n}},pairs:[{leftText:'L${n}',rightText:'R${n}',status:'ok'}]},{silent:true})`);
 await wait(80);
 assert.deepEqual(await js(`Array.from(document.querySelectorAll('#resultStream .result-block'),e=>e.id)`),['proof-3','proof-2','proof-1'],'图校结果最新的排在最上面');
 assert.deepEqual(await js(`Array.from(document.querySelectorAll('#jumpStrip button'),e=>e.textContent)`),['3','2','1'],'图校跳转条最新的在最左');
 fs.writeFileSync(path.join(root,'tests/artifacts/ocr-499.png'),(await win.capturePage()).toPNG());
 await js(`activateTab('check');lastCheckResult={found:['291-368-058','N78-432-053','291-368-106','N79-714-055','291-368-058'],missing:[]};missingItems=[];renderCheckReport();`);
 assert.deepEqual(await js(`Array.from(document.querySelectorAll('.check-line.ok b'),e=>e.textContent)`),['291-368-058','291-368-058','291-368-106','N78-432-053','N79-714-055']);
 await js(`activateTab('proof');document.querySelector('#resultStream').innerHTML='<div id="proof-test"></div>';renderProofReviewItem(document.querySelector('#proof-test'),1,{pairs:[{leftText:'123',rightText:'124',status:'mismatch',reason:'should not appear'}]});`);
 assert.equal(await js(`document.querySelector('.proof-reason').textContent.trim()`),'×');
 win.setContentSize(310,400);await js(`activateTab('tools');renderTool('dimensions');document.querySelector('#tool-unit').value='none';`);
 const opts=await js('toolOptions()');assert.equal(opts.unit,'none');assert.equal(opts.showUnit,false);assert.equal(opts.contentOnly,false);
 assert.equal(await js(`!!document.querySelector('#tool-showUnit,#tool-contentOnly')`),false);
 await wait(150);fs.writeFileSync(path.join(root,'tests/artifacts/dimensions-499.png'),(await win.capturePage()).toPNG());
 console.log('PASS 4.9.9 UI: linewise OCR, blank rows, whole word, copy, top alignment, sorted matches, proof cross, dimension controls, newest-first result order');
}
module.exports={run};
