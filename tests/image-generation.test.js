const {test}=require('node:test'),assert=require('node:assert/strict');
const {endpoint,editImage,boundedBody}=require('../electron/plugin/image-generation');
const cfg={apiUrl:'https://example.test/v1',token:'test-key',model:'image-edit-test'};
test('image API requires separate settings and builds edits endpoint',()=>{
 assert.throws(()=>endpoint({}),/设置/);assert.equal(endpoint(cfg).href,'https://example.test/v1/images/edits');
 assert.equal(endpoint({...cfg,apiUrl:'https://example.test'}).pathname,'/v1/images/edits');
 assert.equal(endpoint({...cfg,apiUrl:'https://example.test/v1/images/edits'}).pathname,'/v1/images/edits');
 assert.throws(()=>endpoint({...cfg,apiUrl:'http://example.test'}),/HTTPS/);
 assert.throws(()=>endpoint({...cfg,apiUrl:'https://example.test/?key=secret'}),/查询/);
});
test('image edit sends source image and prompt once, decodes base64',async()=>{
 let count=0;const result=await editImage(cfg,'replace background',Buffer.from('source'),{fetchImpl:async(url,options)=>{
  count++;assert.equal(url.href,'https://example.test/v1/images/edits');assert.equal(options.headers.Authorization,'Bearer test-key');assert.equal(options.redirect,'error');
  assert.equal(options.body.get('prompt'),'replace background');assert.equal(options.body.get('model'),cfg.model);assert.equal(options.body.get('n'),'1');
  assert.equal(await options.body.get('image[]').text(),'source');return new Response(JSON.stringify({data:[{b64_json:Buffer.from('result').toString('base64')}]}));
 }});assert.equal(result.toString(),'result');assert.equal(count,1);
});
test('image gate and prompt validation make no paid request',async()=>{
 const fetchImpl=()=>{throw new Error('network should not run');};
 await assert.rejects(editImage({},'prompt',Buffer.alloc(1),{fetchImpl}),/设置/);
 await assert.rejects(editImage(cfg,'',Buffer.alloc(1),{fetchImpl}),/提示词/);
});
test('image failures never retry or expose provider body/token',async()=>{
 let n=0;await assert.rejects(editImage(cfg,'prompt',Buffer.alloc(1),{fetchImpl:async()=>{n++;return new Response('test-key',{status:401});}}),/HTTP 401/);assert.equal(n,1);
});
test('download URL never gets API key, unsafe URL rejected',async()=>{
 let n=0;const result=await editImage(cfg,'prompt',Buffer.alloc(1),{fetchImpl:async(url,opts)=>{if(n++===0)return new Response(JSON.stringify({data:[{url:'https://images.example.test/a.png'}]}));assert.equal(opts.headers,undefined);return new Response('bytes');}});assert.equal(result.toString(),'bytes');
 await assert.rejects(editImage(cfg,'prompt',Buffer.alloc(1),{fetchImpl:async()=>new Response(JSON.stringify({data:[{url:'file:///secret'}]}))}),/HTTPS/);
});
test('response limits and malformed image schema rejected',async()=>{
 await assert.rejects(boundedBody(new Response('123456'),4),/过大/);
 await assert.rejects(editImage(cfg,'prompt',Buffer.alloc(1),{fetchImpl:async()=>new Response('{}')}),/未返回/);
});
test('images/edits 404 falls back to chat/completions and decodes the returned image',async()=>{
 const calls=[];
 const result=await editImage(cfg,'prompt',Buffer.from('source'),{fetchImpl:async(url,options)=>{
  calls.push(url.pathname);
  if(url.pathname==='/v1/images/edits')return new Response('not found',{status:404});
  assert.equal(url.pathname,'/v1/chat/completions');
  assert.equal(options.headers.Authorization,'Bearer test-key');
  const payload=JSON.parse(options.body);
  assert.equal(payload.model,cfg.model);assert.equal(payload.messages[0].content[0].text,'prompt');
  return new Response(JSON.stringify({choices:[{message:{images:[{image_url:{url:'data:image/png;base64,'+Buffer.from('fallback').toString('base64')}}]}}]}));
 }});
 assert.equal(result.toString(),'fallback');assert.deepEqual(calls,['/v1/images/edits','/v1/chat/completions']);
});
test('401 on images/edits never falls back and error carries no response body',async()=>{
 let n=0;await assert.rejects(editImage(cfg,'prompt',Buffer.alloc(1),{fetchImpl:async()=>{n++;return new Response('test-key',{status:401});}}),e=>{assert.match(e.message,/HTTP 401/);assert.doesNotMatch(e.message,/test-key/);return true;});
 assert.equal(n,1);
});
test('429 on images/edits never falls back or retries',async()=>{
 let n=0;await assert.rejects(editImage(cfg,'prompt',Buffer.alloc(1),{fetchImpl:async()=>{n++;return new Response('rate limited',{status:429});}}),/HTTP 429/);
 assert.equal(n,1);
});
test('chat/completions also 404: error names both attempted paths',async()=>{
 await assert.rejects(editImage(cfg,'prompt',Buffer.alloc(1),{fetchImpl:async(url)=>new Response('not found',{status:404})}),e=>{
  assert.match(e.message,/\/v1\/images\/edits/);assert.match(e.message,/\/v1\/chat\/completions/);return true;
 });
});
