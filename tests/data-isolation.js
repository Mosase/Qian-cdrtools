'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
// Hash only persisted user JSON, never copy or print credentials. Skip junctions.
function snapshot(root){
 const result={};
 function visit(dir){if(!fs.existsSync(dir))return;for(const item of fs.readdirSync(dir,{withFileTypes:true})){
  const file=path.join(dir,item.name);if(fs.lstatSync(file).isSymbolicLink())continue;
  if(item.isDirectory())visit(file);else if(item.isFile()&&item.name.endsWith('.json'))result[path.relative(root,file)]=crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
 }}
 visit(root);return result;
}
function verify(root,before){assert.deepEqual(snapshot(root),before,'smoke must preserve real user configuration');console.log('PASS real user configuration hashes unchanged');}
module.exports={snapshot,verify};
