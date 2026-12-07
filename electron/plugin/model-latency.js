'use strict';
const {proxyFetch}=require('./net-fetch');
const {responsesUrl}=require('./api-endpoints');
const {requireToken}=require('./credential-store');
async function firstTokenLatency(config,{fetchImpl=proxyFetch,clock=()=>performance.now(),timeoutMs=45000}={}){
 if(!['openai','gemini'].includes(config.protocol)||/image|banana|embedding|tts|audio/i.test(config.model||''))throw Error('此型号不适用文本首 token 测试；Paddle 为异步任务，图片/音频模型请使用对应功能');
 if(!config.model||String(config.model).length>250)throw Error('请选择一个模型');
 let url=new URL(config.apiUrl);if(url.username||url.password||url.search||url.hash||!(url.protocol==='https:'||url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))throw Error('接口地址需要 HTTPS');
 const token=requireToken(config.token),headers={'Content-Type':'application/json'};let payload;
 if(config.protocol==='gemini'){
  url.pathname=url.pathname.replace(/\/+$/,'').replace(/\/models(?:\/[^/]+:(?:generateContent|streamGenerateContent))?$/,'')+'/models/'+encodeURIComponent(config.model.replace(/^models\//,''))+':streamGenerateContent';url.searchParams.set('alt','sse');headers['x-goog-api-key']=token;
  payload={contents:[{role:'user',parts:[{text:'Reply only OK.'}]}],generationConfig:{maxOutputTokens:64}};
 }else{url=new URL(responsesUrl(config.apiUrl));headers.Authorization='Bearer '+token;payload={model:config.model,input:'Reply only OK.',stream:true,store:false,max_output_tokens:64};if(/^(gpt-[56]|o[134])/.test(config.model))payload.reasoning={effort:'low'};}
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs),started=clock();let reader;
 try{
  const response=await fetchImpl(url,{method:'POST',headers,body:JSON.stringify(payload),signal:controller.signal,redirect:'error'});
  const headersMs=Math.round(clock()-started);
  if(!response.ok)throw Error('首 token 测试失败（HTTP '+response.status+'），请检查模型、余额及流式接口支持；未自动重试');
  if(!response.headers.get('content-type')?.includes('text/event-stream'))throw Error('接口未返回 SSE 流，无法测量真实首 token 延迟');
  reader=response.body.getReader();let buffer='',bytes=0;const decoder=new TextDecoder();
  while(true){const {value,done}=await reader.read();if(done)break;bytes+=value.length;if(bytes>256*1024)throw Error('测试流超出限制');buffer+=decoder.decode(value,{stream:true});
   let match;while((match=/\r?\n\r?\n/.exec(buffer))){const event=buffer.slice(0,match.index);buffer=buffer.slice(match.index+match[0].length);const raw=event.split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart()).join('\n');if(!raw||raw==='[DONE]')continue;
    const data=JSON.parse(raw);if(data.error||data.type==='error'||data.type==='response.failed')throw Error('模型流返回错误；未自动重试');
    const text=config.protocol==='gemini'?data.candidates?.flatMap(c=>c.content?.parts||[]).filter(p=>!p.thought).map(p=>p.text||'').join(''):data.type==='response.output_text.delta'?data.delta:'';
    if(typeof text==='string'&&text.length)return {firstTokenMs:Math.round(clock()-started),headersMs,model:config.model};
   }
  }throw Error('流已结束但没有实际文本 token；可能是不兼容模型或输出预算不足');
 }catch(e){if(controller.signal.aborted)throw Error('首 token 测试超时（45 秒），未自动重试');throw e;}
 finally{clearTimeout(timer);controller.abort();try{await reader?.cancel();}catch{}}
}
module.exports={firstTokenLatency};
