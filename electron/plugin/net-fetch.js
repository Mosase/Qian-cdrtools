'use strict';
// Chromium's network stack honors the OS proxy (Fclash, Clash, VPN dialers); Node's
// global fetch and node:https silently bypass it, which surfaces as endless timeouts
// on proxied machines. All model/API traffic must go through this fetch.
let electronNet = null;
function proxyFetch(input, init) {
  if (electronNet === null) electronNet = require('electron').net || false;
  const impl = electronNet && typeof electronNet.fetch === 'function' ? electronNet.fetch.bind(electronNet) : fetch;
  return impl(input, init);
}

// 第七轮 B2：瞬时失败重试（用户反馈"失败率有点高，查一下是代码的原因还是 API 的原因"）。
//
// 查下来是代码这边：整条出网链路只有 vision-api.js 的 Paddle **轮询**循环带了 3 次重试，
// 上传那一次、结果下载那一次、以及 OpenAI/Gemini 的每一次请求，全都是一次失败就整张作废，
// 用户得重新框选截图。而 OCR 默认 3 并发、图校这一轮也并发起来了，429 只会更常撞上——
// body() 里那句错误文案甚至明写着"未自动重试"。
//
// 只重试两类确定安全的情况：
//   · 408/425/429/500/502/503/504 —— 服务端回了状态码，说明这次请求没被正常受理，重发不会
//     产生第二份计费任务；
//   · fetch 本身抛出（DNS / TLS / 连接重置）—— 请求多半没送达。非幂等的提交（Paddle 建任务、
//     模型推理）可以用 retryOnNetworkError:false 关掉这一类，避免"服务端其实收到了、只是回程
//     丢了"时重复计费。
// 401/400/403 是配置问题，重试只会白白消耗时间和额度，直接原样返回给调用方。
// 调用方的 signal 一旦 abort（withTimeout 超时或用户取消），立刻停手。
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function retryAfterMs(response, attempt) {
  const header = Number(response?.headers?.get?.('retry-after'));
  if (Number.isFinite(header) && header > 0) return Math.min(15000, header * 1000);
  // 指数退避 + 抖动：并发的几个请求同时撞上 429 时，不要又同时重发。
  return Math.min(8000, 600 * 2 ** attempt) + Math.floor(Math.random() * 400);
}
// init 可以是一个函数：FormData / ReadableStream 这类只能消费一次的 body 必须每次重建。
async function retryingFetch(input, init, { retries = 2, retryOnNetworkError = true, fetchImpl = proxyFetch, wait = sleep } = {}) {
  for (let attempt = 0; ; attempt++) {
    const options = typeof init === 'function' ? init() : init;
    const signal = options?.signal;
    if (signal?.aborted) throw signal.reason || Object.assign(new Error('已取消'), { name: 'AbortError' });
    let response;
    try {
      response = await fetchImpl(input, options);
    } catch (error) {
      if (error?.name === 'AbortError' || signal?.aborted) throw error;
      if (!retryOnNetworkError || attempt >= retries) throw error;
      await wait(retryAfterMs(null, attempt));
      continue;
    }
    if (!RETRYABLE_STATUS.has(response.status) || attempt >= retries) return response;
    // 调用方已经取消（withTimeout 超时）：不再重试，把这份**未被消费**的响应原样交回，
    // 调用方读得到真实的 429/503 文案。这一步必须在 cancel 之前——先 cancel 再交回，
    // 等于给了调用方一个读不出内容的响应。
    if (signal?.aborted) return response;
    // 要重试就把这一份响应体放掉，否则连接不会被回收。
    try { await response.body?.cancel(); } catch {}
    await wait(retryAfterMs(response, attempt));
  }
}
module.exports = { proxyFetch, retryingFetch, RETRYABLE_STATUS };
