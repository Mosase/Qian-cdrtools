'use strict';
// Shared by the renderer and backend so unsupported general models cannot reach a paid image request.
(function(root){
 function supportsImageOutput(protocol,id){
  if(protocol==='paddle')return false;
  const name=String(id||'').toLowerCase();
  if(protocol==='gemini')return /image|nano[-_ ]?banana|omni/.test(name);
  if(/^gpt-(?!image)/.test(name)||/^o[134](?:-|$)/.test(name)||/codex|auto-review/.test(name))return false;
  return true; // Preserve third-party image model aliases.
 }
 if(typeof module!=='undefined')module.exports={supportsImageOutput};
 else root.supportsImageOutput=supportsImageOutput;
})(typeof globalThis!=='undefined'?globalThis:this);
