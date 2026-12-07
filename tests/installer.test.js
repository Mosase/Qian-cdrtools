const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {addonXml,targetFor,GUID}=require('../electron/plugin/installer');
const {Installer}=require('../electron/plugin/installer');
const fs=require('node:fs'),os=require('node:os');
test('version-specific paths and unique docker identity',()=>{assert.equal(targetFor({programs:'H:\\Corel\\Programs64',major:27}),path.resolve('H:\\Corel\\Programs64','Addons','CdrToolsPlugin'));assert.equal(targetFor({programs:'H:\\Corel\\Programs',major:14}),path.resolve('H:\\Corel\\Programs','Draw','Addons','CdrToolsPlugin'));assert.ok(addonXml()['AppUI.xslt'].includes(GUID.docker));assert.ok(addonXml()['UserUI.xslt'].includes(GUID.menu));});
test('install/update/uninstall are scoped and recoverable',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'cdr-install-test-'));
 const native=path.join(root,'native');fs.mkdirSync(path.join(native,'bin'),{recursive:true});fs.writeFileSync(path.join(native,'bin','CdrTools.Docker.dll'),'test binary');
 const version={id:'27-64',major:27,programs:path.join(root,'Programs64'),running:false,supported:true};
 const installer=new Installer(native,{executable:process.execPath,arguments:''},path.join(root,'backup'));installer.discover=async()=>[version];
 await installer.change(version.id,'install');const target=targetFor(version);assert.ok(fs.existsSync(path.join(target,'launch.json')));
 version.running=true;await assert.rejects(installer.change(version.id,'uninstall'),/关闭/);assert.ok(fs.existsSync(target));version.running=false;
 await installer.change(version.id,'install');assert.ok(fs.existsSync(target));
 await new Promise(r=>setTimeout(r,3));await installer.change(version.id,'uninstall');assert.equal(fs.existsSync(target),false);assert.ok(fs.readdirSync(path.join(version.programs,'CdrToolsPluginBackups')).length>=2);
 fs.mkdirSync(target);fs.writeFileSync(path.join(target,'user.txt'),'not ours');await assert.rejects(installer.change(version.id,'install'),/同名目录/);assert.equal(fs.readFileSync(path.join(target,'user.txt'),'utf8'),'not ours');
 const resolved=fs.realpathSync(root);assert.ok(path.dirname(resolved).toLowerCase()===fs.realpathSync(os.tmpdir()).toLowerCase()&&path.basename(resolved).startsWith('cdr-install-test-'));fs.rmSync(resolved,{recursive:true});
});
