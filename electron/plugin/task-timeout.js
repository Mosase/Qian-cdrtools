'use strict';
async function withTimeout(ms,work,message='请求超时，请检查网络、代理或服务商状态后重试。') {
  const controller=new AbortController();let timer;
  const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>{const error=new Error(message);error.name='TimeoutError';controller.abort(error);reject(error);},ms);});
  try{return await Promise.race([Promise.resolve().then(()=>work(controller.signal)),deadline]);}
  finally{clearTimeout(timer);}
}
module.exports={withTimeout};
