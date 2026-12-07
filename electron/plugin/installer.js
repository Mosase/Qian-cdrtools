'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);
const PLUGIN = 'CdrToolsPlugin';
const GUID = { menu: '59d69b17-6503-4a6f-a47d-5dcf51a038e5', host: 'a22e8997-4817-45cc-a1ad-93826c033ceb', docker: 'b73c35ef-3c2b-4713-b7be-1c57d1385593' };
const identity = '<xsl:template match="@*|node()"><xsl:copy><xsl:apply-templates select="@*|node()"/></xsl:copy></xsl:template>';
const start = '<?xml version="1.0" encoding="utf-8"?><xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform" xmlns:f="Corel Framework Data"><xsl:output method="xml" encoding="UTF-8"/>';
function addonXml() {
  return {
    'AppUI.xslt': `${start}<f:uiconfig><f:applicationInfo userConfiguration="true"/></f:uiconfig>${identity}<xsl:template match="uiConfig/items"><xsl:copy><xsl:apply-templates select="@*|node()"/><itemData guid="${GUID.menu}" type="checkButton" check="*Docker('${GUID.docker}')" userCaption="CDR Tools" noBmpOnMenu="true" enable="true"/><itemData guid="e1f17285-46ea-44c4-a3aa-826c94d36cb0" type="wpfhost" hostedType="Addons\\${PLUGIN}\\CdrTools.Docker.dll,CdrTools.ToolbarUI" enable="true"/><itemData guid="${GUID.host}" type="wpfhost" hostedType="Addons\\${PLUGIN}\\CdrTools.Docker.dll,CdrTools.DockerUI" enable="true"/></xsl:copy></xsl:template><xsl:template match="uiConfig/dockers"><xsl:copy><xsl:apply-templates select="@*|node()"/><dockerData guid="${GUID.docker}" userCaption="CDR Tools" wantReturn="true" focusStyle="noThrow"><container><item dock="fill" margin="0,0,0,0" guidRef="${GUID.host}"/></container></dockerData></xsl:copy></xsl:template></xsl:stylesheet>`,
    'UserUI.xslt': `${start}<f:uiconfig><f:compositeNode xPath="/uiConfig/commandBars/commandBarData[@guid='3eaa9bbe-28fd-4672-9128-02974ee96332']"/></f:uiconfig>${identity}<xsl:template match="commandBarData[@guid='3eaa9bbe-28fd-4672-9128-02974ee96332']/menu"><xsl:copy><xsl:apply-templates select="@*|node()"/><xsl:if test="not(item[@guidRef='${GUID.menu}'])"><item guidRef="${GUID.menu}"/></xsl:if></xsl:copy></xsl:template></xsl:stylesheet>`,
    'Coreldrw.addon': '',
  };
}
function targetFor(version) {
  const parent = path.resolve(version.programs, version.major === 14 ? 'Draw/Addons' : 'Addons');
  const target = path.join(parent, PLUGIN);
  if (path.dirname(target) !== parent || path.basename(target) !== PLUGIN) throw new Error('插件目标路径校验失败');
  return target;
}
class Installer {
  constructor(nativeDir, launch, backupRoot) { this.nativeDir = nativeDir; this.launch = launch; this.backupRoot = backupRoot; }
  async discover() {
    const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(this.nativeDir, 'discover.ps1')], { windowsHide: true, timeout: 20000, maxBuffer: 1024 * 1024 });
    return JSON.parse(stdout.replace(/^\uFEFF/, '')).map(v => {
      const dir = targetFor(v); let installed = false;
      try { installed = JSON.parse(fs.readFileSync(path.join(dir, 'cdrtools-install.json'), 'utf8')).owner === PLUGIN; } catch {}
      return { ...v, installed, target: dir, supported: v.major === 27, compatibility: v.major === 27 ? '2026 适配包' : '不再适配，仅支持 2026' };
    });
  }
  async change(id, action) {
    const version = (await this.discover()).find(v => v.id === id);
    if (!version) throw new Error('未找到这个已安装的 CDR 版本');
    if (version.running) throw new Error('请先保存稿件并关闭该版本 CDR，再安装/卸载。不会强制关闭你的文档。');
    if (!['install', 'uninstall'].includes(action)) throw new Error('无效操作');
    if (action === 'install' && !version.supported) throw new Error(version.compatibility);
    const target = targetFor(version);
    if (fs.existsSync(target)) {
      if (fs.lstatSync(target).isSymbolicLink()) throw new Error('拒绝操作符号链接目录');
      let manifest;
      try { manifest = JSON.parse(fs.readFileSync(path.join(target,'cdrtools-install.json'),'utf8')); } catch { throw new Error('同名目录不属于已知插件安装，请先人工检查'); }
      if (manifest.owner !== PLUGIN) throw new Error('目录所有者不匹配');
      const backup = path.resolve(version.programs, 'CdrToolsPluginBackups', `${version.id}-${Date.now()}`);
      fs.mkdirSync(path.dirname(backup), { recursive:true });
      // Recoverable uninstall/upgrade: move the exact owned directory, never recursively delete.
      fs.renameSync(target, backup);
      if (action === 'uninstall') return { ok:true, message:`已卸载插件，设置和上次参数已保留；文件备份：${backup}` };
      try { this.write(version, target); } catch (error) { if (fs.existsSync(target)) fs.renameSync(target, `${backup}-failed`); fs.renameSync(backup, target); throw error; }
    } else {
      if (action === 'uninstall') return { ok:true, message:'该版本未安装本插件' };
      this.write(version, target);
    }
    return { ok:true, message:'安装完成。请启动 CDR，顶部会自动出现 CDR Tools 工具栏；若没有出现，请在 视图 → 工具栏 中勾选 CDR Tools。' };
  }
  write(version, target) {
    const binary = path.join(this.nativeDir, 'bin', 'CdrTools.Docker.dll');
    if (!fs.existsSync(binary)) throw new Error('缺少工具栏 DLL，请先运行 native/build.ps1');
    const stagingParent=path.resolve(version.programs,'CdrToolsPluginStaging');fs.mkdirSync(stagingParent,{recursive:true});
    const staging=fs.mkdtempSync(path.join(stagingParent,'install-'));
    let executable=this.launch.executable;
    if(this.launch.stableExecutable){executable=this.launch.stableExecutable;fs.mkdirSync(path.dirname(executable),{recursive:true});if(!fs.existsSync(executable))fs.copyFileSync(this.launch.executable,executable,fs.constants.COPYFILE_EXCL);}
    for (const [name, text] of Object.entries(addonXml())) fs.writeFileSync(path.join(staging,name), text, 'utf8');
    fs.copyFileSync(binary,path.join(staging,'CdrTools.Docker.dll'));
    fs.writeFileSync(path.join(staging,'launch.json'), JSON.stringify({executable,arguments:this.launch.arguments}), 'utf8');
    fs.writeFileSync(path.join(staging,'cdrtools-install.json'),JSON.stringify({ owner:PLUGIN, version:'4.0.0-preview', corel:version.id, installedAt:new Date().toISOString() }), 'utf8');
    fs.mkdirSync(path.dirname(target),{recursive:true});fs.renameSync(staging,target);
  }
}
module.exports = { Installer, addonXml, targetFor, GUID };
