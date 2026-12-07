'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),{spawn,spawnSync}=require('child_process');
const {TextDecoder}=require('util');
const MAX_CACHE=256,MAX_OUTPUT=1024*1024,TIMEOUT=15000;
const encryptedCache=new Map(),decryptedCache=new Map(),encrypting=new Map(),decrypting=new Map();
const legacyKeys=new Map(),legacyLoading=new Map();
let encodedScript='';
const decryptError=()=>Error('API 密钥无法解密，请在模型中心重新填写该接口的 API Key；原配置已保留');
const encryptError=()=>Error('密钥加密失败，配置未保存');
const protectionError=()=>Error('Windows 密钥保护不可用，请稍后重试；原配置已保留');
function boundedSet(map,key,value){map.delete(key);map.set(key,value);if(map.size>MAX_CACHE)map.delete(map.keys().next().value);}
function keyFor(value){return crypto.createHash('sha256').update(value).digest('hex');}
function remember(cipher,plain){boundedSet(decryptedCache,cipher,plain);if(cipher.startsWith('win-dpapi:'))boundedSet(encryptedCache,keyFor(plain),cipher);}
function base64(value){if(typeof value!=='string'||!value||value.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))throw protectionError();const bytes=Buffer.from(value,'base64');if(bytes.toString('base64')!==value)throw protectionError();return bytes;}
function plainText(value){const text=new TextDecoder('utf-8',{fatal:true}).decode(base64(value));if(!text)throw decryptError();return text;}
function commandArgs(){
 // External PowerShell cannot open a script inside packaged app.asar. Encode the
 // script, not credentials; request values travel through the child's stdin only.
 if(!encodedScript)encodedScript=Buffer.from(fs.readFileSync(path.join(__dirname,'credential-store.ps1'),'utf8'),'utf16le').toString('base64');
 return ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',encodedScript];
}
function parseResponse(output,count){let result;try{result=JSON.parse(output.replace(/^\uFEFF/,''));}catch{throw protectionError();}if(!Array.isArray(result)||result.length!==count)throw protectionError();return result;}
function dpapi(mode,values){
 const r=spawnSync('powershell.exe',commandArgs(),{input:JSON.stringify({mode,values}),encoding:'utf8',windowsHide:true,timeout:TIMEOUT,maxBuffer:MAX_OUTPUT});
 if(r.error||r.status!==0)throw protectionError();
 return parseResponse(r.stdout,values.length);
}
function dpapiAsync(mode,values){return new Promise((resolve,reject)=>{
 let child,done=false,output='',bytes=0,timer;
 function finish(error,value){if(done)return;done=true;clearTimeout(timer);if(error){try{child?.kill();}catch{}reject(error);}else resolve(value);}
 try{child=spawn('powershell.exe',commandArgs(),{windowsHide:true,stdio:['pipe','pipe','ignore']});}catch{return finish(protectionError());}
 timer=setTimeout(()=>finish(protectionError()),TIMEOUT);
 child.on('error',()=>finish(protectionError()));
 child.stdin.on('error',()=>finish(protectionError()));
 child.stdout.on('error',()=>finish(protectionError()));
 child.stdout.setEncoding('utf8');
 child.stdout.on('data',chunk=>{if(done)return;bytes+=Buffer.byteLength(chunk);if(bytes>MAX_OUTPUT)return finish(protectionError());output+=chunk;});
 child.on('close',code=>{if(done)return;if(code!==0)return finish(protectionError());try{finish(null,parseResponse(output,values.length));}catch{finish(protectionError());}});
 try{child.stdin.end(JSON.stringify({mode,values}));}catch{finish(protectionError());}
 });}
function tokens(value,result=[]){for(const [key,item] of Object.entries(value||{})){if(key==='token'&&typeof item==='string'&&item)result.push([value,key,item]);else if(item&&typeof item==='object')tokens(item,result);}return result;}
function legacyEncryptedKey(text){try{const value=JSON.parse(text).os_crypt?.encrypted_key;if(!value)return null;const bytes=base64(value);return bytes.subarray(0,5).toString()==='DPAPI'?bytes.subarray(5).toString('base64'):null;}catch{return null;}}
function scanRoots(root){return root?[path.join(root,'hosts'),path.join(path.dirname(root),'cdr-tools')]:[];}
function oldKeys(root){
 if(legacyKeys.has(root))return legacyKeys.get(root);
 const encrypted=new Set();let visited=0;
 function scan(dir,depth){if(depth>3||visited++>500)return;let entries;try{entries=fs.readdirSync(dir,{withFileTypes:true});}catch{return;}
 for(const entry of entries){if(entry.isSymbolicLink())continue;const file=path.join(dir,entry.name);if(entry.isDirectory())scan(file,depth+1);else if(entry.name==='Local State')try{const key=legacyEncryptedKey(fs.readFileSync(file,'utf8'));if(key)encrypted.add(key);}catch{}}}
 for(const dir of scanRoots(root))scan(dir,0);
 const keys=encrypted.size?dpapi('decrypt',[...encrypted]).filter(Boolean).map(base64):[];legacyKeys.set(root,keys);return keys;
}
async function oldKeysAsync(root){
 if(legacyKeys.has(root))return legacyKeys.get(root);
 if(legacyLoading.has(root))return legacyLoading.get(root);
 const pending=(async()=>{const encrypted=new Set();let visited=0;
 async function scan(dir,depth){if(depth>3||visited++>500)return;let entries;try{entries=await fs.promises.readdir(dir,{withFileTypes:true});}catch{return;}
 for(const entry of entries){if(entry.isSymbolicLink())continue;const file=path.join(dir,entry.name);if(entry.isDirectory())await scan(file,depth+1);else if(entry.name==='Local State')try{const key=legacyEncryptedKey(await fs.promises.readFile(file,'utf8'));if(key)encrypted.add(key);}catch{}}}
 for(const dir of scanRoots(root))await scan(dir,0);
 const keys=encrypted.size?(await dpapiAsync('decrypt',[...encrypted])).filter(Boolean).map(base64):[];legacyKeys.set(root,keys);return keys;})();
 legacyLoading.set(root,pending);try{return await pending;}finally{legacyLoading.delete(root);}
}
function legacyPlain(value,safeStorage){const bytes=base64(value.slice(6));try{const plain=safeStorage?.decryptString(bytes);if(typeof plain==='string'&&plain)return {plain};}catch{}return {bytes};}
function decryptLegacy(bytes,keys){
 if(bytes.subarray(0,3).toString()!=='v10'||bytes.length<31)throw decryptError();
 for(const secret of keys)try{const decipher=crypto.createDecipheriv('aes-256-gcm',secret,bytes.subarray(3,15));decipher.setAuthTag(bytes.subarray(-16));return plainText(Buffer.concat([decipher.update(bytes.subarray(15,-16)),decipher.final()]).toString('base64'));}catch{}
 throw decryptError();
}
function cachePending(map,key,promise){map.set(key,promise);const cleanup=()=>{if(map.get(key)===promise)map.delete(key);};promise.then(cleanup,cleanup);return promise;}
async function encryptedValues(values){
 const missing=new Map();for(const plain of values){const key=keyFor(plain);if(!encryptedCache.has(key)&&!encrypting.has(key))missing.set(key,plain);}
 if(missing.size){const pairs=[...missing];const batch=dpapiAsync('encrypt',pairs.map(([,plain])=>Buffer.from(plain).toString('base64'))).then(result=>{
  const ciphers=result.map(value=>{try{base64(value);return 'win-dpapi:'+value;}catch{throw encryptError();}});
  ciphers.forEach((cipher,i)=>remember(cipher,pairs[i][1]));return ciphers;
 });pairs.forEach(([key],i)=>cachePending(encrypting,key,batch.then(result=>result[i])));}
 return Promise.all(values.map(plain=>{const key=keyFor(plain);return encryptedCache.get(key)||encrypting.get(key);}));
}
async function decryptedValues(values){
 const missing=[...new Set(values.filter(cipher=>!decryptedCache.has(cipher)&&!decrypting.has(cipher)))];
 if(missing.length){let encoded;try{encoded=missing.map(cipher=>{const value=cipher.slice(10);base64(value);return value;});}catch{throw decryptError();}
 const batch=dpapiAsync('decrypt',encoded).then(result=>{let plains;try{plains=result.map(plainText);}catch{throw decryptError();}plains.forEach((plain,i)=>remember(missing[i],plain));return plains;});
 missing.forEach((cipher,i)=>cachePending(decrypting,cipher,batch.then(result=>result[i])));}
 return Promise.all(values.map(cipher=>decryptedCache.get(cipher)||decrypting.get(cipher)));
}
function apply(entries,values){entries.forEach(([obj,key],i)=>{obj[key]=values[i];});}
function decryptSettings(settings,{safeStorage,root}={}){
 const entries=tokens(settings).filter(e=>isEncrypted(e[2])),values=new Map(),direct=[...new Set(entries.map(e=>e[2]).filter(value=>value.startsWith('win-dpapi:')&&!decryptedCache.has(value)))];
 for(const [,,value] of entries)if(decryptedCache.has(value))values.set(value,decryptedCache.get(value));
 if(direct.length){let plains;try{direct.forEach(value=>base64(value.slice(10)));plains=dpapi('decrypt',direct.map(value=>value.slice(10))).map(plainText);}catch{throw decryptError();}plains.forEach((plain,i)=>{remember(direct[i],plain);values.set(direct[i],plain);});}
 for(const [,,value] of entries){let plain=values.get(value);if(!plain){if(!value.startsWith('dpapi:'))throw decryptError();try{const legacy=legacyPlain(value,safeStorage);plain=legacy.plain||decryptLegacy(legacy.bytes,oldKeys(root));}catch{throw decryptError();}remember(value,plain);}values.set(value,plain);}
 apply(entries,entries.map(e=>values.get(e[2])));return settings;
}
async function decryptSettingsAsync(settings,{safeStorage,root}={}){
 const entries=tokens(settings).filter(e=>isEncrypted(e[2])),direct=entries.filter(e=>e[2].startsWith('win-dpapi:'));
 const directValues=await decryptedValues(direct.map(e=>e[2])),resolved=new Map(direct.map((entry,i)=>[entry[2],directValues[i]]));
 const values=await Promise.all(entries.map(async([,,value])=>{let plain=resolved.get(value)||decryptedCache.get(value);if(plain)return plain;if(!value.startsWith('dpapi:'))throw decryptError();try{const legacy=legacyPlain(value,safeStorage);plain=legacy.plain||decryptLegacy(legacy.bytes,await oldKeysAsync(root));}catch{throw decryptError();}remember(value,plain);return plain;}));
 // Mutate only after every token succeeded. A partially decrypted settings object
 // must never become the next persisted configuration after an error.
 apply(entries,values);return settings;
}
function encryptSettings(settings){
 const entries=tokens(settings).filter(e=>!isEncrypted(e[2])),resolved=new Map(entries.map(e=>[keyFor(e[2]),encryptedCache.get(keyFor(e[2]))])),missing=[...new Set(entries.map(e=>e[2]).filter(plain=>!resolved.get(keyFor(plain))))];
 if(missing.length){const values=dpapi('encrypt',missing.map(plain=>Buffer.from(plain).toString('base64')));const ciphers=values.map(value=>{try{base64(value);return 'win-dpapi:'+value;}catch{throw encryptError();}});ciphers.forEach((cipher,i)=>{remember(cipher,missing[i]);resolved.set(keyFor(missing[i]),cipher);});}
 apply(entries,entries.map(e=>resolved.get(keyFor(e[2]))));return settings;
}
async function encryptSettingsAsync(settings){const entries=tokens(settings).filter(e=>!isEncrypted(e[2]));apply(entries,await encryptedValues(entries.map(e=>e[2])));return settings;}
function isEncrypted(value){return /^(?:win-dpapi|dpapi):/.test(String(value).trim());}
function requireToken(value){const token=String(value||'').trim().replace(/^Bearer(?:\s+|$)/i,'').trim();if(!token||isEncrypted(token))throw decryptError();return token;}
module.exports={decryptSettings,encryptSettings,decryptSettingsAsync,encryptSettingsAsync,requireToken,isEncrypted};
