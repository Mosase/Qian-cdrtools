'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');
const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
// Compare only fields edited by this window. Other windows may change other fields.
function applyProviderChanges(settings, changes) {
  if (!Array.isArray(changes) || changes.length > 100) throw Error('接口修改列表无效');
  const providers = structuredClone(settings.modelHub?.providers || []);
  const fields = ['name','protocol','apiUrl','token','models','hiddenModels'];
  const seen = new Set();
  for (const change of changes) {
    if (!change || typeof change.id !== 'string' || !change.id || seen.has(change.id)) throw Error('接口标识无效');
    seen.add(change.id);
    let current = providers.find(p=>p.id===change.id);
    if(change.remove){
      if(['openai','gemini','paddle'].includes(change.id))throw Error('内置接口不能删除');
      if(!current)continue;
      if(!equal(current,change.base))throw Error('接口已在其他窗口修改，请重新读取后删除');
      providers.splice(providers.indexOf(current),1);continue;
    }
    if (change.create) {
      if (current) throw Error('接口已存在，请重新读取设置');
      current = {id:change.id}; providers.push(current);
    } else if (!current) throw Error('接口已被移除，请重新读取设置');
    for (const field of Object.keys(change.values || {})) {
      if (!fields.includes(field)) throw Error('接口字段无效');
      const value = change.values[field];
      if (!change.create && !equal(current[field],change.base?.[field]) && !equal(current[field],value))
        throw Error('接口“'+current.name+'”已在其他窗口修改，请重新读取后保存；本次修改未写入');
      if (['models','hiddenModels'].includes(field) ? !Array.isArray(value) : typeof value!=='string') throw Error('接口字段类型无效');
      if(field==='hiddenModels'&&(value.length>10000||value.some(id=>typeof id!=='string'||id.length>250)))throw Error('隐藏模型列表无效');
      current[field] = structuredClone(value);
    }
  }
  return providers;
}
// All CDR host processes share this config. A live writer must never be overwritten.
// `operation` may be sync or async; the lock file is held until it settles either way.
async function withSettingsLock(file, operation) {
  const lock=file+'.lock', owner={pid:process.pid,nonce:crypto.randomUUID()};
  let fd;
  try { fd=fs.openSync(lock,'wx'); }
  catch(error) {
    if(error.code!=='EEXIST')throw error;
    // Recover a lock left by a terminated process. Malformed/active locks fail closed.
    let previous;
    try { previous=JSON.parse(fs.readFileSync(lock,'utf8')); } catch { throw Error('配置正在保存，请稍后重试'); }
    if(!Number.isInteger(previous.pid)||previous.pid<=0)throw Error('配置锁无效，请检查配置目录');
    try { process.kill(previous.pid,0); throw Error('配置正在其他窗口保存，请稍后重试'); }
    catch(e) { if(e.code!=='ESRCH')throw e; }
    // Check ownership again before removing a stale lock.
    if(fs.readFileSync(lock,'utf8')!==JSON.stringify(previous))throw Error('配置正在保存，请稍后重试');
    fs.unlinkSync(lock);
    fd=fs.openSync(lock,'wx');
  }
  try { fs.writeFileSync(fd,JSON.stringify(owner)); return await operation(); }
  finally { fs.closeSync(fd); if(fs.readFileSync(lock,'utf8')===JSON.stringify(owner))fs.unlinkSync(lock); }
}
module.exports={applyProviderChanges,withSettingsLock};
