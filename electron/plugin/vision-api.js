'use strict';
// Paddle Jobs v2 follows the two supplied integration examples.
const {proxyFetch,retryingFetch}=require('./net-fetch');
const {imageMime}=require('./image-input');
const {imageOptions}=require('./image-options');
const JOB_URL='https://paddleocr.aistudio-app.com/api/v2/ocr/jobs';
function secureUrl(value){const url=new URL(value);if(url.protocol!=='https:'&&!(url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))throw new Error('API 地址需要 HTTPS');if(url.username||url.password)throw new Error('API 地址不能包含密码');return url;}
function ocrTimeoutMs(settings,protocol){
 const configured=Number(protocol==='paddle'?settings?.paddleTimeoutSeconds:settings?.timeoutSeconds);
 // P2-5a: 非 Paddle 路径默认 120s 常常不够——提示词要求带逐块坐标的 JSON，输出量大。
 const fallback=protocol==='paddle'?300:180,minimum=protocol==='paddle'?120:10;
 return Math.min(600,Math.max(minimum,Number.isFinite(configured)&&configured>0?configured:fallback))*1000;
}
async function body(response,limit=48*1024*1024){if(!response.ok)throw new Error(`API 请求失败（HTTP ${response.status}）`+(response.status===429?'：服务商限流或配额不足，请检查该模型的额度和计费状态；未自动重试':response.status===401?'：鉴权失败，请检查此接口的 API Key':response.status===400?'：请求参数或模型能力不兼容，请选择支持当前功能的模型':''));const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;if(size>limit)throw new Error('API 返回数据过大');chunks.push(Buffer.from(chunk));}return Buffer.concat(chunks).toString('utf8');}
async function paddleJob(config,png,{fetchImpl=proxyFetch,wait=ms=>new Promise(r=>setTimeout(r,ms)),signal=AbortSignal.timeout(Math.max(1000,config.timeoutMs||ocrTimeoutMs(null,'paddle'))),onState=null}={}){
 const url=secureUrl(config.apiUrl||JOB_URL).toString().replace(/\/$/,'');
 const headers={Authorization:'Bearer '+config.token},form=new FormData();
 const mime=imageMime(png);
 form.append('model',config.model);form.append('optionalPayload',JSON.stringify({useDocOrientationClassify:false,useDocUnwarping:false,...(config.model==='PaddleOCR-VL-1.6'?{useChartRecognition:false}:{useTextlineOrientation:false})}));form.append('file',new Blob([png],{type:mime}),mime==='image/jpeg'?'capture.jpg':'capture.png');
 const submittedAt=Date.now();if(onState)onState('uploading',0);
 // 第七轮 B2：上传这一次原来一失败就整张作废。建任务是计费动作，所以只在服务端明确
 // 拒绝（429/5xx）时重发；网络层抛错不重发，免得"任务其实建好了、只是回程丢了"变成
 // 两份计费。FormData 的 body 只能消费一次，每次尝试重建一份。
 const buildForm=()=>{const f=new FormData();for(const [k,v] of form)f.append(k,v);return {method:'POST',headers,body:f,signal,redirect:'error'};};
 const submitted=JSON.parse(await body(await retryingFetch(url,buildForm,{fetchImpl,wait,retryOnNetworkError:false})));
 const id=submitted.data?.jobId;if(!id)throw new Error('Paddle 未返回任务编号');
 const started=Date.now();const timings={uploadMs:started-submittedAt,serverMs:0,downloadMs:0};
 for(let attempt=0;attempt<240;attempt++){
  let result;
  for(let retry=0;retry<3;retry++){
   try{result=JSON.parse(await body(await fetchImpl(url+'/'+encodeURIComponent(id),{headers,signal,redirect:'error'}))).data;break;}
   catch(e){if(retry>=2||signal.aborted)throw e;await wait(500);}
  }
  if(onState){try{onState(result?.state||'unknown',Date.now()-started);}catch{}}
  if(result?.state==='failed')throw new Error('Paddle 任务失败：'+String(result.errorMsg||'未知错误').slice(0,500));
  if(result?.state==='done'){
   if(!result.resultUrl?.jsonUrl)throw new Error('Paddle 未返回结果地址');
   timings.serverMs=Date.now()-started;const downloadStart=Date.now();if(onState)onState('downloading',Date.now()-submittedAt);
   // 第七轮 B2：结果下载是幂等 GET，429/5xx 和网络错误都可以重发；原来这里一次失败
   // 就丢掉一张已经识别完（已经计过费）的结果。
   const raw=await body(await retryingFetch(secureUrl(result.resultUrl.jsonUrl),{signal,redirect:'error'},{fetchImpl,wait}));
   const pages=raw.replace(/^\uFEFF/,'').split(/\r?\n/).filter(x=>x.trim()).map(line=>{
    const record=JSON.parse(line);
    if(record.errorCode && record.errorCode!==0)throw new Error('Paddle 页面识别失败：'+String(record.errorMsg||record.errorCode).slice(0,300));
    if(!record.result||typeof record.result!=='object')throw new Error('Paddle 返回的页面缺少识别结果');
    return record.result;
   });
   if(!pages.length)throw new Error('Paddle 返回空结果文件');
   timings.downloadMs=Date.now()-downloadStart;Object.defineProperty(pages,'timings',{value:timings});return pages;
  }
  if(!['pending','running'].includes(result?.state))throw new Error('Paddle 返回未知任务状态');
  await wait(attempt<10?1000:attempt<30?2000:5000);signal.throwIfAborted();
 }
 throw new Error('Paddle 任务等待超时');
}
async function gemini(config,prompt,png,{image=false,imageSize='1K',fetchImpl=proxyFetch,signal=AbortSignal.timeout(180000)}={}){
 if(!config.token||!config.model)throw new Error('请填写 Gemini API Key 和模型');
 const url=secureUrl(config.apiUrl||'https://generativelanguage.googleapis.com/v1beta');
 url.pathname=url.pathname.replace(/\/+$/,'').replace(/\/models(?:\/[^/]+:generateContent)?$/,'')+'/models/'+encodeURIComponent(config.model.replace(/^models\//,''))+':generateContent';
 const parts=[{text:prompt}];if(png)parts.push({inlineData:{mimeType:imageMime(png),data:png.toString('base64')}});
 // 第七轮 B2：429/5xx 重发（推理是计费动作，网络层抛错不重发）。
 const init={method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':config.token.trim()},body:JSON.stringify({contents:[{role:'user',parts}],generationConfig:image?{responseModalities:['TEXT','IMAGE'],...imageOptions(config.model,imageSize).config}:{responseMimeType:'application/json'}}),signal,redirect:'error'};
 const data=JSON.parse(await body(await retryingFetch(url,init,{fetchImpl,retryOnNetworkError:false})));
 const result=data.candidates?.[0]?.content?.parts||[];
 if(image){const found=result.find(p=>p.inlineData?.mimeType?.startsWith('image/'));if(!found)throw new Error('Gemini 未返回图片，请检查所选模型是否支持生图');const bytes=Buffer.from(found.inlineData.data,'base64');bytes.usage={inputTokens:data.usageMetadata?.promptTokenCount||0,outputTokens:data.usageMetadata?.candidatesTokenCount||0,totalTokens:data.usageMetadata?.totalTokenCount||0};return bytes;}
 const text=result.filter(p=>p.text&&!p.thought).map(p=>p.text).join('\n');if(!text)throw new Error('Gemini 未返回可用文字');return text;
}
function migrateModels(settings){
 if(settings.proof?.provider==='Gemini API')settings.proof.provider='Gemini';
 const oldGemini=settings.proof?.providers?.['Gemini API'];
 if(oldGemini?.token&&!settings.gemini?.token)settings.gemini={...oldGemini,...settings.gemini,apiUrl:oldGemini.apiUrl,token:oldGemini.token,model:oldGemini.model};
 for(const [oldKey,newKey] of [['PaddleOCR-VL-1.5','PaddleOCR-VL-1.6'],['PP-OCRv5','PP-OCRv6']]){
  const old=settings.ocr?.models?.[oldKey];if(old){settings.ocr.models[newKey]={...old,...settings.ocr.models[newKey],apiUrl:JOB_URL,token:settings.ocr.models[newKey]?.token||old.token||''};delete settings.ocr.models[oldKey];}
  if(settings.ocr?.model===oldKey)settings.ocr.model=newKey;
 }
 return settings;
}
module.exports={JOB_URL,paddleJob,gemini,migrateModels,ocrTimeoutMs};
