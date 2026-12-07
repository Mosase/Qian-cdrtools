const {test}=require('node:test'),assert=require('node:assert/strict');
const {firstTokenLatency}=require('../electron/plugin/model-latency');
const config={protocol:'openai',model:'gpt-test',apiUrl:'https://example.test/v1',token:'test-token'};
test('TTFT ignores headers, empty and reasoning events; handles split SSE frames',async()=>{
 let now=0,calls=0,canceled=false;const chunks=['data: {"type":"response.created"}\r\n\r\n','data: {"type":"response.reasoning_summary_text.delta","delta":"thought"}\n\n','data: {"type":"response.output_text.delta","delta":""}\n\n','data: {"type":"response.output_text.delta","delta":"O','K"}\n\n'];
 const result=await firstTokenLatency(config,{clock:()=>now,fetchImpl:async(_,opts)=>{calls++;assert.equal(JSON.parse(opts.body).stream,true);return {ok:true,headers:new Headers({'content-type':'text/event-stream'}),body:{getReader:()=>({read:async()=>{now+=50;return {done:false,value:new TextEncoder().encode(chunks.shift())};},cancel:async()=>{canceled=true;}})}};}});
 assert.equal(result.firstTokenMs,250);assert.equal(result.headersMs,0);assert.equal(calls,1);assert.equal(canceled,true);
});
test('TTFT rejects nonstreaming, failed and non-text models without retry',async()=>{
 let calls=0;await assert.rejects(firstTokenLatency(config,{fetchImpl:async()=>{calls++;return new Response('{}');}}),/SSE/);assert.equal(calls,1);
 await assert.rejects(firstTokenLatency({...config,protocol:'paddle'},{fetchImpl:()=>{throw Error('must not call');}}),/不适用/);
 await assert.rejects(firstTokenLatency(config,{fetchImpl:async()=>new Response('data: {"type":"response.failed"}\n\n',{headers:{'content-type':'text/event-stream'}})}),/错误/);
});
test('Gemini TTFT skips thought parts and sends no screenshot',async()=>{
 const r=await firstTokenLatency({...config,protocol:'gemini',model:'gemini-text'},{fetchImpl:async(url,opts)=>{assert.match(String(url),/:streamGenerateContent\?alt=sse$/);assert.deepEqual(JSON.parse(opts.body).contents[0].parts,[{text:'Reply only OK.'}]);return new Response('data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"think"}]}}]}\n\ndata: {"candidates":[{"content":{"parts":[{"text":"OK"}]}}]}\n\n',{headers:{'content-type':'text/event-stream'}});}});
 assert.equal(r.model,'gemini-text');assert.ok(r.firstTokenMs>=0);
});
