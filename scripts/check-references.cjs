'use strict';
const ts=require('typescript'),path=require('node:path');
const file=path.resolve(__dirname,'../electron/main.js');
const program=ts.createProgram([file],{allowJs:true,checkJs:true,noEmit:true,target:ts.ScriptTarget.ESNext,module:ts.ModuleKind.CommonJS,skipLibCheck:true});
const missing=ts.getPreEmitDiagnostics(program).filter(d=>[2304,2552,18004].includes(d.code)&&path.resolve(d.file?.fileName||'')===file);
for(const d of missing){const pos=d.file.getLineAndCharacterOfPosition(d.start);console.error(`${path.relative(process.cwd(),file)}:${pos.line+1}: ${ts.flattenDiagnosticMessageText(d.messageText,' ')}`);}
if(missing.length)process.exitCode=1;else console.log('Main-process references resolved');
