const {test}=require('node:test'),assert=require('node:assert/strict');
const {JOB_URL,paddleJob,gemini,migrateModels}=require('../electron/plugin/vision-api');
const {retryingFetch}=require('../electron/plugin/net-fetch');
const json=data=>new Response(JSON.stringify(data));
for(const model of ['PP-OCRv6','PaddleOCR-VL-1.6'])test(model+' submits multipart, polls and reads JSONL without leaking credentials',async()=>{
 let step=0;const result=await paddleJob({model,apiUrl:JOB_URL,token:'test-token'},Buffer.from('png'),{wait:async()=>{},fetchImpl:async(url,opts)=>{
  step++;if(step===1){assert.equal(String(url),JOB_URL);assert.equal(opts.headers.Authorization,'Bearer test-token');assert.equal(opts.body.get('model'),model);assert.equal(await opts.body.get('file').text(),'png');const payload=JSON.parse(opts.body.get('optionalPayload'));assert.equal(payload.useDocOrientationClassify,false);assert.equal(payload[model==='PP-OCRv6'?'useTextlineOrientation':'useChartRecognition'],false);return json({data:{jobId:'job/a'}});}
  if(step===2){assert.match(String(url),/job%2Fa$/);return json({data:{state:'running'}});}
  if(step===3)return json({data:{state:'done',resultUrl:{jsonUrl:'https://results.example/result.jsonl'}}});
  assert.equal(opts.headers,undefined);return new Response('{"result":{"page":1}}\n{"result":{"page":2}}\n');
 }});assert.deepEqual(result,[{page:1},{page:2}]);assert.equal(step,4);
});
test('Paddle failures and unknown states terminate without resubmission',async()=>{
 for(const state of ['failed','unexpected']){let count=0;await assert.rejects(paddleJob({model:'PP-OCRv6',token:'key'},Buffer.alloc(1),{wait:async()=>{},fetchImpl:async()=>++count===1?json({data:{jobId:'1'}}):json({data:{state,errorMsg:'test failed'}})}),/失败|未知/);assert.equal(count,2);}
});
test('Gemini text and image requests use native protocol and configured models',async()=>{
 for(const image of [false,true]){const r=await gemini({apiUrl:'https://example.test/v1beta',token:'key',model:image?'image-model':'vision-model'},'prompt',Buffer.from('png'),{image,fetchImpl:async(url,opts)=>{assert.match(url.pathname,/\/models\/(vision|image)-model:generateContent$/);assert.equal(opts.headers['x-goog-api-key'],'key');assert.equal(url.search,'');const sent=JSON.parse(opts.body);assert.equal(sent.contents[0].parts[1].inlineData.data,Buffer.from('png').toString('base64'));assert.deepEqual(sent.generationConfig,image?{responseModalities:['TEXT','IMAGE']}:{responseMimeType:'application/json'});return json({candidates:[{content:{parts:image?[{inlineData:{mimeType:'image/png',data:Buffer.from('result').toString('base64')}}]:[{text:'private thought',thought:true},{text:'{"blocks":[]}'}]}}]});}});assert.equal(image?r.toString():r,image?'result':'{"blocks":[]}');}
});
test('legacy Paddle settings migrate without losing tokens or custom providers',()=>{
 const cfg=migrateModels({ocr:{model:'PP-OCRv5',models:{'PP-OCRv5':{apiUrl:'old',token:'secret'},'PP-OCRv6':{apiUrl:JOB_URL,token:''},OpenAI:{token:'other'}}}});
 assert.equal(cfg.ocr.model,'PP-OCRv6');assert.equal(cfg.ocr.models['PP-OCRv6'].token,'secret');assert.equal(cfg.ocr.models['PP-OCRv6'].apiUrl,JOB_URL);assert.equal(cfg.ocr.models.OpenAI.token,'other');assert.equal(cfg.ocr.models['PP-OCRv5'],undefined);
});

// 第七轮 B2（用户反馈"失败率有点高，查一下是代码的原因还是 API 的原因"）：瞬时失败重试。
test('transient failures are retried and configuration errors are not',async()=>{
 const wait=async()=>{};
 // 429 之后成功：重发一次就拿到结果。
 let calls=0;
 let r=await retryingFetch('https://x.test',{},{wait,fetchImpl:async()=>++calls===1?new Response('',{status:429}):new Response('ok')});
 assert.equal(await r.text(),'ok');assert.equal(calls,2);
 // 5xx 连续失败：尝试 3 次（1 次 + 2 次重试）后把最后一份响应交回调用方。
 calls=0;
 r=await retryingFetch('https://x.test',{},{wait,fetchImpl:async()=>{calls++;return new Response('',{status:503});}});
 assert.equal(r.status,503);assert.equal(calls,3);
 // 401/400 是配置问题，重试只会浪费额度：一次就返回。
 for(const status of [400,401,403]){calls=0;
  r=await retryingFetch('https://x.test',{},{wait,fetchImpl:async()=>{calls++;return new Response('',{status});}});
  assert.equal(r.status,status);assert.equal(calls,1,'HTTP '+status+' 不该重试');
 }
 // 网络层抛错：默认重发，retryOnNetworkError:false（计费的提交类请求）不重发。
 calls=0;
 await assert.rejects(retryingFetch('https://x.test',{},{wait,fetchImpl:async()=>{calls++;throw new Error('ECONNRESET');}}));
 assert.equal(calls,3);
 calls=0;
 await assert.rejects(retryingFetch('https://x.test',{},{wait,retryOnNetworkError:false,fetchImpl:async()=>{calls++;throw new Error('ECONNRESET');}}));
 assert.equal(calls,1,'非幂等的提交不能因为网络错误重发，否则可能变成两份计费');
 // 调用方已经取消（超时）就立刻停手：不再重发，把这份还没被消费的响应交回去，
 // 调用方仍然读得到真实的限流文案。
 const controller=new AbortController();calls=0;
 r=await retryingFetch('https://x.test',{signal:controller.signal},{wait,fetchImpl:async()=>{calls++;controller.abort();return new Response('rate limited',{status:429});}});
 assert.equal(calls,1);assert.equal(r.status,429);assert.equal(await r.text(),'rate limited','取消时交回的响应必须还能读');
});
test('Paddle retries a rate-limited submit but never resubmits a billed job on a network error',async()=>{
 // 建任务是计费动作：429（服务端明确拒绝，没建成任务）重发；连接被重置不重发。
 let calls=0;
 const result=await paddleJob({model:'PP-OCRv6',token:'k'},Buffer.from('png'),{wait:async()=>{},fetchImpl:async(url,opts)=>{
  calls++;
  if(calls===1){assert.equal(opts.method,'POST');return new Response('',{status:429});}
  if(calls===2){assert.equal(await opts.body.get('file').text(),'png','重发时 FormData 必须是新造的，否则 body 已被消费');return json({data:{jobId:'j'}});}
  if(calls===3)return json({data:{state:'done',resultUrl:{jsonUrl:'https://r.example/r.jsonl'}}});
  return new Response('{"result":{"page":1}}');
 }});
 assert.deepEqual(result,[{page:1}]);assert.equal(calls,4);
 let netCalls=0;
 await assert.rejects(paddleJob({model:'PP-OCRv6',token:'k'},Buffer.from('png'),{wait:async()=>{},fetchImpl:async()=>{netCalls++;throw new Error('ECONNRESET');}}),/ECONNRESET/);
 assert.equal(netCalls,1);
});
