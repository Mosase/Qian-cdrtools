let imageSourceLoaded=false,imageBusy=false;
function imageNotice(text){$('#imageNotice').textContent=text;}
function imageResultButtons(hasResult){for(const id of ['saveGeneratedImage','importGeneratedImage','sendVector','importVector'])$('#'+id).disabled=!hasResult;}
// P2-7: 三段进度（reading/uploading/generating，见 image-generation.js 的
// imagegen:progress 推送）。生成阶段服务端不给真实进度，用不确定态条纹动画 + 已用
// 秒数，不假装百分比；prefers-reduced-motion 下降级为静态条 + 秒数。
function setImageProgress(stage,elapsedMs){
 const wrap=$('#imageProgress'),bar=$('#imageProgressBar'),label=$('#imageProgressLabel');
 if(!wrap||!bar||!label)return;
 if(!stage){wrap.hidden=true;label.hidden=true;return;}
 wrap.hidden=false;label.hidden=false;bar.dataset.stage=stage;
 const stageLabel={reading:'读取选中图片…',uploading:'上传中…',generating:'生成中…'}[stage]||'处理中…';
 label.textContent=stage==='generating'?`${stageLabel}已用 ${Math.max(1,Math.round((elapsedMs||0)/1000))} 秒`:stageLabel;
}
async function loadImageSource(){
 if(imageBusy)return;imageBusy=true;
 try{
  const result=await window.cdrBridge.imageCapture();
  if(!result.ok)throw new Error(result.error);
  imageSourceLoaded=true;
  $('#imageSource').src=result.preview;$('#imageSource').hidden=false;
  $('#generatedPreview').hidden=true;imageResultButtons(false);
  const info=$('#imageSourceInfo');
  if(info){info.textContent=`已读取 ${result.documentName} 第 ${result.page} 页 · ${result.w.toFixed(2)} × ${result.h.toFixed(2)} mm`;info.hidden=false;}
 }catch(e){imageSourceLoaded=false;imageNotice(e.message);}
 finally{imageBusy=false;}
}
function restoreImageDraft(){try{const d=appConfig.draft||JSON.parse(localStorage.getItem('feature-draft')||'{}');if(d.imagePrompt!==undefined)$('#imagePrompt').value=d.imagePrompt;}catch{}}
function installImageGenerationUI(){
 $('main.content').insertAdjacentHTML('beforeend',`<section class="panel plugin-panel" data-panel="imagegen">
   <div class="imagegen-engine-row">
     <label class="field"><span>生图引擎</span><select id="imageEngine"><option>OpenAI</option><option>Gemini</option></select></label>
     <label class="field"><span>输出分辨率</span><select id="imageSize"><option>1K</option></select></label>
   </div>
   <small id="imageCostHint"></small>
   <label class="field"><span>提示词</span><textarea id="imagePrompt" rows="4" maxlength="16000" placeholder="描述图片的修改要求"></textarea></label>
   <!-- 第六轮 W5：6 个按钮同尺寸、上下对齐。primary（蓝底）按用户后续反馈保留在「生成」
        上——它是这个面板的主操作，统一的是尺寸和排列，不是把主按钮也抹平。 -->
   <div class="image-actions"><button id="generateImage" class="primary" type="button">生成</button><button id="cancelImage" type="button" disabled>取消</button></div>
   <div id="imageSourceInfo" class="muted-line" hidden></div>
   <!-- 用户反馈修复：预览图的 src 是 data:image/png;base64,…（整张图，几 MB）。把它直接拖进
        CDR，Chromium 递过去的是这串 URL 文本，CDR 会当成文字粘贴——先冻住很久，再吐出一屏
        base64 乱码。禁掉拖拽，导入请走「导入 CDR」（那条路才会按原图位置和尺寸放回去）。 -->
   <img id="imageSource" hidden alt="原图" draggable="false">
   <div class="imagegen-progress" id="imageProgress" hidden><div class="imagegen-progress-bar" id="imageProgressBar"></div></div>
   <div id="imageProgressLabel" class="muted-line" hidden></div>
   <img id="generatedPreview" hidden alt="生成结果预览" draggable="false">
   <div class="image-actions"><button id="importGeneratedImage" type="button" disabled>导入 CDR</button><button id="saveGeneratedImage" type="button" disabled>保存图片</button></div>
   <div class="image-actions"><button id="sendVector" type="button" disabled>发送 Vector Magic</button><button id="importVector" type="button" disabled>选择矢量图导回</button></div>
   <input id="vectorOutputPath" readonly hidden aria-label="矢量图导出目录">
   <p id="imageNotice" role="status">选择 CDR 位图并填写提示词。</p>
 </section>`);
 $('#imageEngine').value=bridgeSettings.imagegen?.provider||'OpenAI';$('#imageEngine').onchange=async()=>{const r=await window.cdrBridge.settingsSave({imagegen:{provider:$('#imageEngine').value}});if(r.ok)bridgeSettings=r.settings;else imageNotice(r.error);};
 $('#imageSize').onchange=()=>{appConfig.draft={...(appConfig.draft||{}),imageSize:$('#imageSize').value};window.cdrBridge.writeConfig({draft:appConfig.draft});refreshImageOptions();};refreshImageOptions(appConfig.draft?.imageSize);
 window.cdrBridge.onImageProgress?.(({stage,elapsedMs})=>setImageProgress(stage,elapsedMs));
 // P2-7: 没有单独的“读取选中图片”按钮了——点“生成”本来就会先读取，每次都重新读，
 // 不再用 imageSourceLoaded 缓存旧的一次性读取结果（换了选择也能立刻用上新图）。
 $('#generateImage').onclick=async()=>{
  if(imageBusy)return;
  $('#generateImage').disabled=true;
  await loadImageSource();
  if(!imageSourceLoaded){$('#generateImage').disabled=false;setImageProgress(null);return;}
  imageBusy=true;$('#cancelImage').disabled=false;
  try{
   const result=await window.cdrBridge.imageGenerate({prompt:$('#imagePrompt').value,preview:true,imageSize:$('#imageSize').value});
   imageResultButtons(result.hasResult);
   if(!result.ok)throw new Error(result.error);
   $('#generatedPreview').src=result.preview;$('#generatedPreview').hidden=false;
   imageNotice(result.message+' · '+result.width+'×'+result.height+' px'+(result.usage?.totalTokens?' · 用量 '+result.usage.totalTokens+' tokens':''));
  }catch(e){imageNotice(e.message);}
  finally{imageBusy=false;$('#generateImage').disabled=false;$('#cancelImage').disabled=true;setImageProgress(null);}
 };
 $('#cancelImage').onclick=()=>window.cdrBridge.imageCancel();
 for(const [id,method] of [['saveGeneratedImage','imageSave'],['importGeneratedImage','imageImport'],['sendVector','vectorSend'],['importVector','vectorImport']])$('#'+id).onclick=async()=>{
  const button=$('#'+id);button.disabled=true;let keepDisabled=false;
  try{
   const r=await window.cdrBridge[method]();
   if(!r.canceled)imageNotice(r.ok?r.message||'已保存':r.error);
   if(r.ok&&id==='sendVector'){$('#vectorOutputPath').value=r.path;$('#vectorOutputPath').hidden=false;}
   // 用户反馈修复：导入成功后按钮保持禁用——之前一律重新启用，用户看不出"已经导入过"，
   // 再点一次只会撞上一句报错（后端已经把重复点击变成无害的原样成功回显，这里顺手把
   // 按钮状态也理清楚）。取消/失败仍然要能重试；下一次生成会经 imageResultButtons()
   // 重新启用。
   keepDisabled=r.ok&&(id==='importGeneratedImage'||id==='importVector');
  }catch(e){imageNotice(e.message);}
  finally{if(!keepDisabled)button.disabled=false;}
 };
 window.cdrBridge.onVectorResult(r=>imageNotice(r.ok?r.message:r.error));
 $('.settings-tabs').insertAdjacentHTML('beforeend','<button class="settings-tab" data-settings-tab="imageSettings">生图 / 矢量</button>');
 $('.settings-pages').insertAdjacentHTML('beforeend',`<section class="settings-page" data-settings-page="imageSettings"><fieldset><legend>OpenAI 兼容生图 API</legend><label class="field"><span>API 地址</span><input id="imageApiUrl" placeholder="https://你的服务/v1"></label><label class="field"><span>API Key</span><input id="imageApiToken" type="password" autocomplete="off"></label><label class="field"><span>图片模型</span><input id="imageApiModel" placeholder="支持 images/edits 的模型 ID"></label><button id="saveImageApi">保存生图 API</button><p id="imageApiNotice"></p><p>Gemini 的地址、密钥及生图模型在“引擎”页单独设置。</p></fieldset><fieldset><legend>Vector Magic</legend><label class="field"><span>程序路径</span><input id="vectorExePath" placeholder="选择 Vector Magic.exe"></label><button id="chooseVectorExe">选择程序</button> <button id="saveVectorExe">保存路径</button><p id="vectorExeNotice"></p></fieldset></section>`);
 const cfg=bridgeSettings.imagegen||{};$('#imageApiUrl').value=cfg.apiUrl||'';$('#imageApiToken').value=cfg.token||'';$('#imageApiModel').value=cfg.model||'';
 $('#saveImageApi').onclick=async()=>{const r=await window.cdrBridge.settingsSave({imagegen:{apiUrl:$('#imageApiUrl').value.trim(),token:$('#imageApiToken').value.trim(),model:$('#imageApiModel').value.trim()}});if(r.ok)bridgeSettings=r.settings;$('#imageApiNotice').textContent=r.ok?'已保存':r.error;};
 $('#vectorExePath').value=bridgeSettings.vectorMagic?.executable||'';
 $('#chooseVectorExe').onclick=async()=>{const r=await window.cdrBridge.vectorExe();if(r.ok){$('#vectorExePath').value=r.path;$('#saveVectorExe').click();}};
 $('#saveVectorExe').onclick=async()=>{const r=await window.cdrBridge.settingsSave({vectorMagic:{executable:$('#vectorExePath').value.trim()}});if(r.ok)bridgeSettings=r.settings;$('#vectorExeNotice').textContent=r.ok?'已保存':r.error;};
}

let imageOptionsRevision=0;
async function refreshImageOptions(preferred){const revision=++imageOptionsRevision;const select=$('#imageSize');if(!select)return;const wanted=preferred||select.value||appConfig.draft?.imageSize||'1K';let result=await window.cdrBridge.imageOptions(wanted);if(!result.ok)result=await window.cdrBridge.imageOptions('1K');if(!result.ok||revision!==imageOptionsRevision)return;select.innerHTML=result.sizes.map(size=>'<option '+(size===result.size?'selected':'')+'>'+size+'</option>').join('');select.disabled=result.protocol!=='gemini'||result.sizes.length===1;$('#imageCostHint').textContent=result.protocol==='gemini'&&result.outputUsd?'官方图片输出参考 $'+result.outputUsd+' / 张，输入另计；别名模型以实际计费为准。':'当前接口使用模型默认尺寸，价格以服务商为准。';}
