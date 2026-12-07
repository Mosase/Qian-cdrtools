'use strict';
// 第六轮 Y7：卡死时唯一还在跑的东西。
//
// 主线程被一个同步调用占住时，它自己的 setInterval 是不会 fire 的——所以"主进程卡了多久"
// 只能由**另一条线程**来测。worker_threads 的 worker 有自己的事件循环，主线程卡着它照样
// 跑；主线程每 500ms 往一块 SharedArrayBuffer 里写一个时间戳，这里读。
//
// ⚠️ 这里不能碰任何 Electron API（Electron 主进程的 worker 只有 Node 能力）。只做三件事：
// 读时间戳、写日志、在真的很久没动静时拉起一个**独立进程**弹提示——主进程这时候弹不了框。
const { parentPort, workerData } = require('node:worker_threads');
const { spawn } = require('node:child_process');
const fs = require('node:fs');

const { buffer, base, logFile, pid, logMs, noticeMs, notify: notifyEnabled } = workerData;
const beat = new BigInt64Array(buffer);
// 采样间隔跟着日志阈值走：单测里阈值是几百毫秒，1 秒一采样就测不出来了。
const TICK_MS = Math.max(50, Math.min(1000, Math.round(logMs / 4)));
// 一次停顿只说一次：恢复了（心跳重新跟上）才允许再报。
let logged = false, noticed = false;

// 第七轮 G2：写不进去的时候不能一声不吭。原来这里是 catch{} 全吞——于是"日志里一条
// 记录都没有"有三种互相分不清的成因：跑的是旧构建、worker 没起来、logFile 无效。
// 写失败就从 postMessage 回主线程（主线程还活着的时候至少能进 stderr），并且只报一次，
// 免得每一拍都刷。
let appendFailed = false;
function append(line) {
  try { fs.appendFileSync(logFile, line, 'utf8'); }
  catch (error) {
    if (appendFailed) return;
    appendFailed = true;
    try { parentPort?.postMessage({ type: 'append-failed', file: logFile, error: String(error && error.message || error) }); } catch {}
  }
}

// 第七轮 G2：停顿期间在盘上留一个标记，弹窗脚本按它决定"到底还要不要杀"。
// 原来那个对话框是没有时效的：主线程恢复之后用户才点「是」，杀掉的是一个已经好了的进程。
const stallFlag = logFile + '.stalling-' + pid;
// 第七轮 H5：给**进程外**的看门狗（native/Watchdog.cs）读的心跳。写的是"主线程距上一次
// 心跳过去了多少毫秒"：
//   · 主线程卡住 → 这个文件还在被写，但里面的值越来越大；
//   · 整个进程被挂起 / 机器休眠 → 文件的 mtime 也不再变。
// 两种情况进程外都看得出来，而这正是 worker 线程自己测不到的第二种。
const beatFile = logFile + '.beat-' + pid;
function writeBeat(lateMs) { try { fs.writeFileSync(beatFile, String(Math.max(0, lateMs)), 'utf8'); } catch {} }
function setStallFlag() { try { fs.writeFileSync(stallFlag, String(Date.now()), 'utf8'); } catch {} }
function clearStallFlag() { try { fs.unlinkSync(stallFlag); } catch {} }

// 独立进程弹的提示。主进程被占住时它自己弹不了框，所以这一步必须在进程外完成。
// -EncodedCommand 收的是 UTF-16LE 的 base64，省掉所有引号转义的麻烦。
function notify(lateMs) {
  const seconds = Math.round(lateMs / 1000);
  const flagLiteral = stallFlag.replace(/'/g, "''");
  const script = `
Add-Type -AssemblyName PresentationFramework
$text = "插件后台已经 ${seconds} 秒没有响应。\`n\`n多半是 CDR 正忙（大文件、正在渲染，或者有对话框没关）——这种情况等它忙完就会自己恢复。\`n\`n如果 CDR 本身也点不动、而且一直不恢复，可以点「是」强制结束插件后台：所有功能窗口会关闭，未保存的内容会丢失，下次点工具栏会重新打开。"
$answer = [System.Windows.MessageBox]::Show($text, "千 · 插件无响应", "YesNo", "Warning")
if ($answer -eq "Yes") {
  # 第七轮 G2：点「是」的时候再确认一次它还卡着。看门狗恢复时会删掉这个标记文件——
  # 没有它就说明主线程早就好了，这一刀不能落下去。
  if (Test-Path -LiteralPath '${flagLiteral}') {
    Start-Process -FilePath "taskkill.exe" -ArgumentList "/PID ${pid} /T /F" -WindowStyle Hidden -Wait
  } else {
    [System.Windows.MessageBox]::Show("插件后台已经自己恢复了，没有结束它。", "千 · 插件无响应", "OK", "Information") | Out-Null
  }
}
`;
  try {
    const child = spawn('powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
  } catch (error) { append(new Date().toISOString() + ' | 看门狗弹窗失败 | ' + error.message + '\n'); }
}

// 第七轮 G2：启动痕迹。有了这一行，下一次"日志里什么都没有"就能立刻三分天下：
// 有这行 = 看门狗跑过，那次是真的连它也没能写出来；没有这行 = 要么是旧构建，要么它压根
// 没起来（主线程侧现在会把 worker 的启动失败也记下来）。
append(new Date().toISOString() + ' | 看门狗已启动 | pid=' + pid + ' | 阈值 ' + logMs + 'ms/' + noticeMs + 'ms | 采样 ' + TICK_MS + 'ms\n');
clearStallFlag();
// 第七轮 G3：进程在停顿中被强杀时，它的标记文件没人收。清掉一天前的残留——一天前的
// 一定属于早就死掉的进程，不会误删另一个此刻正卡着的实例的标记（那会让它的弹窗白白
// 放过一次该杀的进程）。
try {
  const nodePath = require('node:path');
  // 这两类文件都是按 pid 命名的：.beat-<pid> 每次启动都会创建，.stalling-<pid> 只在真卡住时
  // 才有。进程被强杀时它们都留在盘上没人收。按"那个 pid 还活着吗"来判断最准——
  // 光靠时间门槛的话，每次启动新增一个、一天之内的都清不掉。
  const dir = nodePath.dirname(logFile), base = nodePath.basename(logFile);
  const prefixes = [base + '.stalling-', base + '.beat-'];
  for (const name of fs.readdirSync(dir)) {
    const prefix = prefixes.find(candidate => name.startsWith(candidate));
    if (!prefix) continue;
    const owner = Number(name.slice(prefix.length));
    if (!Number.isInteger(owner) || owner === pid) continue;    // 解析不出、或者是自己这一份
    // 信号 0 只做存在性检查，不真的发信号。EPERM = 进程在、只是没权限，同样不能删。
    try { process.kill(owner, 0); continue; } catch (error) { if (error && error.code === 'EPERM') continue; }
    try { fs.unlinkSync(nodePath.join(dir, name)); } catch {}
  }
} catch {}
try { parentPort?.postMessage({ type: 'ready' }); } catch {}

const monoMs = () => Number(process.hrtime.bigint() / 1000000n);
let lastWall = Date.now(), lastMono = monoMs(), graceUntil = 0;

setInterval(() => {
  const wall = Date.now(), mono = monoMs();
  const wallDelta = wall - lastWall, monoDelta = mono - lastMono;
  lastWall = wall; lastMono = mono;
  // 第七轮 G2：墙钟比单调钟多走出一大截 = 整台机器睡过去了（休眠 / 新式待机），
  // 不是主线程卡住。原来这里只看墙钟，合盖 25 秒回来就会弹一个"要不要强制结束插件"
  // 的框——而且这也正是那条 75 秒真实记录至今无法排除的一种成因（stall-log.js 的
  // clockSample/clockDelta 一直只接在主线程心跳上，worker 这边没有）。
  if (wallDelta - monoDelta > 1000) {
    append(new Date().toISOString() + ' | 看门狗：检测到系统挂起/休眠（墙钟 ' + wallDelta + 'ms / 单调 ' + monoDelta + 'ms），不计为停顿\n');
    logged = noticed = false;
    clearStallFlag();
    // 醒来之后主线程要过一拍才会重新写心跳，这期间别把它算成卡住。
    graceUntil = wall + Math.max(2 * TICK_MS, 1500);
    writeBeat(0);   // 睡醒了：告诉进程外的看门狗这不是停顿
    return;
  }
  if (wall < graceUntil) return;
  const now = wall - base;
  const last = Number(Atomics.load(beat, 0));
  const late = now - last;
  writeBeat(late);
  if (late < logMs) {
    if (logged) { append(new Date().toISOString() + ' | 看门狗：主线程已恢复\n'); clearStallFlag(); }
    logged = noticed = false;
    return;
  }
  if (!logged) {
    logged = true;
    setStallFlag();
    append(new Date().toISOString() + ' | 看门狗：主线程已经 ' + late + 'ms 没有心跳（这条是 worker 线程写的，主线程当时是停着的）\n');
  }
  if (late >= noticeMs && !noticed) { noticed = true; if (notifyEnabled) notify(late); }
}, TICK_MS);
// 这里**不能** unref 这个定时器：worker 自己的事件循环全靠它撑着，unref 掉 worker 会
// 立刻退出（第一版就是这样，日志一个字都没有）。让主线程那边 worker.unref() 就够了——
// 那才是"别拦着进程退出"该管的地方。
