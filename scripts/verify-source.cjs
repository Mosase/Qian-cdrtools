const fs=require('fs'),path=require('path'),crypto=require('crypto'),asar=require('@electron/asar'),assert=require('assert/strict');
const root=path.resolve(__dirname,'..'),version=require('../package.json').version;
const payload=path.resolve(root,process.argv[2]||'build/payload'),installer=process.argv[3]||`release/千-CDR插件安装器-${version}.exe`;
const archive=path.join(payload,'Runtime/resources/app.asar'),hash=data=>crypto.createHash('sha256').update(data).digest('hex');
const manifest={version,verifiedAt:new Date().toISOString(),sources:{},artifacts:{}};
function walk(dir){for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);if(entry.isDirectory())walk(file);else{
 const relative=path.relative(root,file).replaceAll('\\','/');if(relative==='electron/plugin/installer.js')continue;
 const source=fs.readFileSync(file);assert.equal(hash(asar.extractFile(archive,path.normalize(relative))),hash(source),relative);manifest.sources[relative]=hash(source);
}}}
walk(path.join(root,'electron'));
assert.equal(JSON.parse(asar.extractFile(archive,'package.json')).version,version);
assert.equal(hash(fs.readFileSync(path.join(root,'native/bin/CdrTools.Docker.dll'))),hash(fs.readFileSync(path.join(payload,'CdrTools.Docker.dll'))));
for(const file of ['native/Bridge.cs','native/Docker.cs','native/ToolbarLayout.cs','native/build.ps1','native/lib/VGCore.Interop.dll','native/Installer.cs','package.json','package-lock.json'])manifest.sources[file]=hash(fs.readFileSync(path.join(root,file)));
for(const file of ['native/bin/CdrTools.Docker.dll',path.relative(root,archive),installer])manifest.artifacts[file]=hash(fs.readFileSync(path.resolve(root,file)));
fs.writeFileSync(path.join(root,`release/${version}-build-manifest.json`),JSON.stringify(manifest,null,2));
console.log(`PASS packaged source, native DLL and runtime version ${version} match`);
