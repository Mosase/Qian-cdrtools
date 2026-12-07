const {app,safeStorage,nativeImage}=require('electron');
const fs=require('fs'),path=require('path');
app.whenReady().then(async()=>{
 const s=JSON.parse(fs.readFileSync(path.join(app.getPath('appData'),'CDRToolsPlugin/electron_bridge_config.json')));
 require('../electron/plugin/credential-store').decryptSettings(s,{safeStorage,root:path.join(app.getPath('appData'),'CDRToolsPlugin')});
 const {listModels}=require('../electron/plugin/model-hub');
 const {editImage}=require('../electron/plugin/image-generation');const {gemini}=require('../electron/plugin/vision-api');
 for(const id of ['openai','gemini']){
  const p={...s.modelHub.providers.find(p=>p.id===id)};
  if(p.token.startsWith('dpapi:')){try{p.token=safeStorage.decryptString(Buffer.from(p.token.slice(6),'base64'));}catch(e){console.log(id+' DPAPI decryption failed: '+e.message);continue;}}
  try{const r=await listModels(p);console.log(id+' models OK '+r.models.length);}catch(e){console.log(id+' models '+e.message);continue;}
  if(!process.argv.includes('--generate'))continue;
  p.model=id==='openai'?'gpt-image-2':'gemini-3.1-flash-image';
  const rgba=Buffer.alloc(64*64*4,255),png=nativeImage.createFromBitmap(rgba,{width:64,height:64}).toPNG();
  try{const result=id==='openai'?await editImage(p,'Draw one black circle centered on this white background.',png,{signal:AbortSignal.timeout(120000)}):await gemini(p,'Draw one black circle centered on this white background.',png,{image:true,signal:AbortSignal.timeout(120000)});const image=nativeImage.createFromBuffer(result);if(image.isEmpty())throw Error('invalid image');console.log(id+' image OK '+JSON.stringify(image.getSize()));fs.writeFileSync(path.join(__dirname,'artifacts','api-'+id+'.png'),result);}catch(e){console.log(id+' image '+e.message);}
 }
 app.quit();
}).catch(()=>{console.error('API diagnostic failed; credentials not logged');app.exit(1);});
