const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{createRequire}=require('node:module');
const {compareDocument}=require('../electron/plugin/text-check'),{dimensions}=require('../electron/plugin/geometry'),{withTimeout}=require('../electron/plugin/task-timeout');
test('CDR text is the target, master is the reference; unmatched target keeps object identity',()=>{
 const items=[{id:'a',page:1,text:'M03-128-128'},{id:'b',page:2,text:'M03-128-138'}];
 const r=compareDocument(items,'M03-128-128\nM03-128-999');
 assert.deepEqual(r.found,['M03-128-128']);assert.deepEqual(r.missing,['M03-128-138']);assert.equal(r.entries[1].id,'b');
 assert.deepEqual(compareDocument([{text:'中文， Ab C'}],'中文abc',{ignorePunctuation:true,ignoreCase:true}).missing,[]);
});
test('overall dimensions use different objects for the true support points',()=>{
 const items=[{id:'a',x:0,y:4,w:27.03,h:9,leftY:5,rightY:12,topX:26,bottomX:1},{id:'b',x:14,y:0,w:2,h:27.85,leftY:0,rightY:27.85,topX:15,bottomX:14}];
 const plan=dimensions(items,{overall:true,offset:10,position:'top-left',width:true,height:true});
 assert.equal(plan.dims.length,6);const r={dims:plan.dims.slice(-2),segments:plan.segments};
 assert.equal(r.dims[0].y1,5);assert.equal(r.dims[0].y2,12);assert.equal(r.dims[1].x1,14);assert.equal(r.dims[1].x2,15);
 assert.equal(r.dims[0].text,'27.03 mm');assert.equal(r.dims[1].text,'27.85 mm');
 for(const line of r.segments)assert.ok(line.x1===line.x2||line.y1===line.y2);
});
test('hung transport terminates and aborts even if it never settles',async()=>{
 let signal;await assert.rejects(withTimeout(20,s=>{signal=s;return new Promise(()=>{});}),/超时/);assert.equal(signal.aborted,true);
 assert.equal(await withTimeout(100,()=>42),42);
});
function mainContext(){
 const root=path.resolve(__dirname,'..'),requireMain=createRequire(path.join(root,'electron/main.js'));
 const electron={net:{},app:{getPath:()=>path.join(root,'tests/artifacts/mock-profile'),setPath(){},disableHardwareAcceleration(){},commandLine:{appendSwitch(){}},requestSingleInstanceLock:()=>true,whenReady:()=>({then(){}}),on(){}},ipcMain:{handle(){}},nativeImage:{createFromBuffer:()=>({isEmpty:()=>false,getSize:()=>({width:100,height:100}),toPNG:()=>Buffer.from('valid-image'),toJPEG:()=>Buffer.from('valid-image')})}};
 const context=vm.createContext({require:id=>id==='electron'?electron:requireMain(id),__dirname:path.join(root,'electron'),process:{argv:['electron'],env:{},pid:123,resourcesPath:'',on(){},memoryUsage:()=>({rss:0})},Buffer,URL,TextDecoder,AbortSignal,AbortController,setTimeout,clearTimeout,setInterval,clearInterval,setImmediate,console});
 vm.runInContext(fs.readFileSync(path.join(root,'electron/main.js'),'utf8'),context);
 return context;
}
test('real OCR entry point reaches transport after image preprocessing',async()=>{
 const c=mainContext();vm.runInContext(`ocrConfig=()=>({model:'OpenAI',openaiModel:'fake',apiUrl:'https://example.test/v1',token:'test',timeoutMs:500});requestJson=async(url,body)=>{if(!body.input[0].content[1].image_url)throw Error('missing image');return {ok:true,data:{output_text:'测试中文'}};}`,c);
 const result=await vm.runInContext(`recognizeOcrBase64('cG5n')`,c);assert.equal(result.ok,true);assert.match(result.text,/测试中文/);
});
test('real OCR result parsers handle VL document parsing blocks',()=>{
 const c=mainContext();
 const text=vm.runInContext(`extractOcrText('PaddleOCR-VL-1.6',{result:{layoutParsingResults:[{prunedResult:{parsing_res_list:[{block_content:'识别成功',block_bbox:[1,2,30,12]}]}}]}})`,c);
 assert.equal(text,'识别成功');
 const blocks=vm.runInContext(`paddleBlocks([{layoutParsingResults:[{prunedResult:{parsing_res_list:[{block_content:'识别成功',block_bbox:[1,2,30,12]}]}}]}],'识别成功')`,c);
 assert.equal(blocks.length,1);assert.equal(blocks[0].text,'识别成功');
});
test('real proof queue returns each fast error and continues to the next image',async()=>{
 const c=mainContext();vm.runInContext(`globalThis.events=[];resultStore={generation:1,put:(kind,review)=>review};sendToAllWindows=(channel,value)=>events.push({channel,value});requestJson=async()=>({ok:false,error:'HTTP 401'});`,c);
 // 第七轮 B1：图校从"一条 Promise 链"改成并发池之后，这里不能再 await proofReviewQueue
 // 了（它没了）；等到两张都回来即可。顺序也不再保证——渲染进程是按 pendingId 就地更新
 // 对应的截图块的，不依赖回传顺序。
 await vm.runInContext(`(async()=>{queueProofReview('one',Buffer.from('png'),1,{provider:'OpenAI',apiUrl:'https://example.test/v1',token:'test',timeoutMs:200});queueProofReview('two',Buffer.from('png'),1,{provider:'OpenAI',apiUrl:'https://example.test/v1',token:'test',timeoutMs:200});for(let i=0;i<200&&events.filter(e=>e.channel==='proof:result').length<2;i++)await new Promise(r=>setTimeout(r,10));})()`,c);
 const results=c.events.filter(e=>e.channel==='proof:result');assert.equal(results.length,2);
 assert.equal(results.map(r=>r.value.pendingId).sort().join(','),'one,two');assert.match(results[0].value.error,/401/);
});
test('proof reviews run in parallel instead of waiting for the previous image',async()=>{
 // 第七轮 B1（用户反馈"图校和 OCR 需要并行校对，现在要等前一张结束了才会开始第二张"）：
 // 第一张卡住不返回时，第二张必须照样开始并完成——串行版本里这里会超时。
 const c=mainContext();
 vm.runInContext(`globalThis.events=[];globalThis.started=[];resultStore={generation:1,put:(kind,review)=>review};sendToAllWindows=(channel,value)=>events.push({channel,value});
  requestJson=async(url,body)=>{const id=started.length;started.push(id);if(id===0)return new Promise(()=>{});return {ok:false,error:'HTTP 401'};};`,c);
 await vm.runInContext(`(async()=>{queueProofReview('slow',Buffer.from('png'),1,{provider:'OpenAI',apiUrl:'https://example.test/v1',token:'t',timeoutMs:5000});queueProofReview('fast',Buffer.from('png'),1,{provider:'OpenAI',apiUrl:'https://example.test/v1',token:'t',timeoutMs:5000});for(let i=0;i<200&&!events.some(e=>e.channel==='proof:result');i++)await new Promise(r=>setTimeout(r,10));})()`,c);
 const results=c.events.filter(e=>e.channel==='proof:result');
 assert.equal(results.length,1,'第二张在第一张还挂着的时候就已经跑完并回传了');
 assert.equal(results[0].value.pendingId,'fast');
});
test('API response decodes split UTF-8 byte streams correctly',async()=>{
 const c=mainContext();c.chunks=[Buffer.from('{"text":"中'),Buffer.from('文"}')];
 vm.runInContext(`net.fetch=async()=>({status:200,body:(async function*(){const bytes=Buffer.concat(chunks);for(let i=0;i<bytes.length;i++)yield new Uint8Array([bytes[i]]);})()})`,c);
 const r=await vm.runInContext(`requestJson('https://example.test',{})`,c);assert.equal(r.data.text,'中文');
});
