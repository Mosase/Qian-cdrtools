// Explicit live diagnostic: token comes only from the environment, never a source file.
const {app,net}=require('electron'),fs=require('fs'),path=require('path');
const {paddleJob,JOB_URL}=require('../electron/plugin/vision-api');
const {paddleResult}=require('../electron/plugin/paddle-result');
app.whenReady().then(async()=>{
 const token=process.env.CDR_PADDLE_TEST_TOKEN;delete process.env.CDR_PADDLE_TEST_TOKEN;
 if(!token)throw Error('Missing test token');
 const image=fs.readFileSync(path.join(__dirname,'artifacts/paddle-synthetic.png'));
 const started=Date.now();let lastState='';
 const pages=await paddleJob({model:'PaddleOCR-VL-1.6',apiUrl:JOB_URL,token,timeoutMs:180000},image,{
  fetchImpl:async(url,opts)=>{const r=await net.fetch(url,opts);console.log('HTTP',opts?.method||'GET',new URL(url).hostname,r.status);return r;},
  onState:state=>{if(state!==lastState){console.log('STATE',state);lastState=state;}}
 });
 const result=paddleResult(pages);
 const report={model:'PaddleOCR-VL-1.6',elapsedMs:Date.now()-started,pages:pages.length,text:result.text,blockCount:result.blocks.length,pageKeys:pages.map(p=>Object.keys(p))};
 fs.writeFileSync(path.join(__dirname,'artifacts/paddle-live-result.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify(report));if(!result.text.includes('12345'))throw Error('Expected test number missing');
 app.quit();
}).catch(e=>{console.error('LIVE TEST FAILED:',e.message);app.exit(1);});
