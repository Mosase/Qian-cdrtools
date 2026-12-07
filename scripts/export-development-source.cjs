'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..'),version=require('../package.json').version;
const stamp=new Date().toISOString().replace(/[:.]/g,'-');
const staging=path.join(root,'build','source-export-'+stamp),name='千-CDR插件-'+version+'-可二次开发源码',target=path.join(staging,name);
fs.mkdirSync(target,{recursive:true});
const manifest={version,createdAt:new Date().toISOString(),files:[]};
function copy(relative){const source=path.join(root,relative),dest=path.join(target,relative);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(source,dest);}
function tree(relative){for(const e of fs.readdirSync(path.join(root,relative),{withFileTypes:true})){if(e.isSymbolicLink())throw Error('Unexpected source symlink');const p=path.join(relative,e.name);if(e.isDirectory())tree(p);else copy(p);}}
for(const dir of ['electron','assets'])tree(dir);
for(const e of fs.readdirSync(path.join(root,'native'),{withFileTypes:true}))if(e.isFile()&&/\.(cs|ps1)$/.test(e.name))copy(path.join('native',e.name));
for(const name of ['.gitignore','README.md','LICENSE','package.json','package-lock.json','1.ico'])copy(name);
for(const name of fs.readdirSync(path.join(root,'scripts')))if(/^(build-installer|check-references|generate-toolbar-icons|payload|test-|verify-release|verify-source\.|export-development-source)/.test(name))copy(path.join('scripts',name));
for(const e of fs.readdirSync(path.join(root,'tests'),{withFileTypes:true}))if(e.isFile()&&/\.(js|cs|ps1)$/.test(e.name))copy(path.join('tests',e.name));
copy('tests/artifacts/.gitkeep');
fs.writeFileSync(path.join(target,'README-二次开发.md'),`# 千 · CDR 插件 ${version} 二次开发源码

这是当前 ${version} 代码的独立开发快照。包含 Electron 主进程/界面、C# 原生桥接及工具栏、安装器源码、图标、测试、构建脚本和依赖锁定文件。

不包含个人 API 配置、识别内容、用户 CDR 文档、node_modules、成品安装包、旧构建缓存和第三方魔镜组件。接口密钥由使用者在插件内自行配置。

## 构建环境

Windows x64、Node.js/npm（建议 Node.js 22 LTS）、.NET Framework 4.x C# 编译器。原生构建脚本使用 Windows 自带 Framework64\\v4.0.30319\\csc.exe。按 README.md 中的说明在本地提供 VGCore.Interop.dll。真实宿主测试需要 CorelDRAW 2026；不要在有未保存文档的 CDR 会话里运行人工宿主测试脚本。

## 从干净源码构建

在本目录打开 PowerShell，依次执行：

\x60\x60\x60powershell
npm ci
npm run check
npm test
New-Item -ItemType Directory -Force tests/artifacts | Out-Null
npm run native
npm run smoke
npm run dist
npm run payload
npm run installer
\x60\x60\x60

生成运行时位于 runtime-build/win-unpacked，负载位于 build/payload，安装器位于 release。构建脚本保护已有负载和安装包；再次发布请指定新的输出目录或自行备份旧构建。

源码本身不是单独打开的桌面工具，安装后从 CDR 工具栏使用。不要直接启动 Electron 运行时来替代安装。安装前保存并完全退出 CDR。

## 代码入口

- electron/main.js、electron/preload.js：主进程、IPC、窗口及任务生命周期。
- electron/renderer：功能界面、模型管理、OCR 与标注 UI。
- electron/plugin：几何计算、模型请求、配置及文档交互协议。
- native/Docker.cs、native/Bridge.cs：CDR 工具栏、窗口会话和原生对象操作。
- native/Installer.cs：安装器源码。
- tests：自动测试及人工原生验证辅助程序；npm test 和 npm run smoke 为常规检查入口。

README.md 记录功能与验证边界。SOURCE-MANIFEST.json 记录本快照所有文件的 SHA-256（不包括清单自身）。
`, 'utf8');
function walk(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){const file=path.join(dir,e.name);if(e.isDirectory())walk(file);else{const bytes=fs.readFileSync(file);if(/\.(js|cjs|json|py|ps1|cs|md|html|css)$/i.test(file)){
 const text=bytes.toString('utf8').replaceAll('a1b2c3d4e5f60718293a4b5c6d7e8f90','test-session-token');
 if(/(?:sk-[A-Za-z0-9_-]{24,}|AIza[A-Za-z0-9_-]{30,}|(?:TOKEN|apiKey|api_key|token)\s*[:=]\s*["'][a-f0-9]{32,}["'])/.test(text))throw Error('Review possible credential in '+path.relative(target,file));
}manifest.files.push({path:path.relative(target,file).replaceAll('\\','/'),size:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')});}}}
walk(target);fs.writeFileSync(path.join(target,'SOURCE-MANIFEST.json'),JSON.stringify(manifest,null,2));
const delivery=path.join(root,'源码交付');fs.mkdirSync(delivery,{recursive:true});
const zip=path.join(delivery,name+'.zip');if(fs.existsSync(zip))throw Error('Archive already exists');
fs.writeFileSync(path.join(staging,'export.json'),JSON.stringify({target,zip,count:manifest.files.length}));
console.log(JSON.stringify({target,zip,count:manifest.files.length,metadata:path.join(staging,'export.json')}));
