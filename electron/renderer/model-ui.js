'use strict';
let paddleWaitDirty=false;
let hubDraft=null,hubProviderId='',hubPickerSignature='',hubInitialIds=new Set();
function storeHubProvider(){if(!hubDraft||!$('#hubProviderName'))return;const p=hubDraft.providers.find(p=>p.id===hubProviderId);if(p)Object.assign(p,{name:$('#hubProviderName').value.trim()||'接口',protocol:$('#hubProtocol').value,apiUrl:$('#hubUrl').value.trim(),token:$('#hubToken').value.trim()});}
let hubBaseline=[],hubSaveQueue=Promise.resolve();
function providerChanges(providers,baseline){
 return [...baseline.filter(b=>!providers.some(p=>p.id===b.id)).map(b=>({id:b.id,remove:true,base:b})),...providers.flatMap(p=>{
  const base=baseline.find(b=>b.id===p.id),values={},before={};
  for(const field of ['name','protocol','apiUrl','token','models','hiddenModels'])if(!base||JSON.stringify(p[field])!==JSON.stringify(base[field])){values[field]=field==='hiddenModels'?(p[field]||[]):p[field];if(base)before[field]=base[field];}
  return Object.keys(values).length?[{id:p.id,create:!base,values,base:before}]:[];
 })];
}
function persistHubProviders(){
 const run=async()=>{
  if(!hubDraft)return null;
  storeHubProvider();
  const submitted=structuredClone(hubDraft.providers),changes=providerChanges(submitted,hubBaseline);
  if(!changes.length)return {ok:true,settings:bridgeSettings};
  const result=await window.cdrBridge.providersSave(changes);
  if(result.ok){
   // Capture input typed during IPC and rebase only those later edits onto the reply.
   storeHubProvider();
   const later=providerChanges(hubDraft.providers,submitted);
   bridgeSettings=result.settings;hubBaseline=structuredClone(result.settings.modelHub?.providers||[]);
   hubDraft.providers=structuredClone(hubBaseline);
   for(const change of later){if(change.remove){hubDraft.providers=hubDraft.providers.filter(p=>p.id!==change.id);continue;}let p=hubDraft.providers.find(p=>p.id===change.id);if(!p){p={id:change.id};hubDraft.providers.push(p);}Object.assign(p,change.values);}
   hubInitialIds=new Set(hubBaseline.map(p=>p.id));
   refreshHubPickers();renderHubProvider();
  }
  return result;
 };
 const pending=hubSaveQueue.then(run);hubSaveQueue=pending.catch(()=>{});return pending;
}
async function fetchHubProvider(id){
 storeHubProvider();
 const request=structuredClone(hubDraft.providers.find(p=>p.id===id));
 if(!request)throw Error('接口已不存在');
 const result=await window.cdrBridge.hubListModels(request);
 if(!result.ok)throw Error(result.error);
 storeHubProvider();
 const current=hubDraft.providers.find(p=>p.id===id);
 if(!current||['protocol','apiUrl','token'].some(k=>current[k]!==request[k]))throw Error('接口参数已修改，请重新拉取模型');
 current.models=result.models;return result;
}
function renderHubProvider(){
 $('#hubProvider').innerHTML=hubDraft.providers.map(p=>`<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join('');$('#hubProvider').value=hubProviderId;
 const p=hubDraft.providers.find(p=>p.id===hubProviderId);if(!p)return;
 $('#hubDelete').disabled=['openai','gemini','paddle'].includes(p.id);
 $('#hubProviderName').value=p.name;$('#hubProtocol').value=p.protocol;$('#hubUrl').value=p.apiUrl;$('#hubToken').value=p.token;
 $('#hubModels').innerHTML=(p.models||[]).map(m=>`<option value="${escapeHtml(m.id)}">${p.hiddenModels?.includes(m.id)?'［已隐藏］ ':''}${escapeHtml(m.id)}${m.name&&m.name!==m.id?' · '+escapeHtml(m.name):''}</option>`).join('');$('#hubNotice').textContent=(p.models?.length||0)+' 个型号';
}
async function savePaddleWaitSettings(){
 try{const value=Number($('#paddleTimeoutInput').value);if(!Number.isFinite(value)||value<120||value>600)throw Error('请输入 120–600 秒');
 const r=await window.cdrBridge.settingsSave({ocr:{paddleTimeoutSeconds:value}});if(!r.ok)throw Error(r.error||'等待时间保存失败');
 bridgeSettings=r.settings;paddleWaitDirty=false;$('#paddleTimeoutStatus').textContent='已保存，下次识别生效';return r;
 }catch(e){$('#paddleTimeoutStatus').textContent=e.message;throw e;}
}
function installModelUI(){
 hubDraft=structuredClone(bridgeSettings.modelHub||{providers:[],selections:{}});hubProviderId=hubDraft.providers[0]?.id||'';
 hubBaseline=structuredClone(hubDraft.providers);hubInitialIds=new Set(hubDraft.providers.map(p=>p.id));
 const page=$('[data-settings-page="engineSettings"]');
 // Keep legacy elements for backward-compatible config loading, outside the visible model settings.
 const legacy=document.createElement('div');legacy.hidden=true;while(page.firstChild)legacy.append(page.firstChild);page.append(legacy);
 page.insertAdjacentHTML('beforeend',`<fieldset class="model-hub"><legend>统一模型中心</legend><div class="hub-provider-row"><select id="hubProvider" aria-label="API 接口"></select><button id="hubAdd">新增接口</button><button id="hubDelete">删除接口</button></div><label class="field"><span>接口名称</span><input id="hubProviderName"></label><label class="field"><span>接口类型</span><select id="hubProtocol"><option value="openai">OpenAI 兼容</option><option value="gemini">Gemini 原生</option><option value="paddle">Paddle OCR</option></select></label><label class="field"><span>API 地址</span><input id="hubUrl" placeholder="https://服务商地址/v1"></label><label class="field"><span>API Key</span><input id="hubToken" type="password" autocomplete="off"></label><div class="hub-provider-row"><button id="hubFetch">拉取模型列表</button><button id="hubSave" class="primary">保存接口与模型</button></div><select id="hubModels" multiple size="6" aria-label="接口返回的模型列表"></select><div class="hub-provider-row"><button id="hubHideModels">隐藏选中</button><button id="hubShowModels">显示选中</button><button id="hubShowAllModels">全部显示</button></div><small>按 Ctrl 或 Shift 多选型号；隐藏后不再出现在功能栏。修改后保存生效。</small><button id="hubFirstToken" type="button" title="发送简短文本测试，可能产生少量 API 费用；不上传 CDR 内容">测试首 token 延迟</button><p id="hubLatencyNotice" role="status"></p><p id="hubNotice" role="status"></p><p class="hub-help">配置一次后，在 OCR、图校、生图窗口选择具体型号。Paddle 使用官方调用示例的固定型号；其余列表从接口获取。接口未注明模型用途时，请按服务商支持的功能选择。更新插件不会清空这里保存的 API。</p></fieldset>`);
 $('[data-settings-tab="engineSettings"]').textContent='模型中心';
 page.insertAdjacentHTML('beforeend','<fieldset class="paddle-wait-settings"><legend>Paddle OCR 任务等待</legend><label class="field"><span>等待秒数</span><input id="paddleTimeoutInput" type="number" min="120" max="600" step="30"></label><p>包含排队和识别时间。VL 1.6 默认等待 300 秒；按任务阶段每 1–5 秒查询进度。</p><button id="savePaddleTimeout" type="button">保存等待时间</button><span id="paddleTimeoutStatus" role="status"></span></fieldset>');
 $('#paddleTimeoutInput').value=Math.max(120,Math.min(600,Number(bridgeSettings.ocr?.paddleTimeoutSeconds)||300));
 $('#paddleTimeoutInput').oninput=()=>{paddleWaitDirty=true;};
 $('#savePaddleTimeout').onclick=()=>savePaddleWaitSettings().catch(()=>{});
 $('#hubProvider').onchange=()=>{storeHubProvider();hubProviderId=$('#hubProvider').value;renderHubProvider();};
 $('#hubNotice').insertAdjacentHTML('afterend','<button id="hubReload" type="button">重新读取（放弃接口草稿）</button>');
 $('#hubReload').onclick=async()=>{
  const button=$('#hubReload');button.disabled=true;
  try{await hubSaveQueue;const result=await window.cdrBridge.settingsGet();if(!result.ok)throw Error(result.error);
   bridgeSettings=result.settings;hubDraft=structuredClone(result.settings.modelHub);hubBaseline=structuredClone(hubDraft.providers);hubInitialIds=new Set(hubBaseline.map(p=>p.id));
   if(!hubDraft.providers.some(p=>p.id===hubProviderId))hubProviderId=hubDraft.providers[0]?.id||'';
   renderHubProvider();refreshHubPickers();$('#hubNotice').textContent='已重新读取，接口草稿已放弃。';
  }catch(e){$('#hubNotice').textContent=e.message;}finally{button.disabled=false;}
 };
 $('#hubFirstToken').onclick=async()=>{storeHubProvider();const selected=[...$('#hubModels').selectedOptions];if(selected.length!==1){$('#hubLatencyNotice').textContent='请只选中一个要测试的模型';return;}const p=structuredClone(hubDraft.providers.find(p=>p.id===hubProviderId));const model=selected[0].value;const button=$('#hubFirstToken');button.disabled=true;$('#hubLatencyNotice').textContent='正在测试 '+model+'…';try{const r=await window.cdrBridge.hubFirstToken({...p,model});$('#hubLatencyNotice').textContent=r.ok?model+' · 首 token '+r.firstTokenMs+' ms（简短文本测试）':r.error;}catch(e){$('#hubLatencyNotice').textContent=e.message;}finally{button.disabled=false;}};
 $('#hubAdd').onclick=()=>{storeHubProvider();const id=crypto.randomUUID();hubDraft.providers.push({id,name:'新接口',protocol:'openai',apiUrl:'',token:'',models:[]});hubProviderId=id;renderHubProvider();};
 $('#hubDelete').onclick=async()=>{
  storeHubProvider();const id=hubProviderId;if(['openai','gemini','paddle'].includes(id))return;
  hubDraft.providers=hubDraft.providers.filter(p=>p.id!==id);hubProviderId=hubDraft.providers[0]?.id||'';renderHubProvider();
  try{const r=await persistHubProviders();if(!r?.ok)throw Error(r?.error||'删除失败');$('#hubNotice').textContent='接口已删除，使用该接口的功能需要重新选择模型。';}catch(e){$('#hubNotice').textContent=e.message;}
 };
 const visibility=(hidden,all=false)=>{storeHubProvider();const p=hubDraft.providers.find(p=>p.id===hubProviderId);if(!p)return;const ids=all?(p.models||[]).map(m=>m.id):Array.from($('#hubModels').selectedOptions,o=>o.value),set=new Set(p.hiddenModels||[]);for(const id of ids)hidden?set.add(id):set.delete(id);p.hiddenModels=[...set];renderHubProvider();$('#hubNotice').textContent='显示范围已修改，请保存接口与模型。';};
 $('#hubHideModels').onclick=()=>visibility(true);$('#hubShowModels').onclick=()=>visibility(false);$('#hubShowAllModels').onclick=()=>visibility(false,true);
 $('#hubProtocol').onchange=()=>{const protocol=$('#hubProtocol').value;if(protocol==='gemini')$('#hubUrl').value='https://generativelanguage.googleapis.com/v1beta';if(protocol==='paddle')$('#hubUrl').value='https://paddleocr.aistudio-app.com/api/v2/ocr/jobs';};
 $('#hubFetch').onclick=async()=>{
  const id=hubProviderId,btn=$('#hubFetch');btn.disabled=true;setButtonBusy(btn,'拉取中…');$('#hubNotice').textContent='正在拉取…';
  try{const result=await fetchHubProvider(id);const saved=await persistHubProviders();
   if(!saved?.ok)throw Error(saved?.error||'保存失败，模型列表保留在草稿中');
   renderHubProvider();$('#hubNotice').textContent=result.source+'，已保存。';flashButtonResult(btn,'已拉取 '+result.models.length+' 个');
  }catch(e){$('#hubNotice').textContent=e.message;flashButtonResult(btn,'失败');}finally{btn.disabled=false;}
 };
 $('#hubSave').onclick=async()=>{
  storeHubProvider();
  $('#hubSave').disabled=true;
  try{
   // 填好地址和密钥后直接保存也应得到可用的模型列表：列表为空时自动拉取一次。
   const current=hubDraft.providers.find(p=>p.id===hubProviderId);
   if(current&&current.protocol!=='paddle'&&!(current.models||[]).length){
    if(!current.token?.trim())throw new Error('请先填写 API Key');
    $('#hubNotice').textContent='模型列表为空，正在自动拉取…';
    const fetched=await fetchHubProvider(current.id);
    if(!fetched.ok)throw Error(fetched.error);
    
   }
   const result=await persistHubProviders();
   if(result?.ok)renderHubProvider();
   $('#hubNotice').textContent=result?.ok?'已保存，功能栏模型列表已更新。':(result?.error||'保存失败');
  }catch(e){$('#hubNotice').textContent=e.message;}
  finally{$('#hubSave').disabled=false;}
 };
 renderHubProvider();
}
function installHubFeaturePickers(){
 // 第五轮 U2：AI 校对原来只能用「图校」选的模型，而校对面板上没有任何模型入口——
 // 用户切到 AI 模式只会撞上"请先在此功能栏顶部选择模型"。给校对面板配它自己的下拉；
 // 没选过时后端会沿用图校的选择（见 ai-check.js resolveCheckModel）。
 // 第六轮 W2：校对的模型下拉从面板第一行搬到 设置 → 引擎 → 校对（#checkModelSlot）。
 // 留在面板上时它会被 syncCheckMode 在精确模式下隐藏，表现为"选完就消失"。
 const positions={ocr:$('.ocr-action-row'),proof:$('#captureProofBtn').parentElement,imagegen:$('[data-panel="imagegen"]'),check:$('#checkModelSlot')};
 for(const [feature,parent] of Object.entries(positions)){
  parent.insertAdjacentHTML('afterbegin',`<label class="feature-model-picker"><span>模型</span><select id="hub-model-${feature}" aria-label="${feature} 模型"></select></label>`);
  $('#hub-model-'+feature).onchange=async event=>{
   const value=event.target.value;
   if(!value)return;
   if(value==='__setup__'||value.startsWith('__setup__:')){
    const pid=value.split(':')[1]||'';
    activateTab('settings',false);activateSettingsPage('engineSettings');
    // Preselect the empty provider that triggered the jump so 拉取模型列表 is one click away.
    if(pid&&hubDraft.providers.some(p=>p.id===pid)){storeHubProvider();hubProviderId=pid;renderHubProvider();}
    event.target.value='';return;
   }
   const selection=JSON.parse(value);
   const r=await window.cdrBridge.settingsSave({modelHub:{selections:{[feature]:selection}}});
   if(r.ok){bridgeSettings=r.settings;pluginMessage('已选择 '+selection.model+'，用于'+({ocr:'OCR',proof:'图校',imagegen:'生图',check:'校对'})[feature]+'功能。',false);}else pluginMessage(r.error,true);
  };
 }
 $('#imageEngine').closest('label').hidden=true;
 $('#imageApiUrl').closest('fieldset').hidden=true;$('[data-settings-tab="imageSettings"]').textContent='矢量';
 refreshHubPickers();
}
function refreshHubPickers(){
 if(typeof refreshImageOptions==='function')refreshImageOptions();
 const hub=bridgeSettings.modelHub;if(!hub)return;
 const signature=JSON.stringify({providers:hub.providers.map(p=>({id:p.id,name:p.name,protocol:p.protocol,models:p.models,hiddenModels:p.hiddenModels})),selections:hub.selections});if(signature===hubPickerSignature)return;hubPickerSignature=signature;
 for(const feature of ['ocr','proof','imagegen','check']){
  const select=$('#hub-model-'+feature);if(!select)continue;
  const selected=hub.selections?.[feature];let found=false;let html='<option value="">请选择模型</option>';
  for(const provider of hub.providers){if(feature==='imagegen'&&provider.protocol==='paddle')continue;const models=[...(provider.models||[])].filter(m=>!provider.hiddenModels?.includes(m.id));if(selected?.providerId===provider.id&&selected.model&&!provider.hiddenModels?.includes(selected.model)&&!models.some(m=>m.id===selected.model))models.push({id:selected.model});
   // An empty group reads like an unselectable "directory"; offer a one-click jump
   // to that provider in the model center instead.
   if(!models.length){if(provider.models?.length)continue;html+=`<optgroup label="${escapeHtml(provider.name)}"><option value="__setup__:${escapeHtml(provider.id)}">（未拉取）去配置并拉取…</option></optgroup>`;continue;}
   html+=`<optgroup label="${escapeHtml(provider.name)}">`+models.map(m=>{const checked=selected?.providerId===provider.id&&selected.model===m.id,unsupported=feature==='imagegen'&&!supportsImageOutput(provider.protocol,m.id);if(checked)found=true;return `<option value="${escapeHtml(JSON.stringify({providerId:provider.id,model:m.id}))}" ${checked?'selected':''} ${unsupported?'disabled':''}>${escapeHtml(m.id)}${unsupported?'（不支持此生图接口）':''}</option>`;}).join('')+'</optgroup>';
  }
  if(!found&&selected?.model&&!hub.providers.find(p=>p.id===selected.providerId)?.hiddenModels?.includes(selected.model))html+=`<option value="${escapeHtml(JSON.stringify({providerId:selected.providerId,model:selected.model}))}" selected>${escapeHtml(selected.model)}（接口已移除）</option>`;
  select.innerHTML=html;
 }
}
