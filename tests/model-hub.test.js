const {test}=require('node:test'),assert=require('node:assert/strict');
const {migrateHub,resolveModel,listModels}=require('../electron/plugin/model-hub');
const json=value=>new Response(JSON.stringify(value));
test('model lists use endpoint credentials, deduplicate IDs and never guess names',async()=>{
 const result=await listModels({protocol:'openai',apiUrl:'https://example.test/v1/chat/completions',token:'secret'},{fetchImpl:async(url,options)=>{assert.equal(String(url),'https://example.test/v1/models');assert.equal(options.headers.Authorization,'Bearer secret');return json({data:[{id:'actual-b'},{id:'actual-a'},{id:'actual-b'}]});}});
 assert.deepEqual(result.models.map(m=>m.id),['actual-a','actual-b']);
 await assert.rejects(listModels({protocol:'openai',apiUrl:'https://example.test',token:'secret'},{fetchImpl:async()=>json({data:[]})}),/未返回/);
});
test('Gemini lists follow pagination and exclude unsupported generation methods',async()=>{
 let calls=0;const result=await listModels({protocol:'gemini',apiUrl:'https://example.test/v1beta',token:'gem-key'},{fetchImpl:async(url,options)=>{
  assert.equal(options.headers['x-goog-api-key'],'gem-key');assert.equal(url.pathname,'/v1beta/models');assert.equal(url.searchParams.has('key'),false);
  if(++calls===1)return json({models:[{name:'models/text-a',displayName:'Text A',supportedGenerationMethods:['generateContent']},{name:'models/embedding',supportedGenerationMethods:['embedContent']}],nextPageToken:'next'});
  assert.equal(url.searchParams.get('pageToken'),'next');return json({models:[{name:'models/image-b',supportedGenerationMethods:['generateContent']}]});
 }});assert.deepEqual(result.models.map(m=>m.id),['image-b','text-a']);assert.equal(calls,2);
});
test('Paddle exposes documented fixed IDs without claiming an online fetch',async()=>{
 const r=await listModels({protocol:'paddle'},{fetchImpl:()=>{throw Error('must not fetch');}});assert.deepEqual(r.models.map(m=>m.id),['PaddleOCR-VL-1.6','PP-OCRv6']);assert.match(r.source,/固定/);
});
test('model list errors do not expose service response bodies or API keys',async()=>{
 await assert.rejects(listModels({protocol:'openai',apiUrl:'https://example.test',token:'secret'},{fetchImpl:async()=>new Response('secret',{status:401})}),e=>e.message.includes('401')&&!e.message.includes('secret'));
 await assert.rejects(listModels({protocol:'openai',apiUrl:'http://example.test',token:'secret'}),/HTTPS/);
});
test('migration preserves separate credentials and independent feature selections',()=>{
 const settings=migrateHub({ocr:{model:'PP-OCRv6',models:{OpenAI:{apiUrl:'https://open.test',token:'a',model:'text-a'},'PaddleOCR-VL-1.6':{token:'vl'},'PP-OCRv6':{token:'pp'}}},proof:{provider:'DeepSeek API',providers:{'DeepSeek API':{apiUrl:'https://other.test',token:'d',model:'vision-d'}}},imagegen:{apiUrl:'https://image.test',token:'i',model:'image-b'}});
 assert.equal(resolveModel(settings,'ocr').token,'pp');assert.equal(resolveModel(settings,'proof').model,'vision-d');assert.equal(resolveModel(settings,'proof').token,'d');assert.equal(resolveModel(settings,'imagegen').model,'image-b');assert.equal(resolveModel(settings,'imagegen').token,'i');assert.equal(migrateHub(settings),settings);
 settings.modelHub.selections.imagegen=settings.modelHub.selections.ocr;assert.throws(()=>resolveModel(settings,'imagegen'),/不支持/);
});
test('fresh hub does not present default guessed OpenAI models',()=>{
 const hub=migrateHub({ocr:{models:{OpenAI:{model:'legacy-default'}}}}).modelHub;assert.deepEqual(hub.providers[0].models,[]);assert.equal(hub.selections.proof.model,'');
});
