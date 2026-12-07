'use strict';
// 第七轮 H1：识别/校对失败的取证记录。
//
// 起因：用户反馈"失败率有点高，查一下是代码的原因还是 API 的原因"。查到代码侧全链路
// 零重试（已修），但**始终答不上后半个问题**——因为失败根本不落盘：resultStore.put()
// 只在成功路径调用，失败直接 sendToAllWindows({ok:false,error}) 推给界面显示，用户关掉
// 窗口就没了。事后没有任何东西可以复盘"那些失败到底是限流、是模型返回垃圾、还是网络"。
//
// 这里只记结论，不记内容：**绝不写入截图、识别出来的文字、API 地址或密钥**。
// 一行一条 JSON，按条数上限自裁，用户可以直接看，也可以随诊断包一起发回来。
const fs = require('node:fs');
const path = require('node:path');

const MAX_LINES = 500;
// 错误文案里可能被服务商塞进原始响应片段，截断以防把整段 HTML 写进来。
const MAX_ERROR = 300;
let resolveDir = null, filePath = null;

function configureFailureLog(dir) { resolveDir = typeof dir === 'function' ? dir : () => dir; filePath = null; }
function failureLogFile() {
  if (filePath) return filePath;
  if (!resolveDir) throw new Error('failure log directory not configured');
  const dir = resolveDir();
  fs.mkdirSync(dir, { recursive: true });
  return (filePath = path.join(dir, 'recognition-failures.log'));
}

// 只保留最后 MAX_LINES 条。每次都重写整份文件：这条路一天也走不了几次，
// 不值得为它引入轮转文件。
function trim(file) {
  try {
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    if (lines.length > MAX_LINES) fs.writeFileSync(file, lines.slice(-MAX_LINES).join('\n') + '\n', 'utf8');
  } catch {}
}

// 从错误文案里把 HTTP 状态码抠出来单独成列——排查时"是不是 429"是第一个要看的。
function statusOf(message) {
  const match = /HTTP (\d{3})|（HTTP (\d{3})）/.exec(String(message || ''));
  return match ? Number(match[1] || match[2]) : null;
}

function recordFailure({ kind, model, error, elapsedMs, canceled }) {
  // 用户自己清空历史、或者关窗口导致的取消，不是失败，不记。
  if (canceled) return null;
  const message = String(error || '').slice(0, MAX_ERROR);
  const entry = {
    at: new Date().toISOString(),
    kind,                                   // 'ocr' | 'proof'
    model: String(model || ''),
    status: statusOf(message),              // 429 / 401 / 500…，取不到就是 null
    elapsedMs: Number(elapsedMs) || 0,
    error: message,
  };
  try {
    const file = failureLogFile();
    fs.appendFileSync(file, JSON.stringify(entry) + '\n', 'utf8');
    trim(file);
  } catch {}
  return entry;
}

// 给设置页/诊断用：最近 N 条 + 按状态码的小计。
function readFailures(limit = 50) {
  try {
    const lines = fs.readFileSync(failureLogFile(), 'utf8').split('\n').filter(Boolean);
    const entries = lines.slice(-limit).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
    const byStatus = {};
    for (const entry of entries) { const key = entry.status || '无状态码'; byStatus[key] = (byStatus[key] || 0) + 1; }
    return { ok: true, total: lines.length, entries: entries.reverse(), byStatus };
  } catch { return { ok: true, total: 0, entries: [], byStatus: {} }; }
}

module.exports = { configureFailureLog, failureLogFile, recordFailure, readFailures, MAX_LINES, MAX_ERROR };
