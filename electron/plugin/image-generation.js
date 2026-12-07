'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const {gemini}=require('./vision-api');
const {resolveModel}=require('./model-hub');
const {proxyFetch}=require('./net-fetch');
const MAX=32*1024*1024;
function normalizedBase(config){
 if(!config?.apiUrl?.trim()||!config?.token?.trim()||!config?.model?.trim())throw new Error('请先在 设置 → 生图 API 填写接口地址、API Key 和图片模型');
 const url=new URL(config.apiUrl.trim());
 if(url.protocol!=='https:'&&!(url.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)))throw new Error('生图接口必须使用 HTTPS（本机测试除外）');
 if(url.username||url.password||url.hash||url.search)throw new Error('接口地址不能包含账户、查询参数或片段');
 const base=url.pathname.replace(/\/+$/,'').replace(/\/(?:responses|chat\/completions|models|images\/(?:generations|edits))$/,'');
 return {url,base};
}
function endpoint(config){
 const {url,base}=normalizedBase(config);
 url.pathname=base.endsWith('/images/edits')?base:(base||'/v1')+'/images/edits';
 return url;
}
// B2 兜底路径：中转站常见只实现 chat/completions，不实现 images/edits——同一段 base
// 归一化逻辑复用自 normalizedBase，避免两条路径的校验各写一遍、将来漂移。
function chatCompletionsUrl(config){
 const {url,base}=normalizedBase(config);
 url.pathname=base.endsWith('/chat/completions')?base:(base||'/v1')+'/chat/completions';
 return url;
}
async function boundedBody(response,limit=MAX){
 if(Number(response.headers.get('content-length'))>limit)throw new Error('接口返回图片过大');
 const chunks=[];let count=0;
 for await(const chunk of response.body){count+=chunk.length;if(count>limit)throw new Error('接口返回数据过大');chunks.push(Buffer.from(chunk));}
 return Buffer.concat(chunks);
}
async function downloadHttpsImage(rawUrl,fetchImpl,signal){
 const imageUrl=new URL(rawUrl);
 if(imageUrl.protocol!=='https:'||imageUrl.username||imageUrl.password)throw new Error('生成图片下载地址必须为 HTTPS');
 const result=await fetchImpl(imageUrl,{signal,redirect:'error'});if(!result.ok)throw new Error('生成图片下载失败');return boundedBody(result);
}
function decodeBase64Image(b64){
 if(typeof b64!=='string'||b64.length>Math.ceil(MAX*4/3)||!/^[A-Za-z0-9+/\r\n]*={0,2}$/.test(b64))throw new Error('返回图片编码无效或过大');
 return Buffer.from(b64,'base64');
}
async function parseImagesEditsResponse(response,fetchImpl,signal){
 let data;try{data=JSON.parse((await boundedBody(response,48*1024*1024)).toString('utf8'));}catch(e){throw new Error('生图接口返回格式不正确或数据过大');}
 const first=data?.data?.[0];
 if(first?.b64_json)return decodeBase64Image(first.b64_json);
 if(first?.url)return downloadHttpsImage(first.url,fetchImpl,signal);
 throw new Error('接口未返回 data[0].b64_json 或图片 URL；请使用兼容 /images/edits 的服务');
}
// OpenRouter / new-api 风格用 message.images[0].image_url.url（data URL 或 https URL）；
// 部分实现把图片直接塞进 message.content 的文本里（data URL 或裸 https 链接）。
async function parseChatCompletionsResponse(response,fetchImpl,signal){
 let data;try{data=JSON.parse((await boundedBody(response,48*1024*1024)).toString('utf8'));}catch(e){throw new Error('接口返回格式不正确或数据过大');}
 const message=data?.choices?.[0]?.message;
 const imageUrlField=message?.images?.[0]?.image_url?.url;
 if(typeof imageUrlField==='string'){
  const dataMatch=/^data:image\/[a-zA-Z0-9.+-]+;base64,([A-Za-z0-9+/\r\n]+={0,2})$/.exec(imageUrlField);
  return dataMatch?decodeBase64Image(dataMatch[1]):downloadHttpsImage(imageUrlField,fetchImpl,signal);
 }
 const content=message?.content;
 const text=typeof content==='string'?content:Array.isArray(content)?content.map(c=>typeof c==='string'?c:c?.text||'').join('\n'):'';
 const dataMatch=/data:image\/[a-zA-Z0-9.+-]+;base64,([A-Za-z0-9+/\r\n]+={0,2})/.exec(text);
 if(dataMatch)return decodeBase64Image(dataMatch[1]);
 const httpsMatch=/https:\/\/[^\s"'<>]+/.exec(text);
 if(httpsMatch)return downloadHttpsImage(httpsMatch[0],fetchImpl,signal);
 throw new Error('chat/completions 未返回可识别的图片；请确认该模型支持图片输出');
}
async function editImage(config,prompt,png,{fetchImpl=proxyFetch,signal}={}){
 const url=endpoint(config);prompt=String(prompt||'').trim();
 if(!prompt||prompt.length>16000)throw new Error('请填写 1–16000 字的提示词');
 if(!Buffer.isBuffer(png)||png.length>20*1024*1024)throw new Error('源图片超过 20 MB');
 const token=config.token.trim().replace(/^Bearer\s+/i,'');
 const body=new FormData();body.append('model',config.model.trim());body.append('prompt',prompt);body.append('n','1');body.append('size','auto');body.append('image[]',new Blob([png],{type:'image/png'}),'source.png');
 const response=await fetchImpl(url,{method:'POST',headers:{Authorization:'Bearer '+token},body,signal,redirect:'error'});
 if(response.ok)return parseImagesEditsResponse(response,fetchImpl,signal);
 // 404/405 = 这条路径服务端根本没处理，不会计费——才允许换 chat/completions 多模态出图再试一次。
 // 其它状态码（401/402/429/5xx…）一律直接抛错、不重试，避免重复扣费。
 if(response.status!==404&&response.status!==405)throw new Error('生图接口请求失败（HTTP '+response.status+'）：'+url.pathname+'；请确认该接口是否支持这条路径，以及模型权限和余额；不会自动重试扣费');
 const chatUrl=chatCompletionsUrl(config);
 const chatResponse=await fetchImpl(chatUrl,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({model:config.model.trim(),modalities:['image','text'],messages:[{role:'user',content:[{type:'text',text:prompt},{type:'image_url',image_url:{url:'data:image/png;base64,'+png.toString('base64')}}]}]}),signal,redirect:'error'});
 if(!chatResponse.ok)throw new Error('生图接口请求失败（HTTP '+response.status+' / '+chatResponse.status+'）：'+url.pathname+' 与 '+chatUrl.pathname+' 均不可用；请确认模型权限和余额；不会自动重试扣费。若该接口不支持 images/edits，请在 设置 → 模型中心 新建一个"Gemini 原生"接口（地址 https://generativelanguage.googleapis.com/v1beta）再选这个图片模型，或改用中转站支持的 gpt-image 系列');
 return parseChatCompletionsResponse(chatResponse,fetchImpl,signal);
}
function attachImageGeneration({ipcMain,host,settings,root,nativeImage,dialog,getWindow,nativeOf=w=>w}){
 fs.mkdirSync(root,{recursive:true});let job=null,busy=false,abort=null,clearPending=false;
 function discard(){if(!job)return;const dir=job.dir;job=null;for(const name of ['source.png','generated.png']){const file=path.join(dir,name);try{fs.unlinkSync(file);}catch{}}try{fs.rmdirSync(dir);}catch{}}
 // Recover only our exact UUID job directories/files left by a crash, bounded to 20 minutes.
 function prune(){for(const entry of fs.readdirSync(root,{withFileTypes:true})){if(!entry.isDirectory()||!/^job-[a-f0-9-]{36}$/.test(entry.name))continue;const dir=path.join(root,entry.name);if(fs.lstatSync(dir).isSymbolicLink()||Date.now()-fs.statSync(dir).mtimeMs<1200000||job?.dir===dir)continue;for(const name of ['source.png','generated.png'])try{fs.unlinkSync(path.join(dir,name));}catch{}try{fs.rmdirSync(dir);}catch{}}}
 prune();const timer=setInterval(()=>{if(job&&!busy&&Date.now()-job.created>1200000)discard();prune();},60000);timer.unref();
 function handle(name,fn){ipcMain.handle(name,async(_e,...args)=>{try{return await fn(...args);}catch(e){return{ok:false,error:e.name==='AbortError'?'已取消；服务商已处理的请求仍可能计费':e.message,hasResult:!!job?.output};}});}
 handle('imagegen:capture',async()=>{
  if(busy||job?.importing)throw new Error('生图或导入进行中，请等待或取消');discard();
  busy=true;
  getWindow()?.webContents.send('imagegen:progress',{stage:'reading'});
  const jobDir=path.join(root,'job-'+crypto.randomUUID());fs.mkdirSync(jobDir);job={dir:jobDir,created:Date.now()};
  try{const info=await host.request({command:'imageCapture',path:path.join(jobDir,'source.png')});job.info=info;
   return{...info,preview:'data:image/png;base64,'+fs.readFileSync(path.join(jobDir,'source.png')).toString('base64')};
  }catch(e){discard();throw e;}finally{busy=false;if(clearPending){clearPending=false;discard();}}
 });
 handle('imagegen:run',async payload=>{
  const prompt=typeof payload==='string'?payload:payload?.prompt,preview=!!payload?.preview;
  // 用户反馈修复：导入进行中时点"生成"没有被这里挡住（只查了 busy，没查 job.importing，
  // 而 imagegen:import 本身不置 busy）——不会真的卡死，但会撞上一句和真实原因（导入还
  // 没完）对不上的错误提示，看起来像"卡住了"。两个状态一起查，提示也说清楚原因。
  if(busy||job?.importing)throw new Error('正在生成或导入，请稍候');const all=settings(),cfg=resolveModel(all,'imagegen'),provider=cfg.protocol==='gemini'?'Gemini':'OpenAI';if(provider!=='Gemini')endpoint(cfg);
  if(!String(prompt||'').trim()||String(prompt).length>16000)throw new Error('请填写 1–16000 字的提示词');
  if(!job?.info||Date.now()-job.created>1200000)throw new Error('请重新读取 CDR 中的源图片');
  if(job.output)throw new Error('本次已有生成结果，请先保存；重新读取原图后才能发起新请求');
  busy=true;abort=new AbortController();const timeout=setTimeout(()=>abort.abort(),300000);
  // P2-7: 三段进度——reading（读取，见 imagegen:capture）→ uploading（一次性，服务端不
  // 反馈真实上传进度）→ generating（服务端处理期间没有真实进度可用，只能每秒上报一次
  // 已用时长，前端据此画不确定态条纹动画，不假装百分比）。
  const win=getWindow();
  win?.webContents.send('imagegen:progress',{stage:'uploading'});
  const startedAt=Date.now();
  const progressTimer=setInterval(()=>win?.webContents.send('imagegen:progress',{stage:'generating',elapsedMs:Date.now()-startedAt}),1000);
  try{const png=fs.readFileSync(path.join(job.dir,'source.png'));
   win?.webContents.send('imagegen:progress',{stage:'generating',elapsedMs:0});
   const bytes=provider==='Gemini'?await gemini(cfg,prompt,png,{image:true,imageSize:payload?.imageSize||'1K',signal:abort.signal}):await editImage(cfg,prompt,png,{signal:abort.signal});
   if(abort.signal.aborted)throw new Error('已取消，未导入画布');
   const decoded=nativeImage.createFromBuffer(bytes);if(decoded.isEmpty())throw new Error('接口返回的不是有效图片');const size=decoded.getSize();if(size.width*size.height>40000000)throw new Error('返回图片像素过大');
   const output=decoded.toPNG();if(output.length>MAX)throw new Error('生成图超过 32 MB');job.output=path.join(job.dir,'generated.png');fs.writeFileSync(job.output,output);
   const result=preview?{ok:true,message:'生成完成，请查看预览后导入，或发送到 Vector Magic。'}:await importOutput(false);
   return{...result,usage:bytes.usage||null,width:size.width,height:size.height,hasResult:true,preview:'data:image/png;base64,'+output.toString('base64')};
  }finally{clearInterval(progressTimer);clearTimeout(timeout);busy=false;abort=null;if(clearPending){clearPending=false;discard();}}
 });
 async function importOutput(vector){
  if(!job?.output)throw new Error('暂无生成结果');
  // 用户反馈修复：这条以前是 throw——已经导入成功后再点一次"导入"，用户看到的是一句
  // "请勿重复导入"的报错，而不是这个功能本身有问题；连点几次感觉就像卡住了。已经导入
  // 过的结果再点一次不需要再跑一遍原生导入（会在画布里插入第二份），直接把上一次的
  // 成功状态原样回给前端即可，不算错误。
  if(vector?job.vectorImported:job.imported)return{ok:true,message:'此结果已导入过，无需重复操作'};
  if(job.importing)throw new Error('正在导入，请勿重复点击');job.importing=true;
  try{const result=await host.request({command:'imageImport',token:job.info.token,path:vector?job.vector:job.output,vector});
  if(vector)job.vectorImported=true;else job.imported=true;return result;}finally{if(job)job.importing=false;}
 }
 handle('imagegen:import',()=>importOutput(false));
 // nativeOf: a dock-enabled getWindow() can return a facade (see main.js/dock.js) that
 // dialog.show*Dialog can't accept directly — it needs the real underlying BaseWindow.
 const pickFile=async options=>{const parent=nativeOf(getWindow());return parent?dialog.showOpenDialog(parent,options):dialog.showOpenDialog(options);};
 handle('imagegen:vectorExe',async()=>{const result=await pickFile({title:'选择 Vector Magic 程序',properties:['openFile'],filters:[{name:'Vector Magic',extensions:['exe']}]});return result.canceled?{ok:false,canceled:true}:{ok:true,path:result.filePaths[0]};});
 handle('imagegen:vectorSend',async()=>{
  if(!job?.output)throw new Error('请先生成图片');
  const executable=settings().vectorMagic?.executable;
  if(!executable||!path.isAbsolute(executable)||path.extname(executable).toLowerCase()!=='.exe'||!fs.existsSync(executable))throw new Error('请在设置中选择 Vector Magic 的 exe');
  const child=spawn(executable,[job.output],{shell:false,detached:true,stdio:'ignore',windowsHide:false});
  await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});child.unref();
  job.vector=path.join(job.dir,'traced.svg');job.watchVector=true;job.watchStart=Date.now();job.vectorImported=false;
  return {ok:true,path:job.dir,message:'已打开 Vector Magic。完成描摹后，把 SVG/EPS/PDF 保存到上面显示的目录（文件名不限），插件检测到新文件后会自动导回原图位置；也可点击“选择矢量图导回”手动指定。'};
 });
 handle('imagegen:vectorImport',async()=>{
  if(busy||!job?.output)throw new Error('请先完成生成');
  const result=await pickFile({title:'选择 Vector Magic 导出的矢量图',properties:['openFile'],filters:[{name:'矢量图',extensions:['svg','eps','pdf']}]});
  if(result.canceled)return {ok:false,canceled:true};
  const file=result.filePaths[0],ext=path.extname(file).toLowerCase();if(!['.svg','.eps','.pdf'].includes(ext)||fs.statSync(file).size>MAX)throw new Error('矢量文件格式无效或超过 32 MB');
  job.vector=path.join(job.dir,'traced'+ext);fs.copyFileSync(file,job.vector);job.watchVector=false;
  busy=true;try{return await importOutput(true);}finally{busy=false;}
 });
 // Vector Magic 的保存对话框默认用原文件名（如 generated.svg），不一定是 traced.svg：
 // 监听整个任务目录，任何在发送之后新写入的 SVG/EPS/PDF 都视为描摹结果自动导回。
 const vectorTimer=setInterval(async()=>{
  if(busy||!job?.watchVector||job.vectorImported)return;
  try{
   if(!fs.existsSync(job.dir))return;
   let candidate=null,candidateTime=0;
   for(const name of fs.readdirSync(job.dir)){
    const ext=path.extname(name).toLowerCase();
    if(!['.svg','.eps','.pdf'].includes(ext))continue;
    const file=path.join(job.dir,name);
    let stat;try{stat=fs.statSync(file);}catch{continue;}
    if(!stat.isFile()||stat.size===0||stat.mtimeMs<job.watchStart||Date.now()-stat.mtimeMs<1500)continue;
    if(stat.mtimeMs>=candidateTime){candidateTime=stat.mtimeMs;candidate=file;}
   }
   if(!candidate)return;
   job.vector=candidate;job.watchVector=false;busy=true;
   const result=await importOutput(true);getWindow()?.webContents.send('imagegen:vectorResult',result);
  }catch(e){getWindow()?.webContents.send('imagegen:vectorResult',{ok:false,error:e.message});}finally{busy=false;}
 },2000);vectorTimer.unref();
 handle('imagegen:cancel',()=>{abort?.abort();return{ok:true};});
 handle('imagegen:save',async()=>{if(!job?.output)throw new Error('暂无生成结果');const parent=nativeOf(getWindow());const result=parent?await dialog.showSaveDialog(parent,{defaultPath:'千-生成图.png',filters:[{name:'PNG',extensions:['png']}]}):await dialog.showSaveDialog({defaultPath:'千-生成图.png',filters:[{name:'PNG',extensions:['png']}]});if(result.canceled)return{ok:false,canceled:true};fs.copyFileSync(job.output,result.filePath);return{ok:true};});
 return{clear(){abort?.abort();if(busy)clearPending=true;else discard();},close(){clearInterval(vectorTimer);clearInterval(timer);abort?.abort();discard();}};
}
module.exports={endpoint,chatCompletionsUrl,editImage,attachImageGeneration,boundedBody};
