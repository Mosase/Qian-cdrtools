'use strict';
const fs=require('node:fs'),path=require('node:path');
const {addonXml}=require('../electron/plugin/installer');
const root=path.resolve(__dirname,'..'),target=path.resolve(root,process.env.PAYLOAD_OUTPUT_DIR||'build/payload');
if(fs.existsSync(target)) throw new Error('构建目录已存在，请使用新的干净构建目录或人工检查后移走');
fs.mkdirSync(target,{recursive:true});
fs.writeFileSync(path.join(target,'launch.json'),JSON.stringify({runtime:'Runtime\\CDR Plugin Runtime.exe'}));
for(const [name,text] of Object.entries(addonXml())) fs.writeFileSync(path.join(target,name),text);
fs.copyFileSync(path.join(root,'native/bin/CdrTools.Docker.dll'),path.join(target,'CdrTools.Docker.dll'));
fs.mkdirSync(path.join(target,'Icons'));
for(const id of ['same','group','layout','replace','center','dimensions','unify','black','export']) fs.copyFileSync(path.join(root,'assets','toolbar-icons',id+'.png'),path.join(target,'Icons',id+'.png'));
fs.cpSync(path.join(root,process.env.PAYLOAD_RUNTIME_DIR||'runtime-build','win-unpacked'),path.join(target,'Runtime'),{recursive:true});
// Ship only the locales the plugin UI uses; Chromium falls back to en-US for the rest.
// ~40 MB of .pak files come out of every install and the installer download.
for(const entry of fs.readdirSync(path.join(target,'Runtime','locales'))){
 if(entry!=='zh-CN.pak'&&entry!=='en-US.pak')fs.rmSync(path.join(target,'Runtime','locales',entry),{force:true});
}
console.log('Plugin-only payload prepared:',target);
