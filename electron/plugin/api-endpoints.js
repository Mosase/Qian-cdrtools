'use strict';
function endpoint(value,route){
  const url=new URL(String(value||'').trim());
  if(!['https:','http:'].includes(url.protocol))throw new Error('API 地址必须是 HTTP 或 HTTPS');
  url.pathname=url.pathname.replace(/\/+$/,'').replace(/\/(responses|chat\/completions|models|images\/(generations|edits))$/,'');
  if(!url.pathname||url.pathname==='/')url.pathname='/v1';
  url.pathname=url.pathname.replace(/\/+$/,'')+'/'+route;url.search='';url.hash='';return url.toString();
}
const responsesUrl=value=>endpoint(value,'responses'),modelsUrl=value=>endpoint(value,'models');
module.exports={responsesUrl,modelsUrl};
