'use strict';
const {JOB_URL}=require('./vision-api');
const {proxyFetch}=require('./net-fetch');
const {supportsImageOutput}=require('./image-models');
const {requireToken}=require('./credential-store');
function known(value){return [...new Set(String(value||'').split(',').map(x=>x.trim()).filter(Boolean))].map(id=>({id,name:id}));}
function migrateHub(settings){
 if(settings.modelHub?.providers)return settings;
 const open=settings.ocr?.models?.OpenAI||{},image=settings.imagegen||{},gem=settings.gemini||{},vl=settings.ocr?.models?.['PaddleOCR-VL-1.6']||{},pp=settings.ocr?.models?.['PP-OCRv6']||{};
 const providers=[{id:'openai',name:'OpenAI 兼容',protocol:'openai',apiUrl:open.apiUrl||'',token:open.token||'',models:known(open.apiUrl?[open.models,open.model].filter(Boolean).join(','):'')},{id:'gemini',name:'Gemini',protocol:'gemini',apiUrl:gem.apiUrl||'https://generativelanguage.googleapis.com/v1beta',token:gem.token||'',models:known([gem.model,gem.imageModel].filter(Boolean).join(','))},{id:'paddle',name:'Paddle OCR',protocol:'paddle',apiUrl:vl.apiUrl||pp.apiUrl||JOB_URL,token:vl.token||pp.token||'',models:known('PaddleOCR-VL-1.6,PP-OCRv6')}];
 let imageId='openai';
 if(image.apiUrl&&(image.apiUrl!==open.apiUrl||image.token!==open.token)){imageId='image-api';providers.push({id:imageId,name:'原生图接口',protocol:'openai',apiUrl:image.apiUrl,token:image.token||'',models:known(image.model)});}
 else if(image.model&&!providers[0].models.some(m=>m.id===image.model))providers[0].models.push({id:image.model,name:image.model});
 let ppId='paddle';if(pp.token&&vl.token&&pp.token!==vl.token){ppId='paddle-pp';providers.push({id:ppId,name:'PP-OCR 接口',protocol:'paddle',apiUrl:pp.apiUrl||JOB_URL,token:pp.token,models:known('PP-OCRv6')});}
 const ocr=settings.ocr?.model||'PaddleOCR-VL-1.6',proof=settings.proof?.provider||'OpenAI';
 const selection=(engine,model)=>({providerId:engine==='Gemini'?'gemini':engine==='OpenAI'?'openai':engine==='PP-OCRv6'?ppId:'paddle',model});
 const imageProvider=image.provider==='Gemini'?providers.find(p=>p.id==='gemini'):providers.find(p=>p.id===imageId);
 const imageCandidates=imageProvider?.models||[];
 const requestedImage=image.provider==='Gemini'?gem.imageModel:image.model;
 const imageModel=(supportsImageOutput(imageProvider?.protocol,requestedImage)?requestedImage:'')||imageCandidates.find(m=>supportsImageOutput(imageProvider?.protocol,m.id))?.id||'';
 const selections={ocr:selection(ocr,ocr==='OpenAI'?(open.apiUrl?open.model:''):ocr==='Gemini'?gem.model:ocr),proof:selection(proof,proof==='OpenAI'?(open.apiUrl?open.model:''):proof==='Gemini'?gem.model:proof),imagegen:{providerId:image.provider==='Gemini'?'gemini':imageId,model:imageModel}};
 for(const [name,p] of Object.entries(settings.proof?.providers||{})){
  if(!p.apiUrl||!p.token||name==='OpenAI')continue;
  const id='legacy-'+providers.length;providers.push({id,name,protocol:name.includes('Gemini')?'gemini':'openai',apiUrl:p.apiUrl,token:p.token,models:known([p.models,p.model,p.reviewModel].filter(Boolean).join(','))});
  if(proof===name)selections.proof={providerId:id,model:p.model||p.reviewModel||''};
 }
 settings.modelHub={providers,selections};return settings;
}
function resolveModel(settings,feature){
 const hub=migrateHub(settings).modelHub,selected=hub.selections?.[feature];const provider=hub.providers.find(p=>p.id===selected?.providerId);
 if(!provider||!selected.model)throw new Error('请先在此功能栏顶部选择模型；接口在 设置 → 模型中心 统一配置（填写地址和密钥后拉取模型列表）');
 if(provider.hiddenModels?.includes(selected.model))throw new Error('此模型已隐藏，请在功能栏重新选择模型');
 if(feature==='imagegen'&&provider.protocol==='paddle')throw new Error('Paddle OCR 不支持生图');
 if(feature==='imagegen'&&!supportsImageOutput(provider.protocol,selected.model))throw new Error('当前模型 '+selected.model+' 不能用于此生图接口，请选择图片模型（如 gpt-image 或 Gemini image 系列）');
 return {...provider,token:requireToken(provider.token),model:selected.model};
}
function apiUrl(value){const url=new URL(String(value||''));if(url.protocol!=='https:'&&!(url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))throw new Error('接口地址需要 HTTPS');if(url.username||url.password||url.search||url.hash)throw new Error('接口地址不能含账户、查询参数或片段');return url;}
async function listModels(config,{fetchImpl=proxyFetch,signal=AbortSignal.timeout(20000)}={}){
 if(config.protocol==='paddle')return {models:known('PaddleOCR-VL-1.6,PP-OCRv6'),source:'Paddle 官方调用示例中的固定模型列表'};
 if(!config.token?.trim())throw new Error('请先填写 API Key');config={...config,token:requireToken(config.token)};const url=apiUrl(config.apiUrl);let base=url.pathname.replace(/\/+$/,'');
 if(config.protocol==='gemini')url.pathname=base.replace(/\/models(?:\/[^/]+:generateContent)?$/,'')+'/models';
 else {base=base.replace(/\/(responses|models|images\/edits|chat\/completions)$/,'');url.pathname=(base||'/v1')+'/models';}
 const models=[],seenPages=new Set();let page='';
 for(let i=0;i<30;i++){
  if(config.protocol==='gemini'){url.searchParams.set('pageSize','1000');if(page)url.searchParams.set('pageToken',page);}
  const response=await fetchImpl(url,{headers:config.protocol==='gemini'?{'x-goog-api-key':config.token}:{Authorization:'Bearer '+config.token},signal,redirect:'error'});
  if(!response.ok)throw new Error('拉取模型失败（HTTP '+response.status+'），请检查接口地址和密钥');
  let bytes=0,parts=[];for await(const chunk of response.body){bytes+=chunk.length;if(bytes>4*1024*1024)throw new Error('模型列表过大');parts.push(Buffer.from(chunk));}
  const data=JSON.parse(Buffer.concat(parts).toString('utf8'));
  for(const item of config.protocol==='gemini'?(data.models||[]):(data.data||[])){
   if(config.protocol==='gemini'&&!item.supportedGenerationMethods?.includes('generateContent'))continue;
   const id=String(item.id||item.name||'').replace(/^models\//,'');if(id&&id.length<250)models.push({id,name:item.displayName||id});
  }
  page=config.protocol==='gemini'?data.nextPageToken:'';if(!page)break;if(seenPages.has(page))throw new Error('模型接口返回重复分页');if(i===29)throw new Error('模型分页超过上限，请缩小服务商列表');seenPages.add(page);
 }
 const unique=[...new Map(models.map(m=>[m.id,m])).values()].sort((a,b)=>a.id.localeCompare(b.id));
 if(!unique.length)throw new Error('接口未返回可用模型，请确认该地址支持模型列表接口');
 return {models:unique,source:'从接口获取 '+unique.length+' 个模型'};
}
module.exports={migrateHub,resolveModel,listModels};
