'use strict';
// 第六轮 Y1：停顿取证。原来这套东西整个长在 main.js 里，于是 window-lifecycle.js 和
// dock.js —— 恰恰是最可疑的两个同步阻塞点所在地 —— 想记一笔都没地方记，`markSync()`
// 全项目只包住了一处截图裁剪。真机上那条 75 秒的停顿记录里「最近同步点」是 idle，就是
// 这么来的：框架搭好了，探针一个都没插。
//
// 这里不 require('electron')：Y7 的看门狗跑在 worker_threads 里，那边只有 Node 能力。
const fs = require('node:fs');
const path = require('node:path');

const STALL_LOG_MAX = 512 * 1024;
// 低于这个耗时的同步块不值得记——记了只会把真正的那一条淹掉。
const SLOW_MS = 200;
const SLOW_KEEP = 16;

let resolveDir = null, stallLogPath = null, writing = false;
const queue = [];

// 正在执行的同步块（嵌套时是最内层），以及最近若干个"慢块"。
let current = 'idle', currentAt = 0;
const slow = [];

function configureStallLog(dir) { resolveDir = typeof dir === 'function' ? dir : () => dir; stallLogPath = null; }

function stallLogFile() {
  // 只在第一次建目录（结果缓存在 stallLogPath 里），不是每次写都同步 IO。
  if (stallLogPath) return stallLogPath;
  if (!resolveDir) throw new Error('stall log directory not configured');
  const dir = resolveDir();
  fs.mkdirSync(dir, { recursive: true });
  return (stallLogPath = path.join(dir, 'runtime-stall.log'));
}

function rotateStallLog(file, done) {
  fs.stat(file, (_error, stat) => {
    if (stat && stat.size > STALL_LOG_MAX) fs.rename(file, file + '.1', () => done());
    else done();
  });
}

function flushStallLog() {
  const chunk = queue.splice(0, queue.length).join('');
  if (!chunk) { writing = false; return; }
  let file;
  try { file = stallLogFile(); } catch { writing = false; return; }
  rotateStallLog(file, () => fs.appendFile(file, chunk, () => {
    if (queue.length) flushStallLog(); else writing = false;
  }));
}

function appendStallLog(line) {
  queue.push(line);
  if (writing) return;
  writing = true;
  flushStallLog();
}

// 包住一段"有可能同步卡住"的调用。名字要能直接指认代码位置（'show:group'、
// 'focus:tools' 这种），因为日志里除了这个名字之外没有别的线索。
function markSync(name, fn) {
  const started = Date.now(), parentName = current, parentAt = currentAt;
  current = name; currentAt = started;
  try { return fn(); }
  finally {
    const ms = Date.now() - started;
    current = parentName; currentAt = parentAt;
    if (ms >= SLOW_MS) { slow.push({ name, ms, at: started }); if (slow.length > SLOW_KEEP) slow.shift(); }
  }
}

// 窗口对象上所有"可能被 owner 线程反向阻塞"的方法，一次性包起来。逐个手工插探针会漏
// （第一次跑台架就漏了：28 秒的阻塞没落进任何一个 markSync，因为卡的是没被包住的那个），
// 而这些调用本来就不该在热路径上高频出现，多两次 Date.now() 没有代价。
const WINDOW_METHODS = ['show', 'showInactive', 'hide', 'focus', 'blur', 'restore', 'minimize', 'maximize', 'unmaximize',
  'close', 'destroy', 'setBounds', 'setContentBounds', 'setSize', 'setContentSize', 'setPosition', 'setMinimumSize',
  'setSkipTaskbar', 'setAlwaysOnTop', 'setParentWindow', 'setOpacity', 'setVisibleOnAllWorkspaces', 'moveTop',
  'isVisible', 'isMinimized', 'isFocused', 'getBounds', 'getContentBounds', 'getNativeWindowHandle'];
function traceWindowCalls(target, label, methods = WINDOW_METHODS) {
  if (!target || target.__stallTraced) return target;
  for (const name of methods) {
    const original = target[name];
    if (typeof original !== 'function') continue;
    target[name] = function (...args) { return markSync(name + ':' + label, () => original.apply(this, args)); };
  }
  try { Object.defineProperty(target, '__stallTraced', { value: true, enumerable: false }); } catch {}
  return target;
}

// 心跳采样时的现场：停顿是异步发现的（定时器晚到才知道停过），所以真正有价值的不是
// "此刻在跑什么"（多半已经跑完了），而是"刚刚那一拍里哪几个同步块很慢"。
function syncSnapshot(since) {
  const recent = slow.filter(entry => entry.at + entry.ms >= since).sort((a, b) => b.ms - a.ms).slice(0, 3);
  return {
    current: current === 'idle' && currentAt ? 'idle' : current,
    currentMs: current === 'idle' ? 0 : Date.now() - currentAt,
    slow: recent.map(entry => entry.name + ' ' + entry.ms + 'ms').join('、') || '无',
  };
}

// 墙钟 / 单调时钟 / CPU 时间三件套。只有墙钟差是分不出下面这三种情况的：
//   墙钟 ≈ 单调 ≈ CPU   → 主线程在同步计算/死循环里烧 CPU
//   墙钟 ≈ 单调 ≫ CPU   → 主线程在等（跨线程窗口调用、锁、磁盘）
//   墙钟 ≫ 单调         → 进程/机器被挂起（休眠、S3），不是我们的锅
function clockSample() {
  const cpu = process.cpuUsage();
  return { wall: Date.now(), mono: Number(process.hrtime.bigint() / 1000000n), cpu: (cpu.user + cpu.system) / 1000 };
}

function clockDelta(previous, next) {
  const wall = next.wall - previous.wall, mono = next.mono - previous.mono, cpu = Math.round(next.cpu - previous.cpu);
  const suspended = wall - mono > 1000;
  const busy = !suspended && cpu > mono * 0.6;
  return {
    wall, mono, cpu,
    verdict: suspended ? '进程被挂起' : busy ? '主线程在烧 CPU' : '主线程在等',
    text: '墙钟 ' + wall + 'ms / 单调 ' + mono + 'ms / CPU ' + cpu + 'ms',
  };
}

module.exports = { configureStallLog, stallLogFile, rotateStallLog, appendStallLog, markSync, traceWindowCalls, syncSnapshot, clockSample, clockDelta, STALL_LOG_MAX, SLOW_MS };
