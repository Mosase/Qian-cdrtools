// Exercise the real OCR entry point and the locally configured Paddle provider.
// No credentials or signed result URLs are written to logs or artifacts.
const real=require('electron'),fs=require('fs'),path=require('path'),vm=require('vm'),{createRequire}=require('module');
real.app.whenReady().then(async()=>{
 const root=path.resolve(__dirname,'..'),requireMain=createRequire(path.join(root,'electron/main.js'));
 const electron={net:real.net,nativeImage:real.nativeImage,safeStorage:real.safeStorage,ipcMain:{handle(){}},app:{getPath:key=>real.app.getPath(key),setPath(){},disableHardwareAcceleration(){},commandLine:{appendSwitch(){}},requestSingleInstanceLock:()=>true,whenReady:()=>({then(){}}),on(){}}};
 const c=vm.createContext({require:id=>id==='electron'?electron:requireMain(id),__dirname:path.join(root,'electron'),process:{argv:['electron'],pid:process.pid,resourcesPath:''},Buffer,URL,TextDecoder,AbortSignal,AbortController,structuredClone,setTimeout,clearTimeout,setInterval,clearInterval,setImmediate,console});
 vm.runInContext(fs.readFileSync(path.join(root,'electron/main.js'),'utf8'),c);
 const cfg=vm.runInContext('ocrConfig()',c);
 if(cfg.protocol!=='paddle'||cfg.model!=='PaddleOCR-VL-1.6')throw Error('Select PaddleOCR-VL-1.6 in the plugin before running this diagnostic');
 console.log('ENTRY MODEL',cfg.model,'TIMEOUT',cfg.timeoutMs/1000,'seconds');
 vm.runInContext("sendToAllWindows=(channel,value)=>{if(channel==='ocr:progress')console.log('OCR',value.state,Math.round(value.elapsedMs/1000)+'s');}",c);
 c.testImage=fs.readFileSync(path.join(__dirname,'artifacts/paddle-synthetic.png')).toString('base64');
 const r=await vm.runInContext('recognizeOcrBase64(testImage)',c);
 const report={ok:r.ok,model:r.model,timeoutMs:cfg.timeoutMs,elapsedMs:r.elapsedMs,text:r.text,blocks:r.blocks?.length};
 fs.writeFileSync(path.join(__dirname,'artifacts/paddle-entry-live-result.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify(report));if(!r.ok||!r.text.includes('12345'))throw Error('OCR entry point did not recognize the synthetic number');
 real.app.quit();
}).catch(e=>{console.error('ENTRY TEST FAILED:',e.message);real.app.exit(1);});
