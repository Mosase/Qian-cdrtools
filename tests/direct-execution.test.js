const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Host}=require('../electron/plugin/host');const {attach}=require('../electron/plugin/controller');
test('direct execution uses current selection; explicit preview executes its recorded plan',async()=>{
 const handlers={},dir=fs.mkdtempSync(path.join(os.tmpdir(),'cdr-direct-')),old=Host.prototype.request;let x=0,executions=[];
 Host.prototype.request=async p=>{if(p.command==='capture')return {ok:true,documentToken:'doc',documentName:'Test',page:1,items:[{id:'1',x,y:0,w:10,h:10,layer:'L'},{id:'2',x:x+12,y:0,w:10,h:10,layer:'L'}]};if(p.command==='execute'){executions.push(p);return {ok:true,message:'done'};}throw Error(p.command);};
 try{
  attach({app:{getPath:()=>dir},ipcMain:{handle:(id,fn)=>handlers[id]=fn},window:()=>null});
  const direct=await handlers['plugin:execute'](null,{tool:'group',options:{distance:5}});assert.equal(direct.ok,true);assert.equal(executions.length,1);assert.deepEqual(executions[0].plan.groups,[['1','2']]);
  const preview=await handlers['plugin:preview'](null,{tool:'layout',options:{columns:2,rows:1,gapX:5,gapY:5,mode:'duplicate'}});assert.equal(preview.ok,true);x=100;
  const applied=await handlers['plugin:execute'](null,preview.id);assert.equal(applied.ok,true);assert.deepEqual(executions[1].plan,preview.plan);
  assert.equal((await handlers['plugin:execute'](null,preview.id)).ok,false);
 }finally{Host.prototype.request=old;fs.rmSync(dir,{recursive:true,force:true});}
});
