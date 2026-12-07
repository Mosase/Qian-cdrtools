'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
function policy(value = {}) {
  const bounded = (key, fallback, low, high) => Math.max(low, Math.min(high, Number(value[key]) || fallback));
  return { count: Math.floor(bounded('count',20,1,100)), hours: bounded('hours',24,0.1,168), megabytes: bounded('megabytes',200,10,1000) };
}
class ResultStore {
  constructor(directory, options) { this.directory = path.resolve(directory); this.options = policy(options); this.entries = []; this.generation = 0; fs.mkdirSync(this.directory,{recursive:true}); this.sweepOrphans(); }
  sweepOrphans() {
    // Directory is plugin-owned; unlink only generated filenames, never traverse subdirectories or links.
    for (const file of fs.readdirSync(this.directory)) if (/^[a-f0-9]{32}\.png$/.test(file)) {
      const p = path.join(this.directory,file), stat = fs.lstatSync(p);
      if (stat.isFile() && !stat.isSymbolicLink()) fs.unlinkSync(p);
    }
  }
  configure(options) { this.options = policy(options); return this.prune(); }
  remove(item) { if (item.path && path.dirname(item.path) === this.directory && /^[a-f0-9]{32}\.png$/.test(path.basename(item.path)) && fs.existsSync(item.path)) fs.unlinkSync(item.path); }
  prune(now = Date.now()) {
    const evicted = [], cutoff = now - this.options.hours * 3600000;
    while (this.entries.length && (this.entries[0].createdAt < cutoff || this.entries.length > this.options.count || this.bytes() > this.options.megabytes * 1024 * 1024)) {
      const item = this.entries.shift(); this.remove(item); evicted.push(item.id);
    }
    return evicted;
  }
  bytes() { return this.entries.reduce((n,e) => n + e.bytes,0); }
  put(kind, result, png, generation) {
    if (generation !== this.generation) return { ok:false, canceled:true, error:'历史已清空，本次结果已回收' };
    const bytes = (png?.length || 0) + Buffer.byteLength(JSON.stringify(result));
    if (bytes > this.options.megabytes * 1024 * 1024) throw new Error('本次结果超过缓存容量，请在设置调整上限');
    const id = crypto.randomBytes(16).toString('hex'), createdAt = Date.now();
    const file = png ? path.join(this.directory,`${id}.png`) : '';
    if (file) fs.writeFileSync(file,png);
    const entry = { ...result, id, kind, createdAt, path:file, bytes };
    this.entries.push(entry); const evicted = this.prune();
    return { ...entry, evicted, generation:this.generation };
  }
  clear() { this.generation++; for (const entry of this.entries) this.remove(entry); this.entries = []; return this.stats(); }
  stats() { return { count:this.entries.length, bytes:this.bytes(), generation:this.generation, policy:this.options }; }
}
const allowedTools = ['same','group','layout','replace','center','dimensions','unify','black','export'];
function cleanToolOptions(tool, input) {
  if (!allowedTools.includes(tool)) throw new Error('无效工具');
  const allowed = ['distance','directional','up','down','left','right','lr','tb','columns','rows','gapX','gapY','mode','styleOnly','sizeMode','resize','copy','powerClip','reverse','rowTolerance','offset','fontSize','decimals','font','width','height','gaps','overall','totalSize','fields','tolerance','scope','unit','showUnit','color','position','autoOffset','autoFont','contentOnly','sizeCompare','wCompare','hCompare','followAngle','fitW','fitH','fileName','autoName','fileFormat','dpi','transparent','smooth','exportDir'];
  const options = {};
  for (const key of allowed) if (Object.prototype.hasOwnProperty.call(input || {},key)) {
    const value = input[key];
    if (['string','number','boolean'].includes(typeof value) && String(value).length < 200) options[key] = value;
    else if (key === 'fields' && Array.isArray(value) && value.length <= 8 && value.every(x => typeof x === 'string' && x.length < 30)) options[key] = [...value];
  }
  return options;
}
module.exports = { policy, ResultStore, cleanToolOptions };
