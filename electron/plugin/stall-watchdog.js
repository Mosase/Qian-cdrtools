'use strict';
// 第六轮 Y7：主线程侧的心跳发送端。真正的判定在 stall-watchdog-worker.js 里——理由见那边
// 的开头：主线程被同步调用占住时，它自己的定时器不会 fire，只有另一条线程能测出来。
const path = require('node:path');

const BEAT_MS = 500;
// 8 秒：正常机器上主线程连续 8 秒不喘气一定是出事了（一次 execute 的等待是异步的，不占
// 线程）。25 秒：到这个份上用户已经在反复点鼠标了，该给一条出路。
const LOG_MS = 8000, NOTICE_MS = 25000;

function startStallWatchdog({ logFile, beatMs = BEAT_MS, logMs = LOG_MS, noticeMs = NOTICE_MS, notify = true, Worker = require('node:worker_threads').Worker, onProblem = null } = {}) {
  const base = Date.now();
  // 第七轮 G2：原来是 Int32Array，存的是 Date.now()-base（毫秒）——跑满 2^31 毫秒
  // （约 24.8 天）就会溢出成负数，之后每一拍算出来的 late 都是天文数字，直接误弹
  // "要不要强制结束插件"的框。BigInt64Array 同样支持 Atomics，把这个上限彻底拿掉。
  const buffer = new SharedArrayBuffer(8);
  const beat = new BigInt64Array(buffer);
  Atomics.store(beat, 0, 0n);
  // 第七轮 G2：worker 起不来、或者它写不进日志，都必须留下痕迹。原来这两条路都是静默的
  // ——"日志里一条记录都没有"于是有三种互相分不清的成因（旧构建 / worker 没起来 /
  // logFile 无效），真出事的时候查不动。
  const report = (line) => {
    const text = new Date().toISOString() + ' | ' + line + '\n';
    try { require('node:fs').appendFileSync(logFile, text, 'utf8'); } catch {}
    try { onProblem?.(line); } catch {}
  };
  const worker = new Worker(path.join(__dirname, 'stall-watchdog-worker.js'), {
    workerData: { buffer, base, logFile, pid: process.pid, logMs, noticeMs, notify },
  });
  let ready = false;
  worker.unref();
  worker.on('message', (message) => {
    if (message?.type === 'ready') { ready = true; return; }
    if (message?.type === 'append-failed') report('看门狗写日志失败（它自己写不进去，这条是主线程写的）| ' + message.file + ' | ' + message.error);
  });
  worker.on('error', (error) => report('看门狗线程出错 | ' + (error && error.message || error)));
  worker.on('exit', (code) => { if (code !== 0) report('看门狗线程退出 | code=' + code); });
  // 起不来的话，2 秒后由主线程记一笔——这条日志本身就是下一次悬案的第一个分叉点。
  const readyTimer = setTimeout(() => { if (!ready) report('看门狗未能在 2 秒内就绪（本次运行没有 worker 侧的停顿取证）'); }, 2000);
  readyTimer.unref?.();
  const timer = setInterval(() => Atomics.store(beat, 0, BigInt(Date.now() - base)), beatMs);
  timer.unref?.();
  return { worker, isReady: () => ready, stop() { clearTimeout(readyTimer); clearInterval(timer); try { worker.terminate(); } catch {} } };
}

// 第七轮 H5：拉起**进程外**的看门狗。它读 worker 写的心跳文件，超时就对主进程抓一份
// minidump——主线程的原生调用栈直接写在里面（卡在 SendMessageW 等谁的窗口、卡在哪个
// NtWriteFile、还是在 V8 里跑正则），而 worker 线程那个和主线程同生共死，整进程被挂起、
// 机器休眠、主进程崩溃这三种它一种都测不到。
// 找不到 exe（开发环境没编译过 native）就安静跳过，不影响任何功能。
function startExternalWatchdog({ logFile, exePath, dumpDir, timeoutMs = 20000, spawn = require('node:child_process').spawn } = {}) {
  try {
    if (!exePath || !require('node:fs').existsSync(exePath)) return null;
    const child = spawn(exePath, [
      '--pid=' + process.pid,
      '--beat=' + logFile + '.beat-' + process.pid,
      '--dump=' + dumpDir,
      '--timeout=' + timeoutMs,
    ], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    return child;
  } catch { return null; }
}

module.exports = { startStallWatchdog, startExternalWatchdog, BEAT_MS, LOG_MS, NOTICE_MS };
