const {
  app,
  BrowserWindow,
  BaseWindow,
  WebContentsView,
  Menu,
  nativeImage,
  ipcMain,
  dialog,
  shell,
  clipboard,
  globalShortcut,
  desktopCapturer,
  screen,
  net,
  safeStorage,
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { calculateDivide, calculateLayout, calculateSum } = require('./calc');
const { ResultStore, policy } = require('./plugin/store');
const { attach } = require('./plugin/controller');
const { normalizeBlocks } = require('./plugin/ocr-layout');
const {attachImageGeneration}=require('./plugin/image-generation');
const {paddleJob,gemini,migrateModels,ocrTimeoutMs}=require('./plugin/vision-api');
const {paddleResult}=require('./plugin/paddle-result');
let imageGeneration;
const {migrateHub,resolveModel,listModels}=require('./plugin/model-hub');
const {attachWindowLifecycle}=require('./plugin/window-lifecycle');
const {createDockManager}=require('./plugin/dock');
// 只用 async 版本：同步版会 spawnSync('powershell.exe')，最长 15 秒卡死主进程。
const {decryptSettingsAsync,encryptSettingsAsync}=require('./plugin/credential-store');
const {proxyFetch,retryingFetch}=require('./plugin/net-fetch');
const {configureFailureLog,failureLogFile,recordFailure,readFailures}=require('./plugin/failure-log');
const {proofPrompt,extractResponseText,parseJsonObject,finalizeProofReview,normalizeProofReview}=require('./plugin/proof-review');
const {titles:featureTitles}=require('./plugin/features');
const {optimizeImage,optimizeOcrImage:optimizeOcrBuffer,imageMime}=require('./plugin/image-input');
const {withTimeout}=require('./plugin/task-timeout');
const {applyProviderChanges,withSettingsLock}=require('./plugin/settings-update');
const {responsesUrl,modelsUrl}=require('./plugin/api-endpoints');
const optimizeOcrImage=buffer=>optimizeOcrBuffer(nativeImage,buffer);
const optimizeProofImage=buffer=>optimizeImage(nativeImage,buffer);
const imageDataUrl=buffer=>`data:${imageMime(buffer)};base64,${buffer.toString('base64')}`;
let settingsCache=null,settingsStamp='',lastSentSettings='';
// 配置文件的"版本号"：只 stat，不读不解析不深拷。轮询用它判断要不要真的去读一次。
function bridgeSettingsStamp(){try{const s=fs.statSync(ensureBridgeConfigPath());return s.mtimeMs+':'+s.size;}catch{return '';}}
const windowKey=(process.argv.find(arg=>arg.startsWith('--window-key='))||'').split('=')[1]||'group';
// Corel-owned windows render through Electron's lifecycle, with software compositing.
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-features','CalculateNativeWinOcclusion');
// 第七轮 E1：把同一 site 的页面合并进同一个渲染进程。
//
// 所有功能窗口加载的是同一个本地 file:// 页面（只靠 panel/tool 参数决定显示哪个面板），
// 属于这个开关最理想的适用场景。台架场景 B 实测（tests/FreezeHarness.cs，9 个功能窗口）：
//
//                     进程数   总内存
//   dock 关 · 基线       13    1225MB
//   dock 关 · 本开关       5     515MB
//   dock 开 · 基线       22    2009MB
//   dock 开 · 本开关       5     520MB     ← 降 74%
//
// 场景 A（属窗激活）和场景 C（拖拽合并）在开启后仍然 PASS；smoke 全套 28 个用例
// 与关闭时逐条一致。
//
// 注意和 Y6 那个开关不是一回事：renderer-process-limit 是"进程总数上限"，Electron 33
// 不认（13 个窗口照样 27 个渲染进程）；这个是"按 site 合并"，走的是 Chromium 的进程
// 模型策略，确实生效。
//
// 代价：合并之后一个渲染进程崩溃会波及所有面板（现在每个 webContents 各自的
// render-process-gone 会分别向 CDR 报故障，用户重开即可）。权衡的另一边是 2GB / 22 个
// 进程本身就是更大的稳定性风险——OOM 比渲染进程崩溃更可能发生。
//
// 逃生口：CDR_TOOLS_PROCESS_PER_SITE=0 可以关掉，不需要重新打包。
// 另：截图遮罩窗口的 webPreferences 与功能窗口不同（nodeIntegration:true），
// Electron 不会把 webPreferences 不兼容的页面并进同一个进程，那一层隔离仍然在。
if(process.env.CDR_TOOLS_PROCESS_PER_SITE!=='0')app.commandLine.appendSwitch('process-per-site');
// 第六轮 Y6：这里试过 app.commandLine.appendSwitch('renderer-process-limit','6')。
// 台架实测**无效**：13 个功能窗口照样起 27 个渲染进程（tests/FreezeHarness.cs 场景 B 会
// 按 --type= 分类打印出来），Electron 33 不认这个开关。所以走的是确定性的那条路——
// 限制同时存活的功能窗口数，见下面的 trimLiveWindows()。
let pluginController, resultStore, cleanupTimer;
// Keyed by feature (e.g. 'ocr', 'proof'), not a single global flag: OCR and 图校 are
// separate feature windows on the same shared backend and must not lock each other out.
const taskBusy = new Map();
const isSmoke = !app.isPackaged && process.argv.includes('--smoke-test');
const hostPid = Number((process.argv.find(arg=>arg.startsWith('--cdr-pid='))||'').split('=')[1]);
const sessionToken = (process.argv.find(arg=>arg.startsWith('--cdr-session='))||'').split('=')[1];
// Isolate appData before deriving any path, including controller/credential legacy paths.
const smokeRealDataRoot = isSmoke ? path.join(app.getPath('appData'),'CDRToolsPlugin') : null;
const smokeDataSnapshot = isSmoke ? require('../tests/data-isolation').snapshot(smokeRealDataRoot) : null;
if(isSmoke)app.setPath('appData',fs.mkdtempSync(path.join(app.getPath('temp'),'cdr-tools-smoke-')));
const pluginDataRoot = path.join(app.getPath('appData'),'CDRToolsPlugin');
if (!isSmoke && (!Number.isInteger(hostPid) || hostPid<=0 || !/^[a-f0-9]{32}$/.test(sessionToken||''))) {
  app.whenReady().then(()=>{dialog.showErrorBox('CDR Tools 插件','这是 CDR 内部插件组件，不能单独运行。请从 CDR 顶部的 CDR Tools 工具栏打开功能；安装/卸载请运行 CDR插件安装器.exe。');app.exit(2);});
} else {
  app.setPath('userData',path.join(pluginDataRoot,'hosts',String(hostPid||'smoke'),windowKey));
}
const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) app.quit();

let mainWindow = null;
let isQuitting = false;
let bridgeConfigPath = '';
// One shared backend hosts every feature surface; each feature is a window in this map.
// entry.win is either a real BrowserWindow (dockEnabled=false, the default — the whole
// pre-P3 path, byte-for-byte) or, when dockEnabled, a thin per-key facade object backed
// by dockManager (see electron/plugin/dock.js's DockManager.facadeFor and its header
// comment for why a facade instead of retrofitting every call site). Either way entry.win
// exposes the same surface the rest of this file already relies on.
const featureWindows = new Map(); // windowKey -> {win, lifecycle, spec, timer, lastState}
let appQuitTimer = null;
// P3: created once at startup if enabled (see app.whenReady() below); null means every
// dock-aware code path below is skipped and behavior is identical to before P3 existed.
let dockManager = null;
// A destroyed real window has no .nativeWindow property (only a dock facade does), so
// this is a no-op there; unwraps a facade to the real BaseWindow it's backed by. Needed
// wherever a window object is handed directly to a raw Electron API that does an
// internal type check instead of duck-typing (dialog.show*Dialog's parent argument) —
// everything else (webContents.send, .hide(), .isDestroyed(), ...) works on the facade
// itself.
const nativeOf = win => win?.nativeWindow ?? win;

const ROOT_DIR = path.resolve(__dirname, '..');
const ICON_PATH = path.join(ROOT_DIR, '1.ico');

function resolveIconPath() {
  const candidates = [
    path.join(process.resourcesPath || '', '1.ico'),
    ICON_PATH,
    path.join(__dirname, 'app.ico'),
  ];
  return candidates.find((candidate) => candidate && fs.existsSync(candidate)) || ICON_PATH;
}

function defaultBridgeSettings() {
  return {
    imagegen:{provider:'OpenAI',apiUrl:'',token:'',model:''},
    gemini:{apiUrl:'https://generativelanguage.googleapis.com/v1beta',token:'',model:'',imageModel:''},
    ocr: {
      hotkey: '·',
      model: 'PaddleOCR-VL-1.6',
      concurrency: 3,
      timeoutSeconds: 60,
      prompt: '',
      models: {
        'PaddleOCR-VL-1.6': {
          apiUrl: 'https://paddleocr.aistudio-app.com/api/v2/ocr/jobs',
          token: '',
        },
        'PP-OCRv6': {
          apiUrl: 'https://paddleocr.aistudio-app.com/api/v2/ocr/jobs',
          token: '',
        },
        OpenAI: {
          apiUrl: '',
          token: '',
          model: 'gpt-5.5',
        },
      },
    },
    // 第四轮 M2：校对方式开关。默认精确模式（本地、不联网、不计费）；AI 模式复用图校
    // 已配置的模型（见 checkAiConfig()），这里的 prompt 是用户在设置页追加的补充要求，
    // timeoutSeconds 钳到 30–600s，本轮设置页暂不暴露 prompt 输入框，字段先留着。
    // 第六轮 W2：ignorePunctuation/ignoreCase 从面板工具条搬进设置，跟着一起持久化
    //（以前每次打开功能窗口都重置回未勾选）。
    check: { mode: 'exact', prompt: '', timeoutSeconds: 120, ignorePunctuation: false, ignoreCase: false },
    proof: {
      prompt: '',
      timeoutSeconds: 90,
      concurrency: 3,
      provider: 'OpenAI',
      hotkey: 'Alt+·',
      ignoreSpaces: true,
      providers: {
        OpenAI: {
          apiUrl: '',
          backupUrl: '',
          token: '',
          model: 'gpt-5.5',
          reviewModel: 'gpt-5.5',
          reasoningEffort: 'medium',
          models: 'gpt-5.5',
        },
        'Codex API': { apiUrl: '', backupUrl: '', token: '', model: 'gpt-5', models: 'gpt-5,gpt-4.1' },
        'DeepSeek API': { apiUrl: '', backupUrl: '', token: '', model: 'deepseek-chat', models: 'deepseek-chat,deepseek-reasoner' },
        'Gemini API': {
          apiUrl: 'https://generativelanguage.googleapis.com/v1beta',
          backupUrl: '',
          token: '',
          model: 'gemini-2.5-pro',
          models: 'gemini-2.5-pro,gemini-2.5-flash',
        },
      },
    },
    general: {
      shortcut:'·', popupTheme:'light', popupColor:'#f1f1f1',
      theme: 'light',
      sound: 'Ding',
      soundVolume: 85,
      showToast: true,
      fontSize: 14,
      fontFamily: 'Microsoft YaHei UI',
      closeToTray: true,
      defaultPlateCount: 33,
      lastPlateCount: 33,
      // P3 scaffolding (docs/development-plan-2026-09-08 §P3): reserved for the future
      // window-docking/combination feature. Not read anywhere yet — main.js still always
      // takes the one-window-per-feature path from docs/development-plan §零 regardless
      // of this value. Defaults false and must stay false until that feature's
      // BaseWindow/WebContentsView compositing has been validated against real CDR and
      // wired in (see electron/plugin/dock.js).
      dockEnabled: false,
      // 第六轮 Y6：同时可见的功能窗口上限（0 = 不限制）。超出时最久没用的那个会被隐藏，
      // 不是关闭——工具栏点一下就回来。见 trimLiveWindows()。
      maxVisibleWindows: 6,
    },

  };
}

function defaultConfig() {
  return {
    theme: 'light',
    selectedTab: 'calc',
    defaultPlateCount: 33,
    lastPlateCount: 33,
    topmost: false,
    closeToTray: true,
    geometry: { width: 350, height: 720 },
    splitRatio: 0.36,
  };
}

function deepMerge(base, patch) {
  const result = { ...base };
  for (const [key, value] of Object.entries(patch || {})) {
    if (value && typeof value === 'object' && !Array.isArray(value) && result[key] && typeof result[key] === 'object') {
      result[key] = deepMerge(result[key], value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

// Feature drafts and window bounds live in per-feature config files; with a shared
// backend every window must read and write its own file.
function configPathFor(key) { return path.join(isSmoke?app.getPath('userData'):path.join(pluginDataRoot,'features',key||windowKey), 'electron-config.json'); }
// 拖动窗口时每 500ms 存一次、打字时每 400ms 存一次，每次写之前都要先把整份配置读出来
// 合并——而配置里带着 draft（页面上每个输入控件的当前值，含长文本），JSON.parse 一次
// 并不便宜。按 mtime+size 缓存：常态下本进程是唯一写者，直接命中；features/<key>/ 下
// 的文件在多个 CDR 实例间共享，别的实例写过时间戳就变了，自然回落到重新读盘再合并。
const configCache = new Map(); // key -> {stamp, value}
// 第七轮 D1：key -> 上一次读是不是"文件存在但没读成"。见 readConfigFor 的 catch。
const configReadFailed = new Map();
function configStamp(file) { const stat = fs.statSync(file); return stat.mtimeMs + ':' + stat.size; }
function readConfigFor(key) {
  const file = configPathFor(key);
  try {
    const stamp = configStamp(file), hit = configCache.get(key);
    if (hit && hit.stamp === stamp) { configReadFailed.delete(key); return { ...defaultConfig(), ...hit.value }; }
    // 第六轮 Y1：缓存没命中就要读盘 + JSON.parse（draft 里带着长文本），装个探针。
    const value = markSync('readConfig:' + key, () => JSON.parse(fs.readFileSync(file, 'utf8')));
    configCache.set(key, { stamp, value });
    configReadFailed.delete(key);
    return { ...defaultConfig(), ...value };
  }
  catch (error) {
    // 第七轮 G3：这里原来是 configCache.delete(key)。读失败时删缓存 = 把"上一次读到的
    // 真实内容"也一起扔了，于是 writeConfigFor 跳过写时只能返回 defaultConfig()，
    // 渲染进程拿回去就当成了当前配置。留着它：缓存本来就按 mtime+size 比对，
    // 文件真变了下次自然会重读。
    // 第七轮 D1：读失败分两种，处理方式相反 ——
    //  · JSON 坏了（SyntaxError）：文件内容本来就已经没救了，让后续的写覆盖它才是恢复；
    //  · IO 错误（被占用、权限、瞬时错误）：文件多半是好的，只是这一刻读不到。这时候
    //    拿 defaultConfig() 去覆盖，等于把用户的窗口位置和 draft 里的长文本一起抹掉。
    // 而 writeConfigFor 正挂在拖动窗口每 500ms 一次的保存热路径上，抹掉是实打实的。
    // 桥接设置那边一直有 bridgeReadFailed 挡着这件事，功能配置这边一直没有。
    const missing = error.code === 'ENOENT' && !fs.existsSync(file);
    configReadFailed.set(key, !missing && !(error instanceof SyntaxError));
    return defaultConfig();
  }
}
function writeConfigFor(key, nextConfig) {
  const current = readConfigFor(key);
  // 上面这次读失败在了"文件存在但读不出来"上：跳过本次写，把现有内容留在盘上。
  // 下一次保存（拖动中每 500ms 就有一次）会重试，瞬时错误自己就过去了。
  // 返回上一次读成功的那份（缓存里还留着），而不是 defaultConfig()——调用方（渲染进程的
  // config:write）会把返回值当成"现在的配置"用。
  if (configReadFailed.get(key)) { const cached = configCache.get(key); return cached ? { ...defaultConfig(), ...cached.value } : current; }
  const merged = { ...current, ...nextConfig };
  const target = configPathFor(key);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  // P4-2(d)-2: move/resize saves land here every 500ms while dragging; a bare
  // writeFileSync can be interrupted (crash, forced quit) mid-write and leave a
  // truncated/corrupt JSON file that readConfigFor then silently falls back from.
  // Write to a per-process temp file and rename, which is atomic on the same volume.
  const temp = target + '.' + process.pid + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(merged, null, 2), 'utf8');
  fs.renameSync(temp, target);
  // 刚写完的内容就是缓存里该有的那份，顺手记上，下一次写之前的读直接命中。
  try { configCache.set(key, { stamp: configStamp(target), value: merged }); } catch { configCache.delete(key); }
  return merged;
}

function ensureBridgeConfigPath() {
  if (!bridgeConfigPath) bridgeConfigPath = path.join(isSmoke?app.getPath('userData'):pluginDataRoot, 'electron_bridge_config.json');
  return bridgeConfigPath;
}

// P3: whether to build dock-enabled (BaseWindow+WebContentsView) windows for this whole
// run — decided once at startup, before the first createWindow() call, so it can't
// change mid-session. Deliberately bypasses readBridgeSettings()/decryptSettings(): this
// flag is a plain boolean that was never encrypted, and going through the full settings
// read here would mean either the allowColdDefault path (which returns defaults
// synchronously and decrypts in the background — too late, createWindow() already needs
// an answer) or the synchronous DPAPI path P0-4/P4-2 spent effort keeping off the
// startup critical path. A raw, undecrypted JSON read of just this one field avoids both.
function dockEnabledAtStartup(){
  if(process.env.CDR_TOOLS_TEST_DOCK_ENABLED==='1')return true;
  if(process.env.CDR_TOOLS_TEST_DOCK_ENABLED==='0')return false;
  try{return !!JSON.parse(fs.readFileSync(ensureBridgeConfigPath(),'utf8')).general?.dockEnabled;}catch{return false;}
}



function migrateBridgeSettings(settings) {
  const migrated = migrateModels(settings || defaultBridgeSettings());
  if (migrated.ocr?.hotkey === '`') migrated.ocr.hotkey = '·';
  // Paddle 免费队列高峰常排队 30-90 秒：历代默认值(30/60)与无效值(≤5s，OCR 物理做不完)一律升到 120，
  // 用户自设的其他有效值保留。运行边界与渲染端一致：10-600s。
  if (!migrated.ocr.timeoutSeconds || Number(migrated.ocr.timeoutSeconds) <= 5 || [30, 60].includes(Number(migrated.ocr.timeoutSeconds))) {
    migrated.ocr.timeoutSeconds = 120;
  }
  if (!migrated.ocr.models?.OpenAI) {
    migrated.ocr.models = {
      ...(migrated.ocr.models || {}),
      OpenAI: defaultBridgeSettings().ocr.models.OpenAI,
    };
  }
  const proofOpenAI = migrated.proof?.providers?.OpenAI || {};
  const ocrOpenAI = migrated.ocr?.models?.OpenAI || {};
  const mergedOpenAI = {
    ...proofOpenAI,
    ...ocrOpenAI,
    apiUrl: ocrOpenAI.apiUrl || proofOpenAI.apiUrl || defaultBridgeSettings().ocr.models.OpenAI.apiUrl,
    token: ocrOpenAI.token || proofOpenAI.token || '',
    model: ocrOpenAI.model || proofOpenAI.model || proofOpenAI.reviewModel || 'gpt-5.5',
    models: ocrOpenAI.models || proofOpenAI.models || ocrOpenAI.model || proofOpenAI.model || 'gpt-5.5',
    reasoningEffort: ocrOpenAI.reasoningEffort || proofOpenAI.reasoningEffort || 'medium',
  };
  migrated.ocr.models.OpenAI = mergedOpenAI;
  if (migrated.proof && migrated.proof.provider === 'Codex API') migrated.proof.provider = 'OpenAI';
  if (!migrated.proof?.providers?.OpenAI) {
    migrated.proof.providers = {
      OpenAI: defaultBridgeSettings().proof.providers.OpenAI,
      ...(migrated.proof?.providers || {}),
    };
  }
  migrated.proof.providers.OpenAI = {
    ...(migrated.proof.providers.OpenAI || {}),
    apiUrl: mergedOpenAI.apiUrl,
    token: mergedOpenAI.token,
    model: mergedOpenAI.model,
    reviewModel: migrated.proof.providers.OpenAI?.reviewModel || mergedOpenAI.model,
    reasoningEffort: mergedOpenAI.reasoningEffort,
    models: mergedOpenAI.models,
  };
  if (['Alt+P', 'ctrl+alt+p', 'Ctrl+Alt+P'].includes(migrated.proof?.hotkey)) {
    migrated.proof.hotkey = 'Alt+·';
  }
  if (migrated.general && (!Number.isFinite(Number(migrated.general.fontSize)) || Number(migrated.general.fontSize) === 13)) {
    migrated.general.fontSize = 14;
  }
  if (migrated.general && !Number.isFinite(Number(migrated.general.soundVolume))) migrated.general.soundVolume = 85;
  if (migrated.general && Number(migrated.general.soundVolume) > 0 && Number(migrated.general.soundVolume) <= 1) {
    migrated.general.soundVolume = Math.round(Number(migrated.general.soundVolume) * 100);
  }

  return migrated;
}

// 第六轮 V0：主进程停顿日志。原来的判据写错了——gap 是两次 tick 的间隔，设计上就是
// 5000ms，`gap>3000` 恒成立，于是每 5 秒无条件写一条：真机上两天刷出 15688 行 / 1.3MB，
// 其中 15554 行是噪音。而且它用的是同步 mkdirSync+appendFileSync，主进程上的同步磁盘写
// 本身就是一次卡顿源（它在制造它自己要记录的东西）。现在：只记"这一拍比预定时间晚了
// LATE_MS 以上"，异步写，超过 STALL_LOG_MAX 轮转，并把当时的现场一起记下来——只知道
// "停了多久"是查不出谁停的。
// 第六轮 Y1：整套挪进 electron/plugin/stall-log.js。原因是 window-lifecycle.js 和
// dock.js（最可疑的两个同步阻塞点）在 main.js 外面，够不着这些函数，于是探针一个都没插。
const {configureStallLog,stallLogFile,rotateStallLog,appendStallLog,markSync,traceWindowCalls,syncSnapshot,clockSample,clockDelta}=require('./plugin/stall-log');
const {startStallWatchdog,startExternalWatchdog}=require('./plugin/stall-watchdog');
configureStallLog(()=>path.join(app.getPath('appData'),'CDRToolsPlugin'));
// 第七轮 H1：失败取证和停顿取证放同一个目录，诊断包一并带走。
configureFailureLog(()=>path.join(app.getPath('appData'),'CDRToolsPlugin'));

// 共享后端是一个进程托着所有功能窗口。Node 20 起，没人接住的异常和 Promise 拒绝默认
// 都会直接终止进程——用户看到的是"所有插件窗口一起消失，工具栏点了没反应"，而起因
// 可能只是某一次截图/某一个窗口回调里的小错。这里兜住并写进 runtime-stall.log，让单次
// 操作的失败只毁掉那一次操作。冒烟测试里不装：那里必须让失败大声暴露出来。
if(!isSmoke){
  const logCrash=(kind,error)=>{
    // JSON.stringify 把多行堆栈压成一行并转义引号，日志一条就是一行，好 grep。
    const detail=JSON.stringify(String((error&&error.stack)||error||'').slice(0,2000));
    try{appendStallLog(new Date().toISOString()+' | '+kind+' | '+detail+'\n');}catch{}
    try{console.error('['+kind+']',error);}catch{}
  };
  process.on('uncaughtException',error=>logCrash('未捕获异常',error));
  process.on('unhandledRejection',reason=>logCrash('未处理的 Promise 拒绝',reason));
}

let bridgeReadFailed=false;
// 还有 token 没解开（解密失败或还没解）。原来这个闭包在下面重复写了两遍。
function hasEncryptedToken(value){
  return Object.entries(value||{}).some(([key,item])=>
    key==='token'&&typeof item==='string'&&/^(?:win-dpapi|dpapi):/.test(item)
    ||item&&typeof item==='object'&&hasEncryptedToken(item));
}
// 第六轮 V1：配置正在后台解密、而且还没有任何缓存可用。此时 resolveModel 只会看到
// 默认值（token 为空），抛出来的是"请先填写 API Key"——会让用户以为配置丢了。
let settingsPending=false,settingsLoading=null;
function assertSettingsReady(){
  if(settingsPending&&!settingsCache)throw Error('配置正在读取中，请稍等一两秒后重试');
}
// 后台读 + 异步解密，完成后落缓存并广播一次 plugin:settings。同一时刻只允许一个在跑，
// 否则连开多个窗口会并发拉起一堆 PowerShell。
function scheduleSettingsRead(filePath,stamp){
  if(settingsLoading)return;
  let raw=null;
  try{raw=JSON.parse(fs.readFileSync(filePath,'utf8'));}catch{return;}
  settingsPending=true;
  settingsLoading=decryptSettingsAsync(raw,{safeStorage,root:pluginDataRoot}).then(decrypted=>{
    // 解密失败时保留密文的既有语义不变：这里直接放弃本次刷新，绝不用半解密的结果落缓存。
    if(hasEncryptedToken(decrypted))return;
    settingsCache=migrateHub(migrateBridgeSettings(deepMerge(defaultBridgeSettings(), decrypted)));settingsStamp=stamp;bridgeReadFailed=false;
    const evicted=resultStore?.configure(settingsCache.retention)||[];
    if(evicted.length)sendToAllWindows('data:evicted',evicted);
    if(settingsStamp!==lastSentSettings){lastSentSettings=settingsStamp;sendToAllWindows('plugin:settings',structuredClone(settingsCache));}
  }).catch(()=>{}).finally(()=>{settingsPending=false;settingsLoading=null;});
}
// 第六轮 V1：写路径专用的异步读。writeBridgeSettings 本来就在 withSettingsLock 的 async
// 回调里，没有任何理由用同步 DPAPI。语义与旧的 {strict:true,fresh:true} 完全一致：读失败
// 或解密失败一律抛错，绝不把默认值当成"当前配置"交出去——那会让紧接着的 deepMerge 用默认
// 值覆盖掉用户已经配好的接口。
async function readBridgeSettingsFresh(){
  const filePath=ensureBridgeConfigPath();
  let stat,raw;
  try{stat=fs.statSync(filePath);raw=JSON.parse(fs.readFileSync(filePath,'utf8'));}
  catch(error){
    bridgeReadFailed=error.code!=='ENOENT'||fs.existsSync(filePath);
    settingsCache=null;settingsStamp='';
    if(bridgeReadFailed)throw Error('配置文件暂时无法读取或解密，已阻止保存并保留原文件；请稍后重试');
    return migrateHub(defaultBridgeSettings());
  }
  try{
    await decryptSettingsAsync(raw,{safeStorage,root:pluginDataRoot});
    if(hasEncryptedToken(raw))throw Error('密钥解密失败');
  }catch{
    bridgeReadFailed=true;settingsCache=null;settingsStamp='';
    throw Error('配置文件暂时无法读取或解密，已阻止保存并保留原文件；请稍后重试');
  }
  const next=migrateHub(migrateBridgeSettings(deepMerge(defaultBridgeSettings(), raw)));
  settingsCache=structuredClone(next);settingsStamp=stat.mtimeMs+':'+stat.size;bridgeReadFailed=false;
  return next;
}
// 第六轮 V1：同步解密会走 credential-store 的 spawnSync('powershell.exe')，最长 15 秒
// 卡死主进程；而这个函数挂在窗口激活、bridge:settingsGet 等热路径上（真机日志里那次
// 86 秒的主进程停顿就是这么来的：在途工作请求=0，卡的是它自己）。所以它一律：先把手上
// 能给的（上次缓存，没有就默认值）返回，解密放后台，好了再广播一次 plugin:settings。
// 只有写路径（readBridgeSettingsFresh）才需要"读到就是最新的"，它走 async 版本。
// 2026-09-10：原来还留着 strict/fresh/allowSyncDecrypt 三个开关和一整条同步解密分支，
// 但全仓库没有任何调用点传过参数——那条分支（连同它里面的 spawnSync）永远走不到。
// 删掉之后这个函数就是它实际的样子：读缓存、必要时排一次后台刷新。
function readBridgeSettings() {
  try {
    const filePath=ensureBridgeConfigPath();
    const stat=fs.statSync(filePath),stamp=stat.mtimeMs+':'+stat.size;
    if(settingsCache&&stamp===settingsStamp){bridgeReadFailed=false;return structuredClone(settingsCache);}
    scheduleSettingsRead(filePath,stamp);
    bridgeReadFailed=false;
    return settingsCache?structuredClone(settingsCache):migrateHub(defaultBridgeSettings());
  } catch (error) {
    // A failed read of an EXISTING file must never feed a subsequent save: merging
    // defaults over a broken read is how stored APIs get wiped. A missing file is a
    // normal first run and may be written.
    bridgeReadFailed=error.code!=='ENOENT'||fs.existsSync(ensureBridgeConfigPath());
    settingsCache=null;settingsStamp='';
    return migrateHub(defaultBridgeSettings());
  }
}

async function writeBridgeSettings(nextSettings, providerChanges) {
  const file=ensureBridgeConfigPath();
  fs.mkdirSync(path.dirname(file),{recursive:true});
  // Best-effort warm-up: if the file still holds a pre-DPAPI legacy token, decrypt it
  // asynchronously first so the synchronous re-read just below hits credential-store's
  // cache instead of falling through to oldKeys()'s synchronous profile directory scan.
  // Failures here are fine — the synchronous read after this still does its own,
  // authoritative error handling.
  try{await decryptSettingsAsync(JSON.parse(fs.readFileSync(file,'utf8')),{safeStorage,root:pluginDataRoot});}catch{}
  const merged=await withSettingsLock(file,async()=>{
    // 第六轮 V1：这里原来是同步读 + 同步 DPAPI 解密（最长 15s 卡主进程）。改成 async 版本，
    // 语义不变：读不出来/解不开就抛错，绝不拿默认值去 deepMerge。
    const current=await readBridgeSettingsFresh();
    const patch=structuredClone(nextSettings||{});
    if(providerChanges)patch.modelHub={...(patch.modelHub||{}),providers:applyProviderChanges(current,providerChanges)};
    const next=deepMerge(current,patch);
    if(providerChanges)for(const [feature,selected] of Object.entries(next.modelHub.selections||{})){const provider=next.modelHub.providers.find(p=>p.id===selected?.providerId);if(!provider||provider.hiddenModels?.includes(selected.model))next.modelHub.selections[feature]={providerId:'',model:''};}
    const stored=structuredClone(next);await encryptSettingsAsync(stored);
    const temp=file+'.'+process.pid+'.tmp';
    try {fs.writeFileSync(temp,JSON.stringify(stored,null,2),'utf8');fs.renameSync(temp,file);}
    finally {if(fs.existsSync(temp))fs.unlinkSync(temp);}
    const stat=fs.statSync(file);settingsCache=structuredClone(next);settingsStamp=stat.mtimeMs+':'+stat.size;
    return next;
  });
  const evicted=resultStore?.configure(merged.retention)||[];
  if(evicted.length)sendToAllWindows('data:evicted',evicted);
  registerSnipHotkey(merged);registerToolHotkeys(merged);
  sendToAllWindows('plugin:settings',merged);
  return merged;
}

// Shared by both the docked and non-docked construction paths: everything that only
// touches a key's own content webContents (never the container/window itself), so it
// doesn't need to know or care which path created it.
function wireContentWebContents(webContents,key){
  webContents.on('render-process-gone',()=>pluginController?.host.request({command:'pluginFault',error:'功能页面进程已退出，正在恢复；也可以关闭并重新打开此功能。'},key).catch(()=>{}));
  webContents.on('did-fail-load',(_e,code,description)=>pluginController?.host.request({command:'pluginFault',error:'功能页面加载失败：'+code+' '+description},key).catch(()=>{}));
  webContents.on('context-menu',(_e,params)=>{if(params.isEditable)Menu.buildFromTemplate([{role:'undo'},{role:'redo'},{type:'separator'},{role:'cut'},{role:'copy'},{role:'paste'},{role:'selectAll'}]).popup();});
}
// N4: "打开就是组合框" — persists which keys were last combined together so that closing
// every window in a group and reopening one from the CDR toolbar re-combines it with
// whichever of its old groupmates is open again. Deliberately a plain JSON file of its
// own rather than electron_bridge_config.json (that one has a cross-process lock and an
// encryption round trip built around settings, overkill for this little bookkeeping) and
// deliberately NOT inside dock.js — DockManager stays free of filesystem access; it only
// reports membership changes via the onGroupsChanged deps callback below.
function dockGroupsPath(){return path.join(pluginDataRoot,'dock-groups.json');}
let dockGroupsSnapshot=null; // [[key,...],...] — lazily loaded, kept in sync by saveDockGroupsSnapshot
function loadDockGroupsSnapshot(){
  if(dockGroupsSnapshot)return dockGroupsSnapshot;
  try{
    const data=JSON.parse(fs.readFileSync(dockGroupsPath(),'utf8'));
    const groups=Array.isArray(data?.groups)?data.groups:[];
    // Never trust an arbitrary string from this file as a live feature key — filter
    // through the same whitelist createWindow()/featureTitles use.
    dockGroupsSnapshot=groups
      .map(g=>Array.isArray(g)?g.filter(k=>typeof k==='string'&&Object.prototype.hasOwnProperty.call(featureTitles,k)):[])
      .filter(g=>g.length>0);
  }catch{dockGroupsSnapshot=[];} // missing/corrupt file → behave as if nothing was ever combined
  return dockGroupsSnapshot;
}
let dockGroupsSaveTimer=null;
function saveDockGroupsSnapshot(snapshot){
  dockGroupsSnapshot=snapshot.filter(g=>g.length>0);
  if(dockGroupsSaveTimer)clearTimeout(dockGroupsSaveTimer);
  dockGroupsSaveTimer=setTimeout(()=>{
    dockGroupsSaveTimer=null;
    try{
      const target=dockGroupsPath();
      fs.mkdirSync(path.dirname(target),{recursive:true});
      // Same atomic write pattern as writeConfigFor(): temp file + rename, so a crash
      // mid-write never leaves a truncated/corrupt dock-groups.json behind.
      const temp=target+'.'+process.pid+'.tmp';
      fs.writeFileSync(temp,JSON.stringify({groups:dockGroupsSnapshot}),'utf8');
      fs.renameSync(temp,target);
    }catch{}
  },250);
  dockGroupsSaveTimer.unref?.();
}
// Which currently-open key (if any) `key` was last seen combined with, for
// createDockedWindow to merge back into. Returns null on "nothing to do" — no snapshot,
// key wasn't in any remembered group, or every remembered groupmate is closed right now.
function rememberedPartnerFor(key){
  if(!dockManager)return null;
  const group=loadDockGroupsSnapshot().find(g=>g.includes(key));
  if(!group)return null;
  return group.find(k=>k!==key&&dockManager.hasKey(k))||null;
}
// P3: every dock-enabled feature window (solo included — P3-2's "same code path") goes
// through DockManager.createSolo instead of `new BrowserWindow`. See dock.js's
// DockManager header for the facade this produces and why focus/hidden/closed semantics
// are wired via explicit `callbacks` here rather than generic window events.
async function createDockedWindow(spec,key,config,title){
  const hidden=()=>{pluginController?.host.cancelWindow(key);const state=pluginController?.stateFor(key);if(state)state.preview=null;pluginController?.host.request({command:'pluginHidden'},key).catch(()=>{});};
  // 第六轮 V2：这里原来还顺手读一次设置来检测变更。设置变更由 hostStateTick 的 mtime
  // 比对负责（500–2000ms 一次，足够），放在"窗口刚被点亮"这个最敏感的时刻做一次可能
  // 读盘+解密的操作没有道理。
  const onActivate=()=>{mainWindow=entry.win;entry.lastShownAt=Date.now();pluginController.host.windowKey=key;pluginController?.host.request({command:'pluginActivate'},key).catch(()=>{});wakePolling();};
  const {facade,ready,content}=dockManager.createSolo(key,{
    panel:spec?.panel||'tools',tool:spec?.tool||'group',title,
    bounds:restoreWindowBounds(migrateLayoutDefaults(key,config.windowBounds),key),
    webPreferences:{backgroundThrottling:false,offscreen:isSmoke,zoom:Math.max(.6,Math.min(1.8,Number(config.zoom)||1))},
    callbacks:{onActivate,onHidden:hidden},
  });
  const lifecycle={reveal:()=>dockManager.showKey(key,{focus:true}),hide:()=>{save();dockManager.hideKey(key);}};
  const entry={win:facade,lifecycle,spec:{panel:spec?.panel||'tools',tool:spec?.tool||'group',windowKey:key,revision:spec?.revision},timer:null,lastState:'',lastShownAt:Date.now()};
  const save=()=>saveWindowStateFor(key);
  featureWindows.set(key,entry);
  wireContentWebContents(content.webContents,key);
  content.webContents.on('zoom-changed',(_e,direction)=>{content.webContents.setZoomFactor(Math.max(.6,Math.min(1.8,content.webContents.getZoomFactor()+(direction==='in'?.1:-.1))));saveWindowStateFor(key);});
  content.webContents.on('before-input-event',(event,input)=>{if(input.type==='keyDown'&&input.control&&['+','=','-','0'].includes(input.key)){event.preventDefault();const zoom=input.key==='0'?1:content.webContents.getZoomFactor()+(input.key==='-'?-.1:.1);content.webContents.setZoomFactor(Math.max(.6,Math.min(1.8,zoom)));saveWindowStateFor(key);}});
  const stuckLoad=process.env.CDR_TOOLS_TEST_STUCK_WINDOW&&process.env.CDR_TOOLS_TEST_STUCK_WINDOW===key;
  entry.ready=withTimeout(15000,()=>stuckLoad?new Promise(()=>{}):ready,'功能页面加载超时');
  try{await entry.ready;}
  catch(error){try{facade.destroy();}catch{}featureWindows.delete(key);throw error;}
  // N4: only after `ready` — mergeInto() calls container.show(), and showing before the
  // page finished loading flashes an empty/black frame first.
  try{const partner=rememberedPartnerFor(key);if(partner)dockManager.mergeInto(partner,key);}catch{}
  mainWindow=mainWindow||facade;
  return entry;
}
async function createWindow(spec) {
  // spec: {panel, tool, windowKey, revision}. One shared backend process; every
  // feature surface is its own window (BrowserWindow, or — dockEnabled — a dock
  // container) registered under windowKey.
  const key=spec?.windowKey||windowKey;
  if (featureWindows.has(key)) {
    const entry=featureWindows.get(key);
    if(entry.ready)await entry.ready;
    return entry;
  }
  const config = readConfigFor(key);
  const title = featureTitles[spec?.panel==='tools'?spec.tool:spec?.panel]||'功能';
  if (dockManager) return createDockedWindow(spec,key,config,title);
  const win = new BrowserWindow({
    ...restoreWindowBounds(migrateLayoutDefaults(key,config.windowBounds),key),
    minWidth:240,minHeight:180,
    title: '千 · '+title,
    icon: resolveIconPath(),
    // Constant dark backdrop: a theme-dependent light color flashes white inside the
    // dark CDR host while the page and its theme are still loading.
    backgroundColor: '#282828',
    menu: null,
    show: false,
    frame: true,
    skipTaskbar: true,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      offscreen: isSmoke,
    },
  });
  traceWindowCalls(win,key);   // 第六轮 Y1：见 stall-log.js 的 traceWindowCalls
  const save=()=>saveWindowStateFor(key);
  const lifecycle=attachWindowLifecycle(win,{key,save,beforeReveal:()=>expandCollapsedBar(key),hostResponsive:()=>!!pluginController?.host.responsive(),requestHostFocus:()=>pluginController?.host.request({command:'pluginFocus'},key),hidden:()=>{pluginController?.host.cancelWindow(key);const state=pluginController?.stateFor(key);if(state)state.preview=null;pluginController?.host.request({command:'pluginHidden'},key).catch(()=>{});},onRecycle:()=>retireFeatureWindow(key),onWake:wakePolling});
  const entry={win,lifecycle,spec:{panel:spec?.panel||'tools',tool:spec?.tool||'group',windowKey:key,revision:spec?.revision},timer:null,lastState:'',lastShownAt:Date.now()};
  featureWindows.set(key,entry);
  win.setMenu(null);
  win.setMenuBarVisibility(false);
  win.setAlwaysOnTop(false);
  win.webContents.setZoomFactor(Math.max(.6,Math.min(1.8,Number(config.zoom)||1)));
  win.on('move',()=>{
    // 第六轮 AA6：收起状态下用户自己把它拖走了 = 别再跟他抢位置；重排自己触发的 move 不算。
    if(!restackingBars&&collapsedBars.has(key)){const state=collapsedBars.get(key);if(state)state.floating=true;}
    scheduleWindowSaveFor(key);
  });
  win.on('resize',()=>scheduleWindowSaveFor(key));
  // 第六轮 AA5：系统最小化 → 收起成只剩标题栏、吸附左下角；再点一次还原。属窗
  // + skipTaskbar 的窗口真的 minimize 之后是找不回来的（没有任务栏按钮）。
  win.on('minimize',event=>{
    event.preventDefault?.();
    setImmediate(()=>{
      if(win.isDestroyed())return;
      if(win.isMinimized())win.restore();
      toggleFeatureCollapse(key);
    });
  });
  // 第六轮 V2：同 createDockedWindow 的 onActivate——设置变更交给 hostStateTick 的 mtime 比对。
  win.on('focus',()=>{mainWindow=win;entry.lastShownAt=Date.now();pluginController.host.windowKey=key;pluginController?.host.request({command:'pluginActivate'},key).catch(()=>{});wakePolling();});
  win.webContents.on('zoom-changed',(_e,direction)=>{win.webContents.setZoomFactor(Math.max(.6,Math.min(1.8,win.webContents.getZoomFactor()+(direction==='in'?.1:-.1))));saveWindowStateFor(key);});
  win.webContents.on('before-input-event',(event,input)=>{if(input.type==='keyDown'&&input.control&&['+','=','-','0'].includes(input.key)){event.preventDefault();const zoom=input.key==='0'?1:win.webContents.getZoomFactor()+(input.key==='-'?-.1:.1);win.webContents.setZoomFactor(Math.max(.6,Math.min(1.8,zoom)));saveWindowStateFor(key);}});
  win.webContents.on('context-menu',(_e,params)=>{if(params.isEditable)Menu.buildFromTemplate([{role:'undo'},{role:'redo'},{type:'separator'},{role:'cut'},{role:'copy'},{role:'paste'},{role:'selectAll'}]).popup({window:win});});
  win.webContents.on('render-process-gone',()=>pluginController?.host.request({command:'pluginFault',error:'功能页面进程已退出，正在恢复；也可以关闭并重新打开此功能。'},key).catch(()=>{}));
  win.webContents.on('did-fail-load',(_e,code,description)=>pluginController?.host.request({command:'pluginFault',error:'功能页面加载失败：'+code+' '+description},key).catch(()=>{}));
  win.on('closed',()=>{if(collapsedBars.delete(key))restackCollapsedBars();pluginController?.host.cancelWindow(key);clearTimeout(entry.timer);taskBusy.delete(key);if(featureWindows.get(key)?.win===win)featureWindows.delete(key);if(mainWindow===win)mainWindow=[...featureWindows.values()].at(-1)?.win||null;scheduleAppQuitWhenEmpty();});
  // Test-only hook (tests/multiwindow.harness.js): simulate a renderer whose loadFile
  // never resolves, so the P0-1 timeout/spawn-loop fix can be exercised end to end.
  const stuckLoad=process.env.CDR_TOOLS_TEST_STUCK_WINDOW&&process.env.CDR_TOOLS_TEST_STUCK_WINDOW===key;
  entry.ready=withTimeout(15000,()=>stuckLoad?new Promise(()=>{}):win.loadFile(path.join(__dirname, 'renderer', 'index.html')),'功能页面加载超时');
  try{await entry.ready;}
  catch(error){try{win.destroy();}catch{}featureWindows.delete(key);throw error;}
  win.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      lifecycle.hide();
      win.setSkipTaskbar(true);
    }
  });
  mainWindow=mainWindow||win;
  return entry;
}
// P3: neither of these needed a dock-aware rewrite. featureWindows already has exactly
// one entry per feature key regardless of docking, and a dock-enabled key's entry.win is
// a facade whose .webContents getter already resolves to that key's own content
// WebContentsView (see dock.js's DockManager.facadeFor) — never the shared chrome view,
// which isn't a member of featureWindows at all and is routed separately via
// dockManager.groupIdForChromeWebContentsId() in the dock:* IPC handlers below.
// 组合模式下 entry.win 是 dock 的门面：容器还活着、成员的 webContents 却可能已经没了
// （拆分/回收的一瞬间）。广播是"顺带通知"，一个窗口发不出去绝不能连累其余窗口，更不能
// 把异常抛到没有 try 的调用点上（那在 Node 20 里是直接带走整个共享后端）。
function sendToAllWindows(channel,payload){
  for(const {win} of featureWindows.values()){
    try{
      if(win.isDestroyed())continue;
      const contents=win.webContents;
      if(!contents||contents.isDestroyed())continue;
      contents.send(channel,payload);
    }catch{}
  }
}
function keyForEvent(event){for(const [key,{win}] of featureWindows)if(!win.isDestroyed()&&win.webContents===event.sender)return key;return windowKey;}
function retireFeatureWindow(key,{force=false}={}){
  // Keep one message pump available for toolbar opens, even when every panel is hidden.
  // 第五轮 R3：唯一一个窗口如果压根没注册成功，留着它也泵不动任何东西，force 直接回收。
  if(!force&&featureWindows.size===1)return;
  // Notify the host BEFORE destroying: after the HWND is gone it must drop the view
  // entry, or reopening that feature would PostMessage a dead handle forever.
  const state=pluginController?.stateFor(key);
  if(state){state.records={};state.preview=null;}
  const entry=featureWindows.get(key);
  let handle=null;
  try{handle=entry&&!entry.win.isDestroyed()?entry.win.getNativeWindowHandle():null;}catch{}
  const handleStr=handle?(handle.length===8?handle.readBigUInt64LE():BigInt(handle.readUInt32LE())).toString():'';
  // Must not be dropped silently: if CDR is busy past the stateQueue's 10s expiry, this
  // request rejects and Views[key] keeps a stale HWND forever. Queue it for the next
  // hostStateTick to retry until it lands.
  pluginController?.host.request({command:'pluginClosed',handle:handleStr},key).catch(()=>{orphanRetry.set(key,handleStr);});
  // For the non-docked path, entry.win.destroy() below fires the real window's native
  // 'closed' event, whose handler (createWindow) does these same two calls — redundant
  // but harmless there. A dock-enabled key's facade.destroy() routes to
  // dockManager.destroyKey(), which has no equivalent 'closed' callback into this file
  // (see dock.js's DockManager header on why focus/closed/close are wired explicitly
  // rather than through generic event forwarding), so this must not rely on that side
  // effect happening — do it directly instead, for both paths.
  pluginController?.host.cancelWindow(key);
  taskBusy.delete(key);
  const wasMainWindow=mainWindow===entry?.win;
  try{entry?.win.destroy();}catch{}
  featureWindows.delete(key);
  if(wasMainWindow)mainWindow=[...featureWindows.values()].at(-1)?.win||null;
  if(pluginController?.host.windowKey===key){const next=[...featureWindows.keys()].at(-1);if(next)pluginController.host.windowKey=next;}
  scheduleAppQuitWhenEmpty();
}
function scheduleAppQuitWhenEmpty(){
  clearTimeout(appQuitTimer);
  if(featureWindows.size===0&&!isSmoke&&!isQuitting){
    // Keep the shared backend warm briefly; the CDR host or a toolbar click can
    // reopen any feature instantly. Idle past that, exit to free memory.
    appQuitTimer=setTimeout(()=>{if(featureWindows.size===0&&!isQuitting)app.quit();},1000);
    appQuitTimer.unref?.();
  }
}

// E5: hides (never destroys) one feature window — the shared body behind both the
// exit button's single-window path (app:quit) and the dock tab strip's right-click
// "全部关闭"（以及 dock:minimize）. Hiding keeps the backend/message pump warm so the
// CDR toolbar can reopen any of them instantly, same as the existing per-window ✕.
function hideFeatureEntry(entry){ try{entry.lastShownAt=Date.now();markSync('hide:'+(entry.spec?.windowKey||'window'),()=>{entry.lifecycle.hide();entry.win.setSkipTaskbar(true);});}catch{} trimParkedWindows(); }
// 第六轮 V4：dock 模式的 lifecycle 是 createDockedWindow 里手写的 {reveal,hide}，没走
// attachWindowLifecycle——所以 window-lifecycle.js 里那套 IDLE_RECYCLE_MS=15 分钟的空闲
// 回收在组合模式下从来没生效过。CDR 侧的回收器又因为"容器共享 HWND，只要有一个成员可见
// 整个容器就算可见"更保守（Docker.cs StartRecycler 的注释写明了）。两条路都不回收，隐藏
// 的功能窗口就只增不减，每个都压着一个渲染进程——用户说的"打开太多轮还是会卡死"。
// 这里在 Electron 侧自己补一条 LRU：隐藏状态的窗口最多留 MAX_PARKED 个。
const MAX_PARKED=3,PARKED_IDLE_MS=10*60*1000;
function trimParkedWindows(){
  // 冒烟测试要自己掌控窗口的生死，别在它跑的时候回收。
  if(isQuitting||isSmoke)return;
  const parked=[...featureWindows].filter(([,entry])=>{
    try{return !entry.win.isDestroyed()&&!entry.win.isVisible();}catch{return false;}
  }).sort((a,b)=>(b[1].lastShownAt||0)-(a[1].lastShownAt||0));
  for(const [index,[key,entry]] of parked.entries()){
    // retireFeatureWindow 自己会保住最后一个窗口（消息泵），这里不用重复判断。
    if(index>=MAX_PARKED||Date.now()-(entry.lastShownAt||0)>PARKED_IDLE_MS)retireFeatureWindow(key);
  }
}
// 第六轮 AA5：非 dock 路径（默认）的"最小化"。
// 这些功能窗口是 frame:true + skipTaskbar:true 的属窗——点系统的最小化按钮，Windows 既
// 给不了任务栏按钮，也没地方画标题，窗口就这么"消失"了，只能靠工具栏再点一次找回来
// （dock.js toggleCollapse 的注释描述的正是这个坑，但那里只在 dock 路径上绕开了）。
// 现在两条路统一：最小化 = 收起成只剩标题栏、吸附到左下角；再点一次（或点工具栏）还原。
const COLLAPSED_BAR_HEIGHT=1;   // 内容高度；系统标题栏本身的高度是 Windows 给的
const collapsedBars=new Map();  // key -> {bounds: 收起前的窗口几何, at, floating}
let restackingBars=false;
function collapsedBarAnchor(win){
  const MARGIN=8;
  if(lastHostRect&&lastHostRect.width>0)return{left:lastHostRect.x+MARGIN,bottom:lastHostRect.y+lastHostRect.height-MARGIN};
  try{const area=screen.getDisplayMatching(win.getBounds()).workArea;return{left:area.x+MARGIN,bottom:area.y+area.height-MARGIN};}
  catch{return{left:MARGIN,bottom:600};}
}
// 和 dock.js 的 _restackCollapsed 同一套规则：底边对齐、向上堆叠、实测高度决定步进
// （WS_THICKFRAME 有 Windows 自己的最小高度，要多少给不了多少）。
function restackCollapsedBars(){
  const entries=[...collapsedBars.entries()].filter(([,state])=>!state.floating).sort((a,b)=>a[1].at-b[1].at);
  if(!entries.length)return;
  restackingBars=true;
  try{
    let anchor=null,bottom=0,column=0,ceiling=0;
    const width=280;
    for(const [key] of entries){
      const entry=featureWindows.get(key);
      if(!entry||entry.win.isDestroyed())continue;
      if(!anchor){
        anchor=collapsedBarAnchor(entry.win);bottom=anchor.bottom;
        ceiling=lastHostRect&&lastHostRect.height>0?lastHostRect.y+lastHostRect.height/2:anchor.bottom-320;
      }
      entry.win.setBounds({x:anchor.left+column*(width+4),y:bottom-COLLAPSED_BAR_HEIGHT,width,height:COLLAPSED_BAR_HEIGHT});
      const actual=entry.win.getBounds();
      if(actual.y+actual.height!==bottom)entry.win.setBounds({...actual,y:bottom-actual.height});
      bottom-=actual.height+2;
      if(bottom-actual.height<ceiling){column++;bottom=anchor.bottom;}
    }
  }finally{restackingBars=false;}
}
function toggleFeatureCollapse(key){
  const entry=featureWindows.get(key);
  if(!entry||entry.win.isDestroyed())return false;
  const win=entry.win;
  if(collapsedBars.has(key)){
    const restored=collapsedBars.get(key).bounds;
    collapsedBars.delete(key);
    win.setMinimumSize(240,180);
    win.setBounds(restored);
    restackCollapsedBars();
  }else{
    collapsedBars.set(key,{bounds:win.getBounds(),at:Date.now(),floating:false});
    // 建窗时的 minHeight:180 会把收起用的 setBounds 顶回去，必须先放开。
    win.setMinimumSize(240,COLLAPSED_BAR_HEIGHT);
    restackCollapsedBars();
  }
  return true;
}
function expandCollapsedBar(key){if(collapsedBars.has(key))toggleFeatureCollapse(key);}
function reanchorCollapsedBars(){if(collapsedBars.size)restackCollapsedBars();}

// 第六轮 Y6：可见窗口的软上限。
// 台架实测（tests/FreezeHarness.cs 场景 B）：13 个功能窗口 = **27 个渲染进程 / 2.7GB**
// ——dock 模式下每个窗口两个 WebContentsView（26px 标签条一个、内容页一个），各占一个
// 渲染进程；真机日志里那条 75 秒停顿的现场是 12 个窗口 / 27 个渲染进程，一模一样。
// 而 trimParkedWindows 的候选是 `!isVisible()`：**只回收隐藏窗口，看得见的一个都不动**，
// 于是"开太多轮"就是只增不减。这里补上另一半：可见的超过上限时，把最久没被激活的那个
// 隐藏掉（不销毁，工具栏点一下秒回），隐藏之后再由 trimParkedWindows 按 MAX_PARKED 收。
// 上限可在设置里改，0 = 不限制。
const MAX_VISIBLE_DEFAULT=6;
function trimLiveWindows(justActivatedKey){
  if(isQuitting||isSmoke)return;
  const configured=Number(readBridgeSettings().general?.maxVisibleWindows);
  const limit=Number.isFinite(configured)?configured:MAX_VISIBLE_DEFAULT;
  if(!(limit>0))return;
  const visible=[...featureWindows].filter(([key,entry])=>{
    try{return key!==justActivatedKey&&!entry.win.isDestroyed()&&entry.win.isVisible();}catch{return false;}
  }).sort((a,b)=>(b[1].lastShownAt||0)-(a[1].lastShownAt||0));
  // 刚被点亮的那个不参与排序也不占名额之外的位置——它永远留下。
  for(const [index,[,entry]] of visible.entries())if(index>=limit-1)hideFeatureEntry(entry);
}
function closeAllFeatureWindows(){
  const done=new Set();
  for(const [key,entry] of [...featureWindows]){
    if(done.has(key))continue;
    const group=dockManager?.store.groupFor(key);
    if(!group){done.add(key);hideFeatureEntry(entry);continue;}
    // 第五轮 Q1：组合窗口按 group 一次隐藏完，成员各自的窗口状态照旧要存。
    for(const k of group.order){done.add(k);saveWindowStateFor(k);}
    dockManager.hideGroup(key);
  }
}

// A destroyed window must never be used as a dialog parent (Electron throws).
function liveWindow(win) { return win && !win.isDestroyed() ? win : undefined; }
const dialogParent = () => nativeOf(liveWindow(mainWindow) || liveWindow([...featureWindows.values()].at(-1)?.win));

// OCR/图校各自一个全局热键的做法早就被"统一快捷键"（CDR 侧 RegisterHotKey + 执行当前
// 功能）取代了。留下的 normalizeHotkey/hotkeyCandidates/tryRegisterShortcut/
// unregisterShortcuts 四个函数一个调用点都没有，registerOcrHotkey/registerProofHotkey
// 则退化成空壳——却还挂着两个 IPC，渲染进程每次保存设置都要为它们各走一趟往返（每趟
// 还顺手 statSync + 深拷一份设置）。整套删掉。
let snipHotkeyRegistered='';
function registerSnipHotkey(settings){
  const wanted=String(settings?.general?.snipShortcut||'').trim();
  if(wanted===snipHotkeyRegistered)return;
  if(snipHotkeyRegistered){try{globalShortcut.unregister(snipHotkeyRegistered);}catch{}snipHotkeyRegistered='';}
  if(!wanted)return;
  try{if(!globalShortcut.register(wanted,()=>snipHotkeyToOcr()))throw Error('快捷键已被占用');snipHotkeyRegistered=wanted;}
  catch{snipHotkeyRegistered='';}
  // 先把遮罩窗口建好放着（隐藏），第一次按快捷键就不用现建窗、现加载、现等首帧。
  // 刻意放在 try 之外：预热只是加速，绝不能因为它失败就把已经注册成功的快捷键回滚掉
  //（放在 try 里时正是这样——tests/stability-496.js 的"注册失败下次重试"用例逮到了）。
  if(snipHotkeyRegistered){try{warmSnipWindow();}catch{}}
}
// 会用到框选遮罩的功能：OCR 截图、图校截图。统一快捷键（"执行当前功能"）打在这两个
// 面板上时点的就是它们的截图按钮，所以只要这两个窗口开着，遮罩就该一直热着。
const CAPTURE_FEATURE_KEYS=new Set(['ocr','proof']);
function captureFeatureWindowOpen(){
  for(const [key,entry] of featureWindows)if(CAPTURE_FEATURE_KEYS.has(key)&&entry&&!entry.win.isDestroyed())return true;
  return false;
}
function warmSnipWindow(){
  try{const warm=ensureSnipWindow();if(warm&&warm.catch)warm.catch(()=>{});}catch{}
}
// 截图识别：按快捷键 → 全屏遮罩框选 → OCR 识别 → 打开 OCR 窗口并展示结果。
async function snipHotkeyToOcr(){
  if(taskBusy.get('ocr'))return;
  taskBusy.set('ocr',true);
  const generation=resultStore.generation;
  let payload=null,error=null;
  try{
    const png=await captureSelectionPng();
    if(generation!==resultStore.generation)return;
    const result=await recognizeOcrBase64(png.toString('base64'));
    payload=resultStore.put('ocr',result,null,generation);
  }catch(e){error=String(e.message||e);}
  finally{taskBusy.delete('ocr');}
  if(generation!==resultStore.generation||payload?.canceled)return;
  try{await pluginController?.host.request({command:'pluginOpen',panel:'ocr'});}catch{}
  let delivered=false;
  for(let i=0;i<20&&!delivered;i++){
    if(generation!==resultStore.generation)return;
    const entry=featureWindows.get('ocr');
    if(entry&&!entry.win.isDestroyed()&&!entry.win.webContents.isLoading()){entry.win.webContents.send('ocr:snipResult',{payload,error});delivered=true;break;}
    await new Promise(r=>setTimeout(r,300));
  }
  if(!delivered&&error)dialog.showErrorBox('CDR Tools · 截图识别',error);
}
function registerToolHotkeys(settings){pluginController?.host.request({command:'pluginShortcut',shortcut:settings.general?.shortcut??'·'}).catch(()=>{});}
// 每个功能窗口的初始尺寸。
function layoutDefaults(key){
 return key==='settings'?{width:490,height:560}:['proof','check'].includes(key)?{width:500,height:450}:key==='dimensions'?{width:310,height:445}:key==='group'?{width:260,height:255}:key==='same'?{width:285,height:320}:key==='unify'?{width:285,height:300}:key==='black'?{width:285,height:230}:key==='export'?{width:340,height:470}:['ocr','imagegen'].includes(key)?{width:350,height:430}:{width:280,height:310};
}
// 第七轮 D2：4.9 改过一次默认尺寸，这段是那次的一次性迁移。它原来藏在
// restoreWindowBounds 里 —— 而那个函数被 dock:split / 右键菜单等处理器当**纯函数**调用，
// 一个读路径里藏着写入，副作用很深。而且它和 D1 会叠加：读失败时 layoutVersion 读成
// undefined，立刻触发一次写，正好把默认值盖到用户配置上。
// 提出来显式调用，并且只在真正建窗的时候调（拆分窗口读一下几何不该触发迁移）。
function migrateLayoutDefaults(key,saved){
 if(readConfigFor(key).layoutVersion===49)return saved;
 writeConfigFor(key,{layoutVersion:49});
 return saved?{...saved,...layoutDefaults(key)}:saved;
}
function restoreWindowBounds(saved,key){
 const defaults=layoutDefaults(key);
 if(!saved||!['x','y','width','height'].every(k=>Number.isFinite(saved[k])))return defaults;
 const display=screen.getDisplayMatching(saved).workArea,width=Math.min(display.width,Math.max(240,saved.width)),height=Math.min(display.height,Math.max(180,saved.height));
 return {width,height,x:Math.max(display.x,Math.min(saved.x,display.x+display.width-width)),y:Math.max(display.y,Math.min(saved.y,display.y+display.height-height))};
}
const windowSaveTimers=new Map();
function scheduleWindowSaveFor(key){clearTimeout(windowSaveTimers.get(key));windowSaveTimers.set(key,setTimeout(()=>{windowSaveTimers.delete(key);saveWindowStateFor(key);},500));}
function saveWindowStateFor(key){const entry=featureWindows.get(key);const win=entry?.win;if(win&&!win.isDestroyed()&&!win.isMinimized())writeConfigFor(key,{windowBounds:win.getNormalBounds(),zoom:win.webContents.getZoomFactor()});}
function saveWindowState(){for(const key of featureWindows.keys())saveWindowStateFor(key);}

function readTextMaybeUtf8(filePath) {
  const buffer = fs.readFileSync(filePath);
  const utf8 = buffer.toString('utf8');
  if (!utf8.includes('\uFFFD')) return utf8;
  return buffer.toString('latin1');
}

function splitMainText(text) {
  const cleaned = String(text || '')
    .replace(/[\n\r\t,，;；、]+/g, ' ');
  return cleaned.split(/\s+/).map((item) => item.trim()).filter(Boolean);
}

function cleanCompareText(text) {
  return String(text || '')
    .replace(/\s+/g, '');
}

async function readGenericText(filePath, isMain, { raw: rawMode = false } = {}) {
  if (fs.statSync(filePath).size > 50 * 1024 * 1024) throw new Error('单个稿件超过 50 MB，请拆分后导入');
  const ext = path.extname(filePath).toLowerCase();
  let raw = '';
  if (ext === '.txt' || ext === '.csv') {
    raw = readTextMaybeUtf8(filePath);
  } else if (ext === '.xlsx' || ext === '.xls') {
    const XLSX = require('xlsx');
    const workbook = XLSX.readFile(filePath, { cellDates: false });
    raw = workbook.SheetNames
      .map((name) => XLSX.utils.sheet_to_csv(workbook.Sheets[name], { FS: ' ', RS: ' ' }))
      .join(' ');
  } else if (ext === '.docx') {
    raw = (await require('mammoth').extractRawText({ path: filePath })).value || '';
  } else if (ext === '.pdf') {
    const pdfParse = require('pdf-parse');
    if (typeof pdfParse === 'function') {
      raw = (await pdfParse(fs.readFileSync(filePath))).text || '';
    } else if (typeof pdfParse.PDFParse === 'function') {
      const parser = new pdfParse.PDFParse({ data: fs.readFileSync(filePath) });
      try {
        raw = (await parser.getText()).text || '';
      } finally {
        await parser.destroy();
      }
    } else {
      throw new Error('PDF 解析模块不可用。');
    }
  } else {
    throw new Error(`不支持的文件格式: ${ext}`);
  }
  // 第四轮 M3：AI 校对要保留空格——"9073-1 39-46码" 被下面 cleanCompareText 压成
  // "9073-139-46码" 之后，模型分不清哪段是货号、哪段是尺码。精确模式仍走原来两条分支
  // （isMain ? splitMainText : cleanCompareText），行为不变。
  if (rawMode) return String(raw).replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ');
  return isMain ? splitMainText(raw) : cleanCompareText(raw);
}

function buildCheckReport(found, missing, partial = [], uncovered = []) {
  const lines = [`结果: 匹配 ${found.length} | 仅部分一致 ${partial.length} | 缺失 ${missing.length}`, '='.repeat(28)];
  if (found.length) {
    lines.push('匹配项');
    found.forEach((word, index) => lines.push(`${index + 1}. ${word}`));
    lines.push('');
  }
  if (partial.length) {
    lines.push('仅部分一致（货号对得上，其余内容主稿未涉及）');
    partial.forEach((word, index) => lines.push(`${index + 1}. ${word}`));
    lines.push('');
  }
  if (uncovered.length) {
    lines.push('主稿中从未出现的内容：' + uncovered.map(u => u.text + (u.count > 1 ? `（${u.count} 处）` : '')).join('、'));
    lines.push('');
  }
  if (missing.length) {
    lines.push('缺失项');
    missing.forEach((word, index) => lines.push(`${index + 1}. ${word}`));
  } else if (!partial.length) {
    lines.push('全部匹配。');
  }
  return lines.join('\n');
}

// 第四轮 M3 定的默认、第五轮 U2 补上校对面板自己的模型入口：校对面板顶部选过模型就用
// 那个；没选过就沿用「图校」的选择（用户已经为图校选好模型，两处都要求选一遍没有必要）。
function checkAiConfig(){
  assertSettingsReady();
  const settings=readBridgeSettings();
  const {resolveCheckModel}=require('./plugin/ai-check');
  const cfg=resolveCheckModel(settings,resolveModel);
  const timeoutSeconds=Math.max(30,Math.min(600,Number(settings.check?.timeoutSeconds)||120));
  return {...cfg,
    provider:cfg.protocol==='gemini'?'Gemini':cfg.protocol==='paddle'?cfg.model:'OpenAI',
    reasoningEffort:settings.proof?.reasoningEffort||'low',
    prompt:String(settings.check?.prompt||''),timeoutMs:timeoutSeconds*1000};
}
async function aiCompare(payload){
  const cfg=checkAiConfig();
  if(!cfg.apiUrl||!cfg.token)throw new Error('所选模型的接口还没有填写 API 地址或密钥：请到 设置 → 模型中心 配置，然后回到校对面板顶部选择模型');
  if(cfg.protocol==='paddle')throw new Error('AI 校对不支持 Paddle OCR，请在校对面板顶部切换为 OpenAI 兼容或 Gemini 模型');
  const master=[];
  for(const file of payload.mainPaths)master.push(await readGenericText(file,false,{raw:true}));
  const {checkAiCompare}=require('./plugin/ai-check');
  const start=Date.now();
  const result=await checkAiCompare({
    items:payload.documentSnapshot.items,masterText:master.join('\n'),cfg,options:payload,
    requestJson,geminiRequest:gemini,
  });
  return {ok:true,mode:'ai',...result,documentItems:result.entries,documentToken:payload.documentSnapshot.documentToken,
    provider:cfg.provider,model:cfg.model,elapsedMs:Date.now()-start,
    report:'（AI 智能校对）'+buildCheckReport(result.found,result.missing).replace(/缺失/g,'待核对')};
}
async function checkCompare(payload) {
  if(!payload?.mainPaths?.length)throw new Error('请导入主稿');
  if(!payload.documentSnapshot?.documentToken)throw new Error('请先读取 CDR 文本');
  const startedAt=Date.now();
  const mode=readBridgeSettings().check?.mode==='ai'?'ai':'exact';
  if(mode==='ai')return {...await aiCompare(payload),elapsedMs:Date.now()-startedAt};
  const master=[];
  for(const file of payload.mainPaths)master.push(await readGenericText(file,false));
  const {compareDocument}=require('./plugin/text-check');
  const result=compareDocument(payload.documentSnapshot.items,master.join('\n'),payload);
  return {ok:true,mode:'exact',...result,documentItems:result.entries,documentToken:payload.documentSnapshot.documentToken,elapsedMs:Date.now()-startedAt,
    report:'以主稿为依据逐项校对 CDR 文本\n'+buildCheckReport(result.found,result.missing,result.partial,result.uncovered).replace(/缺失/g,'待核对')};
}

// All AI/model traffic goes through Chromium's network stack: it honors the OS proxy
// (Fclash etc.), which Node's https/fetch silently bypasses — the cause of "超时" on
// proxied machines.
async function requestJson(urlValue, body, headers = {}, timeoutMs = 35000, method = 'POST', signal) {
  let parsed;
  try {
    parsed = new URL(urlValue);
    if (!['https:', 'http:'].includes(parsed.protocol)) throw new Error('unsupported protocol');
  } catch {
    return { ok: false, error: 'API URL 格式不正确。' };
  }
  const hasBody = method !== 'GET' && method !== 'HEAD';
  try {
    // 第七轮 B2：429/5xx 自动重发（指数退避 + 抖动）。带 body 的是计费推理，网络层
    // 抛错不重发；GET（模型列表等）是幂等的，网络错误也重发。
    const response = await retryingFetch(parsed, {
      method,
      headers: {
        ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: hasBody ? JSON.stringify(body || {}) : undefined,
      signal: signal || AbortSignal.timeout(timeoutMs),
    }, { fetchImpl: (url, init) => net.fetch(url, init), retryOnNetworkError: !hasBody });
    let raw = '';const decoder=new TextDecoder();
    for await (const chunk of response.body) {
      raw += decoder.decode(chunk,{stream:true});
      if (raw.length > 8 * 1024 * 1024) { try { await response.body.cancel(); } catch {} return { ok: false, error: 'API 响应超过 8 MB，已停止接收' }; }
    }
    raw+=decoder.decode();
    let parsedBody = null;
    try { parsedBody = JSON.parse(raw || '{}'); } catch { parsedBody = { raw }; }
    if (response.status >= 200 && response.status < 300) return { ok: true, status: response.status, data: parsedBody };
    return { ok: false, status: response.status, error: 'HTTP '+response.status+'：'+(response.status===401?'API Key 无效':response.status===429?'服务商限流或额度不足':raw.slice(0,220)) };
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return { ok: false, error: '请求超时，请检查网络、代理或服务商状态后重试。' };
    return { ok: false, error: error.message || String(error) };
  }
}

function requestJsonGet(urlValue, headers = {}, timeoutMs = 15000) {
  return requestJson(urlValue, null, headers, timeoutMs, 'GET');
}

function latencyProbe(urlValue) {
  // 与所有模型流量一致走 Chromium 网络栈（遵循系统代理）；只测连通延迟。
  const start = Date.now();
  return proxyFetch(urlValue, { method: 'HEAD', signal: AbortSignal.timeout(5000), redirect: 'error' })
    .then(response => ({ ok: true, status: response.status, elapsedMs: Date.now() - start }))
    .catch(error => {
      const name = error?.name || '', message = String(error?.message || error);
      if (name === 'TimeoutError' || name === 'AbortError') return { ok: false, error: '请求超时。' };
      if (error instanceof TypeError) return { ok: false, error: 'API URL 格式不正确。' };
      return { ok: false, error: message };
    });
}

function proofConfig(){assertSettingsReady();const settings=readBridgeSettings(),cfg=resolveModel(settings,'proof');return {...cfg,provider:cfg.protocol==='gemini'?'Gemini':cfg.protocol==='paddle'?cfg.model:'OpenAI',reasoningEffort:settings.proof?.reasoningEffort||'low',layout:settings.proof?.layout||'horizontal',ignoreSpaces:settings.proof?.ignoreSpaces!==false,prompt:String(settings.proof?.prompt||''),timeoutMs:Math.max(15000,Math.min(180000,(Number(settings.proof?.timeoutSeconds)||90)*1000))};}
function ocrConfig(){assertSettingsReady();const settings=readBridgeSettings(),cfg=resolveModel(settings,'ocr');return {...cfg,model:cfg.protocol==='gemini'?'Gemini':cfg.protocol==='paddle'?cfg.model:'OpenAI',openaiModel:cfg.model,timeoutMs:ocrTimeoutMs(settings.ocr,cfg.protocol),prompt:String(settings.ocr?.prompt||'')};}
// custom：用户在“提示词与超时”段里填写的补充识别要求，追加在内置提示词之后（不是
// 替换）——内置提示词里的 JSON 输出格式约束不能被用户输入意外覆盖掉，跟图校的
// proofPrompt(ignoreSpaces)+补充要求 是同一种拼接方式。
function ocrPrompt(custom){return '提取图片中的文本，逐字准确，保留原有语言、标点和阅读顺序，不解释、不改写。只返回 JSON：{"blocks":[{"text":"原文","x":0,"y":0,"w":100,"h":20}]}，坐标以图片左上角为原点，单位为像素。'+(custom?'\n补充识别要求：\n'+custom:'');}

function extractOcrText(model, jsonData) {
  if(/^PaddleOCR-VL|^PP-OCR/.test(model))return paddleResult(jsonData).text;
  const result = jsonData?.result || jsonData?.data || jsonData || {};
  let text = '';
  if (model === 'PaddleOCR-VL-1.6' && Array.isArray(result.layoutParsingResults)) {
    for (const item of result.layoutParsingResults) {
      if (typeof item?.markdown === 'string') text += `${item.markdown}\n`;
      else if (typeof item?.markdown?.text === 'string') text += `${item.markdown.text}\n`;
      else if (typeof item?.prunedResult?.markdown === 'string') text += `${item.prunedResult.markdown}\n`;
      else if (typeof item?.prunedResult?.markdown?.text === 'string') text += `${item.prunedResult.markdown.text}\n`;
      else if (Array.isArray(item?.prunedResult?.rec_texts)) text += `${item.prunedResult.rec_texts.join('\n')}\n`;
    }
  }
  if (Array.isArray(result.ocrResults)) {
    for (const item of result.ocrResults) {
      const pruned = item?.prunedResult;
      if (Array.isArray(pruned?.rec_texts)) text += `${pruned.rec_texts.join('\n')}\n`;
      else if (typeof pruned === 'string') text += `${pruned}\n`;
    }
  }
  if (Array.isArray(result.words_result)) {
    text += result.words_result.map((item) => item.words || '').join('\n');
  }
  if (text.trim()) return text.trim();
  const found = [];
  function walk(value) {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') {
      if (typeof value.words === 'string') found.push(value.words);
      else if (typeof value.text === 'string') found.push(value.text);
      Object.values(value).forEach(walk);
    }
  }
  walk(result);
  return found.join('\n').trim();
}

function cleanOcrText(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^```/.test(line))
    .filter((line) => !/^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(line))
    .map((line) => line.replace(/^#{1,6}\s+/, ''))
    .map((line) => line.replace(/^\s*(?:[-*]|[0-9]+[.)、])\s+/, ''))
    .filter(Boolean)
    .join('\n')
    .trim();
}

async function reviewProofImageBase64(imageBase64,cfg=proofConfig(),signal) {
  if (!cfg.apiUrl || !cfg.token) throw new Error('请先在图校设置中填写 API 根地址和 API Key。');
  if(cfg.provider==='Gemini'){const start=Date.now();const raw=await gemini(cfg,proofPrompt(cfg.ignoreSpaces)+(cfg.prompt?'\n补充校对要求：\n'+cfg.prompt:''),Buffer.from(imageBase64,'base64'),{signal});return {ok:true,provider:cfg.provider,model:cfg.model,elapsedMs:Date.now()-start,...finalizeProofReview(raw)};}
  if(['PaddleOCR-VL-1.6','PP-OCRv6'].includes(cfg.provider))return reviewPaddleImage(cfg,Buffer.from(imageBase64,'base64'),signal);
  const body = {
    model: cfg.model,
    store: false,
    reasoning: { effort: cfg.reasoningEffort },
    input: [
      {
        role: 'user',
        content: [
          { type: 'input_text', text: proofPrompt(cfg.ignoreSpaces)+(cfg.prompt?'\n补充校对要求：\n'+cfg.prompt:'') },
          { type: 'input_image', image_url: imageDataUrl(Buffer.from(imageBase64, 'base64')) },
        ],
      },
    ],
  };
  const start = Date.now();
  let response = await requestJson(responsesUrl(cfg.apiUrl), body, { Authorization: `Bearer ${cfg.token}` }, cfg.timeoutMs, 'POST', signal);
  if (!response.ok && /reasoning|effort/i.test(String(response.error || ''))) {
    const fallbackBody = { ...body };
    delete fallbackBody.reasoning;
    response = await requestJson(responsesUrl(cfg.apiUrl), fallbackBody, { Authorization: `Bearer ${cfg.token}` }, cfg.timeoutMs, 'POST', signal);
  }
  if (!response.ok) throw new Error(response.error || `HTTP ${response.status}`);
  const reviewed = finalizeProofReview(extractResponseText(response.data));
  return { ok: true, provider: cfg.provider, model: cfg.model, elapsedMs: Date.now() - start, ...reviewed };
}

async function reviewPaddleImage(cfg,png,signal){
 const start=Date.now(),image=nativeImage.createFromBuffer(png),{width,height}=image.getSize(),vertical=cfg.layout==='vertical',split=Math.floor((vertical?height:width)/2);
 if(split<1)throw new Error('截图尺寸不足');
 const regions=vertical?[{x:0,y:0,width,height:split},{x:0,y:split,width,height:height-split}]:[{x:0,y:0,width:split,height},{x:split,y:0,width:width-split,height}];
 const texts=[];for(const region of regions){const data=await paddleJob(cfg,image.crop(region).toPNG(),{signal});texts.push(cleanOcrText(data.map(result=>extractOcrText(cfg.model,{result})).join('\n')).split('\n').filter(x=>x.trim()));}
 const [leftItems,rightItems]=texts,clean=t=>cfg.ignoreSpaces?t.replace(/\s/g,''):t;
 const pairs=Array.from({length:Math.max(leftItems.length,rightItems.length)},(_,i)=>{const leftText=leftItems[i]||'',rightText=rightItems[i]||'';return {leftText,rightText,status:!leftText||!rightText?'uncertain':clean(leftText)===clean(rightText)?'ok':'mismatch',reason:'Paddle 按截图中线分区，按识别行顺序比较；请核对分区及识别文字。'};});
 if(!pairs.length)throw new Error('未识别到文字，请重新截图');
 return {ok:true,provider:cfg.provider,model:cfg.model,elapsedMs:Date.now()-start,...normalizeProofReview({layout:cfg.layout,leftItems,rightItems,pairs})};
}
async function testProofProvider() {
  try {
    const cfg = readBridgeSettings().ocr.models.OpenAI;
    if (!cfg.apiUrl || !cfg.token) throw new Error('请先填写 API 根地址和 API Key。');
    const body = {
      model: cfg.model,
      store: false,
      reasoning: { effort: cfg.reasoningEffort },
      input: [{ role: 'user', content: [{ type: 'input_text', text: '只返回 OK' }] }],
    };
    const start = Date.now();
    let response = await requestJson(responsesUrl(cfg.apiUrl), body, { Authorization: `Bearer ${cfg.token}` }, 25000);
    if (!response.ok && /reasoning|effort/i.test(String(response.error || ''))) {
      const fallbackBody = { ...body };
      delete fallbackBody.reasoning;
      response = await requestJson(responsesUrl(cfg.apiUrl), fallbackBody, { Authorization: `Bearer ${cfg.token}` }, 25000);
    }
    if (!response.ok) throw new Error(response.error || `HTTP ${response.status}`);
    return { ok: true, elapsedMs: Date.now() - start, model: cfg.model };
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
}

async function listEngineModels(payload) {
  try {
    const apiUrl = String(payload?.apiUrl || '').trim().replace(/\/+$/, '');
    const token = String(payload?.token || '').trim();
    if (!apiUrl) throw new Error('请先填写 API URL。');
    if (!token) throw new Error('请先填写 Token。');
    const start = Date.now();
    const response = await requestJsonGet(modelsUrl(apiUrl), { Authorization: `Bearer ${token}` }, 15000);
    if (!response.ok) throw new Error(response.error || `HTTP ${response.status}`);
    const models = Array.isArray(response.data?.data)
      ? response.data.data.map((item) => String(item?.id || '')).filter(Boolean)
      : [];
    if (!models.length) throw new Error('接口未返回可用模型列表。');
    return { ok: true, models, elapsedMs: Date.now() - start };
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
}

async function recognizeOcrBase64(fileData) {
  const cfg = ocrConfig();
  return withTimeout(cfg.timeoutMs,signal=>recognizeOcrWithSignal(fileData,cfg,signal),'OCR 识别超时，请检查网络、代理或服务商状态后重新截图。');
}
async function recognizeOcrWithSignal(fileData,cfg,signal,pendingId) {
  const model = cfg.model;
  const apiUrl = cfg.apiUrl;
  const token = cfg.token;
  if (!apiUrl || !token) throw new Error(`请先配置 ${model} 的 API URL 和 Token。`);
  if (model === 'OpenAI') {
    const body = {
      model: cfg.openaiModel,
      store: false,
      input: [
        {
          role: 'user',
          content: [
            { type: 'input_text', text: ocrPrompt(cfg.prompt) },
            { type: 'input_image', image_url: imageDataUrl(await optimizeOcrImage(Buffer.from(fileData, 'base64'))) },
          ],
        },
      ],
    };
    const start = Date.now();
    const response = await requestJson(responsesUrl(apiUrl), body, { Authorization: `Bearer ${token}` }, cfg.timeoutMs,'POST',signal);
    if (!response.ok) throw new Error(response.error || `HTTP ${response.status}`);
    const { blocks } = ocrBlocksFromRaw(extractResponseText(response.data));
    return { ok: true, model: cfg.openaiModel, blocks, text: blocks.map(b=>b.text).join('\n'), elapsedMs: Date.now() - start };
  }
  const start=Date.now();
  if(model==='Gemini'){const raw=await gemini({...cfg,model:cfg.openaiModel},ocrPrompt(cfg.prompt),await optimizeOcrImage(Buffer.from(fileData,'base64')),{signal});const {blocks}=ocrBlocksFromRaw(raw);return {ok:true,model:cfg.openaiModel,blocks,text:blocks.map(b=>b.text).join('\n'),elapsedMs:Date.now()-start};}
  const data=await paddleJob(cfg,await optimizeOcrImage(Buffer.from(fileData,'base64')),{signal,onState:(state,elapsedMs)=>sendToAllWindows('ocr:progress',{state,elapsedMs,pendingId})});
  const text=cleanOcrText(data.map(result=>extractOcrText(model,{result})).join('\n'));
  if(!text.trim())throw new Error('Paddle 未返回可识别文字，请检查截图内容或切换模型');
  return {ok:true,model,text,blocks:paddleBlocks(data,text),elapsedMs:Date.now()-start,timings:data.timings};
}

// 兼容只返回纯文本/字符串数组的模型：尽力从各种 JSON 形态中取出文本块。
function ocrBlocksFromRaw(raw) {
  let blocks = null;
  try {
    const parsed = parseJsonObject(raw);
    if (Array.isArray(parsed)) blocks = parsed.map(item => (typeof item === 'string' ? { text: item } : item));
    else if (Array.isArray(parsed.blocks)) blocks = parsed.blocks.map(item => (typeof item === 'string' ? { text: item } : item));
    else if (typeof parsed.text === 'string') blocks = parsed.text.split('\n').map(text => ({ text }));
  } catch {}
  if (Array.isArray(blocks) && blocks.some(b => b && String(b.text || '').trim())) {
    try { return { blocks: normalizeOcrBlocks(blocks.filter(b => b && String(b.text || '').trim())) }; } catch {}
  }
  return { blocks: fallbackOcrBlocks(raw) };
}

function normalizeOcrBlocks(blocks) {
  return normalizeBlocks(blocks);
}
function fallbackOcrBlocks(text) { return normalizeBlocks(cleanOcrText(text).split('\n').filter(Boolean).map((text,i)=>({text,x:0,y:i*30,w:100,h:20}))); }
function paddleBlocks(data,text) {
  const {blocks}=paddleResult(data);
  return blocks.length ? normalizeOcrBlocks(blocks) : fallbackOcrBlocks(text);
}

// P2-5c: OCR 允许连续多次截图；截图完成立刻返回并入队，不等识别结果——taskBusy 只
// 覆盖“截图框选”这一小段（同一时刻只能有一个框选遮罩），识别阶段不占锁，用户可以
// while 上一张还在识别时立刻截下一张。按 settings.ocr.concurrency（1-5）并发识别，
// 而不是像图校那样严格串行：OCR 请求通常更快，用户截图频率也更高。
let ocrActiveCount=0;
const ocrPendingTasks=[];
function pumpOcrQueue(){
  const limit=Math.max(1,Math.min(5,Number(readBridgeSettings().ocr?.concurrency)||3));
  while(ocrActiveCount<limit&&ocrPendingTasks.length){
    const task=ocrPendingTasks.shift();
    ocrActiveCount++;
    task().finally(()=>{ocrActiveCount--;pumpOcrQueue();});
  }
}
function queueOcrRecognize(id,png,generation,cfg){
  const queuedAt=Date.now();let started=0;
  const progress=()=>sendToAllWindows('ocr:progress',{pendingId:id,state:started?'running':'queued',elapsedMs:Date.now()-queuedAt});
  const timer=setInterval(progress,1000);
  ocrPendingTasks.push(async()=>{
    let payload;
    try{
      if(resultStore.generation!==generation)throw Object.assign(new Error('历史已清空，本次截图结果已丢弃'),{canceled:true});
      started=Date.now();progress();
      const result=await withTimeout(cfg.timeoutMs,signal=>recognizeOcrWithSignal(png.toString('base64'),cfg,signal,id),'OCR 识别超时，请检查网络、代理或服务商状态后重新截图。');
      payload=resultStore.put('ocr',result,null,generation);
    }catch(error){
      payload={ok:false,error:/TimeoutError|AbortError/.test(error.name)?'OCR 识别超时，请检查网络、代理或服务商状态后重新截图。':String(error.message||error),canceled:!!error.canceled};
      // 第七轮 H1：失败也要留下证据。只记结论（模型、状态码、耗时、错误文案），
      // 不记截图和识别内容。
      recordFailure({kind:'ocr',model:cfg.model==='OpenAI'||cfg.model==='Gemini'?cfg.openaiModel:cfg.model,error:payload.error,elapsedMs:Date.now()-queuedAt,canceled:payload.canceled});
    }finally{clearInterval(timer);}
    sendToAllWindows('ocr:result',{...payload,pendingId:id});
  });
  pumpOcrQueue();
}
async function captureAndRecognizeOcr() {
  if (taskBusy.get('ocr')) return {ok:false,error:'正在处理截图，请等待完成后再试'};
  taskBusy.set('ocr',true);
  try {
    // P4-3 考虑过挪到截图之后，但那样一来"没配置模型"必须等用户先画完一次选框才会
    // 报错（而不是像现在这样直接拒绝），体验反而更差；ocrConfig() 是读已缓存的设置，
    // 只有缓存失效的极端情况才会碰一次同步磁盘读，不值得用这种方式换。保留原顺序。
    const cfg = ocrConfig(); if (!cfg.apiUrl || !cfg.token) throw new Error('所选模型的接口还没有填写 API 地址或密钥：请到 设置 → 模型中心 配置，然后回到 OCR 顶部选择模型');
    const png = await captureSelectionPng('ocr');
    const id = crypto.randomUUID();
    queueOcrRecognize(id, png, resultStore.generation, cfg);
    return { ok: true, id };
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  } finally { taskBusy.delete('ocr'); }
}

// 全局只允许一次框选截图（OCR / 图校 / 截图识别快捷键共用同一个遮罩窗口）。
let snipInFlight=false;
async function captureSelectionPng(ownerKey) {
  // Every feature window shares one backend; hide them all so the snip overlay
  // captures the real screen content.
  // P3: no dock-aware rewrite needed here either. A background (non-active) tab in a
  // docked container reports isVisible()===false (its content isn't attached — see
  // DockManager.isKeyShown), so this loop already only hides members actually on
  // screen; hiding the last visible member of a container hides the container itself
  // (DockManager.hideKey), and showInactive() on a container member re-attaches +
  // re-shows without stealing focus, same as it does for a plain BrowserWindow.
  // taskBusy 只挡住"同一个功能"的并发（OCR 和图校本来就允许各截各的），可框选遮罩
  // 只有一个、而且是复用的：两次截图叠在一起时，两个 showSnipWindow 会同时挂上
  // snip:done 监听，用户拖一次框会同时喂给两次截图，先结束的那一次还会把遮罩藏掉；
  // 隐藏/恢复功能窗口的那两段也会互相打架（后一次看不到任何可见窗口，先结束的那次
  // 又把窗口提前恢复出来，拍进第二张截图里）。整条路径上只允许有一次框选。
  if(snipInFlight)throw new Error('已经有一次框选截图在进行中：请先框选完成，或按 Esc 取消后再试');
  snipInFlight=true;
  const hidden=[];
  // 第六轮 Y1：hide()/showInactive() 一样作用在属窗上，截图路径一次要动所有可见窗口。
  for(const entry of featureWindows.values())if(!entry.win.isDestroyed()&&entry.win.isVisible()){hidden.push(entry);markSync('snip.hideAll',()=>entry.win.hide());}
  try{return await withTimeout(60000,signal=>captureSelectionPngCore(signal),'截图超时，已自动取消');}
  finally{
    snipInFlight=false;
    // 用户反馈（2026-09-10）：按一次截图快捷键之后要先点一下 CDR 才能再截第二次。
    // 快捷键是 CDR 侧 RegisterHotKey 注册的，而它只在"前台窗口属于 CDR 或插件"时才保持
    // 注册（Docker.cs SelectShortcutTarget）。用户点遮罩拉选框时前台是遮罩，遮罩收起来
    // 之后前台落在哪儿是不确定的——没落回来，热键就一直不回来。这里明确地把前台还回去：
    // 有发起窗口就还给它（截图结果就是送到那儿的），没有就还给 CDR 自己。
    // 交给 CDR 那条线程做（pluginFocus/pluginHostFocus），这边不碰激活链——理由见第六轮 Y2。
    const focusTarget=ownerKey&&featureWindows.has(ownerKey)?ownerKey:null;
    pluginController?.host.request(focusTarget?{command:'pluginFocus'}:{command:'pluginHostFocus'},focusTarget||undefined).catch(()=>{});
    for(const entry of hidden){
      try{
        entry.win.showInactive();
        entry.win.webContents.invalidate();
        if(!entry.win.isDestroyed()&&!entry.win.isVisible())entry.lifecycle.reveal();
      }catch{
        try{entry.lifecycle.reveal();}catch{}
      }
    }
  }
}
async function captureSelectionPngCore(signal) {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const bounds = display.bounds;
  const scaleFactor = display.scaleFactor || 1;
  // P4-2: kick off the screen capture in parallel with the selection overlay instead of
  // waiting until after the user finishes dragging — it doesn't depend on the selection
  // rect (that's applied by cropping afterwards), so there's no reason to serialize them.
  const capture = desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: {
      width: Math.round(bounds.width * scaleFactor),
      height: Math.round(bounds.height * scaleFactor),
    },
  });
  const selection = await showSnipWindow(bounds,signal);
  if (!selection) { capture.catch(()=>{}); throw new Error('已取消截图。'); }
  const sources = await capture;
  const source = sources.find(s=>s.display_id === String(display.id)) || sources[0];
  if (!source || source.thumbnail.isEmpty()) throw new Error('没有可用屏幕。');

  const imageSize = source.thumbnail.getSize();
  const sx = imageSize.width / bounds.width;
  const sy = imageSize.height / bounds.height;
  const crop = {
    x: Math.max(0, Math.round(selection.x * sx)),
    y: Math.max(0, Math.round(selection.y * sy)),
    width: Math.max(1, Math.round(selection.width * sx)),
    height: Math.max(1, Math.round(selection.height * sy)),
  };
  // 4K 屏整屏裁剪 + PNG 编码是一次实打实的同步大块，几十毫秒起步，值得标出来。
  return markSync('cropScreenshot',()=>source.thumbnail.crop(crop).toPNG());
}

// 图校支持连续多次截图：截图立即返回并进入队列，每张截图单独校对，
// 结果通过 proof:result 事件携带 pendingId 逐张回传，与截图一一对应。
//
// 第七轮 B1（用户反馈"图校和 OCR 需要并行校对，现在要等前一张结束了才会开始第二张"）：
// 原来这里是 proofReviewQueue = proofReviewQueue.then(...) 一条 Promise 链，也就是严格
// 串行——第二张必须等第一张的模型响应回来才开始。改成和 OCR 同一套并发池，上限取
// settings.proof.concurrency（1-5，默认 3）。图校单张比 OCR 慢得多（视觉模型要输出成对
// 的长 JSON），串行的等待是用户感受最明显的那一段。
let proofActiveCount=0;
const proofPendingTasks=[];
function pumpProofQueue(){
  const limit=Math.max(1,Math.min(5,Number(readBridgeSettings().proof?.concurrency)||3));
  while(proofActiveCount<limit&&proofPendingTasks.length){
    const task=proofPendingTasks.shift();
    proofActiveCount++;
    task().finally(()=>{proofActiveCount--;pumpProofQueue();});
  }
}
function queueProofReview(id, png, generation, cfg) {
  const queuedAt=Date.now();let started=0;
  const progress=()=>sendToAllWindows('proof:progress',{pendingId:id,state:started?'running':'queued',elapsedMs:Date.now()-queuedAt});
  const timer=setInterval(progress,1000);
  proofPendingTasks.push(async () => {
    let payload;
    try {
      if (resultStore.generation !== generation) throw Object.assign(new Error('历史已清空，本次截图结果已丢弃'), { canceled: true });
      started=Date.now();progress();
      const review = await withTimeout(cfg.timeoutMs,async signal=>reviewProofImageBase64((await optimizeProofImage(png)).toString('base64'),cfg,signal));
      payload = resultStore.put('proof', review, png, generation);
    } catch (error) {
      payload = { ok: false, error: /TimeoutError|AbortError/.test(error.name)?'图校超时，请检查网络、代理或服务商状态后重新截图。':String(error.message || error), canceled: !!error.canceled };
      recordFailure({kind:'proof',model:cfg.openaiModel||cfg.provider||'',error:payload.error,elapsedMs:Date.now()-queuedAt,canceled:payload.canceled});
    } finally {clearInterval(timer);}
    sendToAllWindows('proof:result', { ...payload, pendingId: id });
  });
  pumpProofQueue();
}

async function captureProofSelection() {
  if (taskBusy.get('proof')) return {ok:false,error:'正在处理截图，请等待完成后再试'};
  taskBusy.set('proof',true);
  try {
    // 同 captureAndRecognizeOcr 的考虑：配置校验留在截图之前，"没配置模型"直接拒绝，
    // 不必让用户先画完一次选框才被告知。
    const cfg = proofConfig(); if (!cfg.apiUrl || !cfg.token) throw new Error('所选模型的接口还没有填写 API 地址或密钥：请到 设置 → 模型中心 配置，然后回到图校顶部选择模型');
    const png = await captureSelectionPng('proof');
    const id = crypto.randomUUID();
    queueProofReview(id, png, resultStore.generation, cfg);
    return { ok: true, id };
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  } finally { taskBusy.delete('proof'); }
}

// P4-1: creating a brand-new BrowserWindow (+ renderer process + page load + first paint)
// on every screenshot is most of the ~1s the user feels between pressing the hotkey and
// seeing the selection box. Keep one hidden overlay window around and reuse it; only
// destroy it after a period of disuse so it doesn't sit there forever.
let snipWindow = null;
let snipReady = null;
let snipIdleTimer = null;
const SNIP_IDLE_MS = 5 * 60 * 1000;

const SNIP_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;width:100%;height:100%;overflow:hidden;cursor:crosshair;user-select:none;background:rgba(0,0,0,.01)}
  .tip{position:fixed;left:14px;top:12px;padding:6px 10px;border-radius:8px;background:rgba(0,0,0,.62);color:white;font:13px "Microsoft YaHei UI",sans-serif}
  .box{position:fixed;border:2px solid #4da3ff;background:rgba(77,163,255,.12);box-shadow:0 0 0 9999px rgba(0,0,0,.18);display:none}
</style></head><body><div class="tip">拖动框选截图区域，Esc 取消</div><div id="box" class="box"></div><script>
  const { ipcRenderer } = require('electron');
  const box = document.getElementById('box');
  let start = null;
  function reset(){ start = null; box.style.display = 'none'; }
  addEventListener('keydown', e => { if (e.key === 'Escape') ipcRenderer.send('snip:done', null); });
  addEventListener('mousedown', e => { start = { x:e.clientX, y:e.clientY }; box.style.display='block'; draw(e); });
  addEventListener('mousemove', e => { if (start) draw(e); });
  addEventListener('mouseup', e => {
    if (!start) return;
    const rect = rectOf(e);
    start = null;
    ipcRenderer.send('snip:done', rect);
  });
  ipcRenderer.on('snip:reset', reset);
  function rectOf(e){ const x=Math.min(start.x,e.clientX), y=Math.min(start.y,e.clientY); return {x,y,width:Math.abs(e.clientX-start.x),height:Math.abs(e.clientY-start.y)}; }
  function draw(e){ const r=rectOf(e); Object.assign(box.style,{left:r.x+'px',top:r.y+'px',width:r.width+'px',height:r.height+'px'}); }
</script></body></html>`;

function createSnipWindow() {
  const win = new BrowserWindow({
    show: false,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    fullscreenable: false,
    // 用户反馈：点按钮截图很快，按快捷键要卡一秒。按钮触发时插件进程正是前台进程，
    // 遮罩窗口的渲染进程没被节流，show 出来立刻就有第一帧；快捷键是在 CDR 前台时触发的，
    // 插件进程在后台，Chromium 会把这个（隐藏着的、没设过 backgroundThrottling 的）
    // 渲染进程降频，show 之后要等它醒过来才出第一帧——那一秒就是这么来的。
    webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(false);
  const ready = new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
  win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(SNIP_HTML)}`);
  win.on('closed', () => { if (snipWindow === win) { snipWindow = null; snipReady = null; } });
  return { win, ready };
}

async function ensureSnipWindow() {
  if (snipIdleTimer) { clearTimeout(snipIdleTimer); snipIdleTimer = null; }
  if (snipWindow && !snipWindow.isDestroyed()) { await snipReady; return snipWindow; }
  const { win, ready } = createSnipWindow();
  snipWindow = win; snipReady = ready;
  await snipReady;
  return snipWindow;
}

function scheduleSnipIdleDestroy() {
  if (snipIdleTimer) clearTimeout(snipIdleTimer);
  // 配了截图快捷键、或者 OCR/图校窗口还开着（统一快捷键随时可能打到它们的截图按钮上），
  // 就一直留着这个遮罩窗口。两者都不成立时才回收——那种情况下没有任何快捷键路径能触发
  // 截图，重建的那一秒也就不会被谁等到。
  if (snipHotkeyRegistered || captureFeatureWindowOpen()) return;
  snipIdleTimer = setTimeout(() => {
    snipIdleTimer = null;
    if (snipWindow && !snipWindow.isDestroyed()) snipWindow.destroy();
    snipWindow = null; snipReady = null;
  }, SNIP_IDLE_MS);
  snipIdleTimer.unref();
}

async function showSnipWindow(bounds, signal) {
  const win = await ensureSnipWindow();
  return new Promise((resolve) => {
    let settled = false, escapeHeld = false;
    // Every exit path (correct-sender ipc message, window closed, window lost focus,
    // outer timeout abort) funnels through here so the ipcMain listener is always
    // removed exactly once — never left to leak on an unusual exit path. The window is
    // never closed here (it's reused), only hidden — closing it goes through the idle
    // timer instead, long after this promise has already settled.
    const cleanup = () => {
      ipcMain.removeListener('snip:done', done);
      signal?.removeEventListener('abort', onAbort);
      win.removeListener('closed', onClosed);
      win.removeListener('blur', onBlur);
      if (escapeHeld) { escapeHeld = false; try { globalShortcut.unregister('Escape'); } catch {} }
    };
    const finish = (rect) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (!win.isDestroyed()) win.hide();
      scheduleSnipIdleDestroy();
      resolve(rect && rect.width >= 3 && rect.height >= 3 ? rect : null);
    };
    const done = (_event, rect) => {
      if (_event && _event.sender !== win.webContents) return;
      finish(rect);
    };
    const onAbort = () => finish(null);
    const onClosed = () => finish(null);
    // Focus loss (alt-tab, another app stealing focus) leaves an invisible always-on-top
    // overlay behind that silently eats clicks; treat it as a cancel instead of hanging.
    const onBlur = () => finish(null);
    ipcMain.on('snip:done', done);
    signal?.addEventListener('abort', onAbort);
    win.on('closed', onClosed);
    win.on('blur', onBlur);
    // Reset any leftover selection box from a previous run before showing, then show.
    win.webContents.send('snip:reset');
    win.setBounds(bounds);
    win.showInactive();
    // 遮罩是 showInactive 出来的（不抢 CDR 的焦点），所以页面里那个 keydown 监听在用户
    // 第一次点击之前根本收不到 Esc——提示写着"Esc 取消"，按下去却没反应。这里在遮罩显示
    // 期间临时占用一个全局 Esc，退出时（finish → cleanup）立刻还回去。注册失败就维持原状，
    // 单击一下（选框小于 3px）仍然是取消。
    try { escapeHeld = globalShortcut.register('Escape', () => finish(null)); } catch { escapeHeld = false; }
  });
}


ipcMain.handle('plugin:editing',(_e,editing)=>pluginController?.host.request({command:'pluginEditing',editing:!!editing}).catch(()=>{}));
ipcMain.handle('config:read', (event) => readConfigFor(keyForEvent(event)));
ipcMain.handle('config:write', (event, patch) => writeConfigFor(keyForEvent(event), patch));
ipcMain.handle('calc:layout', (_event, inputText, plateCount) => calculateLayout(inputText, plateCount));
ipcMain.handle('calc:sum', (_event, inputText) => calculateSum(inputText));
ipcMain.handle('calc:divide', (_event, inputText) => calculateDivide(inputText));
ipcMain.handle('bridge:settingsGet', () => {const settings=readBridgeSettings();return {ok:!bridgeReadFailed,settings,error:bridgeReadFailed?'配置暂时无法读取，原文件已保留':''};});
ipcMain.handle('bridge:providersSave',async(_event,changes)=>{try{return {ok:true,settings:await writeBridgeSettings({},changes)};}catch(e){return {ok:false,error:e.message};}});
ipcMain.handle('bridge:settingsSave', async (_event, settings) => { try { if(!isSmoke&&settings?.general?.shortcut!==undefined)await pluginController.host.request({command:'pluginShortcut',shortcut:settings.general.shortcut});return {ok:true,settings:await writeBridgeSettings(settings)}; } catch(e) {return {ok:false,error:e.message};} });
ipcMain.handle('data:stats',()=>({ok:true,...resultStore.stats()}));
// 用户反馈：生成出来的东西存在哪，要能在设置里直接打开，自己看着清理，别让它越堆越多。
// 只暴露这三个本插件自己写的目录；不返回任何用户文档路径。
ipcMain.handle('data:folders',()=>({ok:true,folders:[
  {id:'results',label:'结果与截图缓存',path:path.join(app.getPath('userData'),'result-cache')},
  {id:'images',label:'生图任务文件',path:path.join(isSmoke?app.getPath('userData'):pluginDataRoot,'image-jobs')},
  {id:'root',label:'插件数据目录（配置/日志）',path:isSmoke?app.getPath('userData'):pluginDataRoot},
]}));
ipcMain.handle('data:clear',()=>{ imageGeneration?.clear(); const stats=resultStore.clear(); sendToAllWindows('data:cleared',stats); return {ok:true,...stats}; });
ipcMain.handle('data:policy',async(_event,options)=>{ const settings=await writeBridgeSettings({retention:policy(options)}); return {ok:true,policy:settings.retention}; });
ipcMain.handle('check:compare', async (_event, payload) => {
  try {
    return await checkCompare(payload);
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
});
ipcMain.handle('proof:defaultPrompt',()=>proofPrompt(true));
ipcMain.handle('ocr:defaultPrompt',()=>ocrPrompt());
// 校对设置折叠里的占位提示词。check.prompt 这个字段第四轮就留着了，一直没有入口。
ipcMain.handle('check:defaultPrompt',()=>require('./plugin/ai-check').checkPrompt(''));
ipcMain.handle('proof:testProvider', () => testProofProvider());
ipcMain.handle('proof:getLastResult', () => resultStore?.entries.filter(e=>e.kind==='proof').slice(-1)[0] || null);
ipcMain.handle('imagegen:options',(_event,size)=>{try{assertSettingsReady();const cfg=resolveModel(readBridgeSettings(),'imagegen');return {ok:true,model:cfg.model,protocol:cfg.protocol,...require('./plugin/image-options').imageOptions(cfg.model,size||'1K')};}catch(error){return {ok:false,error:error.message};}});
ipcMain.handle('ocr:testLatency', (_event, payload) => latencyProbe(payload?.apiUrl || ''));
ipcMain.handle('ocr:captureRecognize', () => captureAndRecognizeOcr());
ipcMain.handle('proof:captureSelection', () => captureProofSelection());
const {firstTokenLatency}=require('./plugin/model-latency');
const modelLatencyBusy=new Set();
ipcMain.handle('modelhub:latency',async(event,payload)=>{const id=event.sender.id;if(modelLatencyBusy.has(id))return {ok:false,error:'正在测试，请稍候'};modelLatencyBusy.add(id);try{return {ok:true,...await firstTokenLatency(payload)};}catch(e){return {ok:false,error:e.message};}finally{modelLatencyBusy.delete(id);}});
ipcMain.handle('modelhub:list',async(_e,payload)=>{try{return {ok:true,...await listModels(payload)};}catch(e){return {ok:false,error:e.message};}});
ipcMain.handle('engine:listModels', (_event, payload) => listEngineModels(payload));
ipcMain.handle('clipboard:writeText', (_event, text) => {
  clipboard.writeText(String(text || ''));
  return { ok: true };
});
ipcMain.handle('app:setTopmost', (_event, topmost) => {
  const value = false; // The native owner keeps the window above CDR, never above unrelated apps.
  mainWindow?.setAlwaysOnTop(value);
  return { ok: true, topmost: value };
});
ipcMain.handle('app:quit', (event) => {
  const entry=featureWindows.get(keyForEvent(event));
  if(entry)hideFeatureEntry(entry);
  else {mainWindow?.hide();mainWindow?.setSkipTaskbar(true);}
});
// P3: only ever invoked by electron/renderer/dock.html's chrome view, which only ever
// exists when dockManager is non-null — the `if(!dockManager)` guards are defensive, not
// load-bearing. Every handler resolves "which group is this?" from the SENDING chrome
// webContents, not from any key the renderer might claim, so a chrome view can only ever
// act on its own container.
function dockGroupForEvent(event){
  const groupId=dockManager?.groupIdForChromeWebContentsId(event.sender.id);
  return groupId?dockManager.store.groups.get(groupId):null;
}
function dockGroupAnchorForEvent(event){
  return dockGroupForEvent(event)?.active||null; // any live member of the group works as the anchor key
}
ipcMain.handle('dock:activate',(_event,key)=>{if(!dockManager)return{ok:false};dockManager.showKey(key,{focus:true});return{ok:true};});
// 第四轮 N2：标签名右边的 ✕（对应这条 hide 调用）已经从 UI 上去掉——关闭统一走条右上角
// 的「— ✕」（dock:closeWindow）。这个处理器本身连同 E1 写的"组合中关这一个/solo 隐藏
// 整窗"分流逻辑原样保留，只是暂时没有 UI 入口，别当死代码删掉。
ipcMain.handle('dock:hide',(event,key)=>{
  if(!dockManager)return{ok:false};
  const group=dockGroupForEvent(event);
  if(!group||!group.order.includes(key))return{ok:false};
  // 组合中：✕ = 关闭这个功能（标签消失、通知 CDR），不是"隐藏整窗"。
  // solo：✕ = 隐藏窗口，保持工具栏重开的既有契约。
  if(group.order.length>1)retireFeatureWindow(key);
  else dockManager.hideKey(key);
  return{ok:true};
});
ipcMain.handle('dock:split',(_event,key)=>{if(!dockManager)return{ok:false};try{dockManager.splitOut(key,{bounds:restoreWindowBounds(readConfigFor(key).windowBounds,key)});return{ok:true};}catch(e){return{ok:false,error:e.message};}});
ipcMain.handle('dock:toggleMode',(event)=>{
  if(!dockManager)return{ok:false};
  const anchor=dockGroupAnchorForEvent(event);if(!anchor)return{ok:false};
  const group=dockManager.store.groupFor(anchor);
  dockManager.setMode(anchor,group?.mode==='stack'?'tabs':'stack');
  return{ok:true};
});
ipcMain.handle('dock:reorder',(event,order)=>{
  if(!dockManager||!Array.isArray(order))return{ok:false};
  const anchor=dockGroupAnchorForEvent(event);if(!anchor)return{ok:false};
  try{dockManager.reorder(anchor,order);return{ok:true};}catch(e){return{ok:false,error:e.message};}
});
ipcMain.handle('dock:listOpenKeys',(event)=>{
  if(!dockManager)return[];
  const anchor=dockGroupAnchorForEvent(event);if(!anchor)return[];
  return dockManager.listOpenKeys(anchor);
});
ipcMain.handle('dock:setMembership',(event,key,inGroup)=>{
  if(!dockManager)return{ok:false};
  const anchor=dockGroupAnchorForEvent(event);if(!anchor||key===anchor)return{ok:false};
  try{
    if(inGroup)dockManager.mergeInto(anchor,key);
    else dockManager.splitOut(key,{bounds:restoreWindowBounds(readConfigFor(key).windowBounds,key)});
    return{ok:true};
  }catch(e){return{ok:false,error:e.message};}
});
ipcMain.handle('dock:applyStackRatio',(event,ratios)=>{
  if(!dockManager||!Array.isArray(ratios))return{ok:false};
  const anchor=dockGroupAnchorForEvent(event);if(!anchor)return{ok:false};
  dockManager.applyStackRatio(anchor,ratios);
  return{ok:true};
});
// C3: cross-window drag. The chrome view streams pointer screen coordinates here; the
// main process — not the renderer — decides what's under them (dockManager.hitTest) and
// what a drop does (dockManager.applyDrop), since only the main process can see every
// container's real screen bounds across window boundaries. `key` is only ever trusted
// once verified to belong to the SENDING chrome view's own group (dockGroupForEvent) —
// a chrome view could otherwise claim any key and move windows it doesn't own.
let dockDragHint=null; // {groupId, zone} — the last hint actually sent, so we only send on change
function sendDockDropHint(groupId,payload){
  const chrome=dockManager?.chromeViews.get(groupId);
  if(chrome&&!chrome.webContents.isDestroyed())chrome.webContents.send('dock:dropHint',payload);
}
function clearDockDragHint(){
  if(dockDragHint)sendDockDropHint(dockDragHint.groupId,{active:false});
  dockDragHint=null;
}
ipcMain.handle('dock:dragDrop',(event,payload)=>{
  if(!dockManager)return{ok:false};
  const group=dockGroupForEvent(event);
  clearDockDragHint();
  if(!group||!group.order.includes(payload?.key))return{ok:false};
  const x=Number(payload.x)||0,y=Number(payload.y)||0;
  const hit=dockManager.hitTest(x,y,{excludeGroupId:group.id});
  try{return dockManager.applyDrop(payload.key,hit,{x,y,whole:!!payload.whole});}catch(e){return{ok:false,error:e.message};}
});
ipcMain.handle('dock:dragCancel',()=>{clearDockDragHint();dockManager?.endDragHitTest();return{ok:true};});
// Right-click fallback (C3 point 6) for a drag gesture unverified against real CDR:
// a native Menu, built and popped by the main process — not rendered inside any view —
// so it works even if the drag never does.
// E5: shared by both the tab-specific menu (dock:tabContextMenu, `key` given — includes
// 拆出) and the empty-space fallback (dock:barContextMenu, `key` omitted) so the
// two never drift out of sync — every "全部关闭"/"设置" appended to one is on the other.
// 第四轮 O1：去掉了"与…组合"这个弹出的功能列表——dockManager.listOpenKeys() 方法和
// dock:listOpenKeys / dock:setMembership 两个 IPC 原样保留（dock-ui.js 里 listOpenKeys
// 还有断言），只是这里不再用它们拼菜单了。
// 第五轮 S1：设置/全部关闭挪到 CDR 顶部工具栏（S2），这里只剩"拆出为独立窗口"
// （仅 group 成员 > 1 时出现）——dock 条几乎全是内容区，右键菜单不该重复顶部工具栏的项。
function buildDockMenu(group,key){
  const template=[];
  if(key&&group.order.length>1){
    template.push({label:'拆出为独立窗口',click:()=>{try{dockManager.splitOut(key,{bounds:restoreWindowBounds(readConfigFor(key).windowBounds,key)});}catch{}}});
  }
  return template;
}
ipcMain.handle('dock:tabContextMenu',(event,key)=>{
  if(!dockManager)return{ok:false};
  const group=dockGroupForEvent(event);
  if(!group||!group.order.includes(key)){console.warn('dock:tabContextMenu 没找到 group（key='+key+'）');return{ok:false};}
  const template=buildDockMenu(group,key);
  // 第五轮 S1：设置/全部关闭挪到 CDR 顶部工具栏之后，solo 窗口的这个菜单会是空的——
  // 空菜单 popup 出来是一个空白小方块，不如什么都不弹。
  if(!template.length)return{ok:true};
  const container=dockManager.containers.get(group.id);
  try{Menu.buildFromTemplate(template).popup(container?{window:container}:undefined);}
  catch(e){console.error('dock 菜单弹出失败：',e);return{ok:false,error:e.message};}
  return{ok:true};
});
ipcMain.handle('dock:barContextMenu',(event)=>{
  if(!dockManager)return{ok:false};
  const group=dockGroupForEvent(event);
  if(!group){console.warn('dock:barContextMenu 没找到 group');return{ok:false};}
  const template=buildDockMenu(group,null);
  if(!template.length)return{ok:true};
  const container=dockManager.containers.get(group.id);
  try{Menu.buildFromTemplate(template).popup(container?{window:container}:undefined);}
  catch(e){console.error('dock 菜单弹出失败：',e);return{ok:false,error:e.message};}
  return{ok:true};
});
// E2: no system title bar to drag by — the chrome view's grip streams pointer screen
// coordinates here and the main process moves the real container. `groupId` is captured
// at drag-start from the SENDING chrome webContents (dockGroupForEvent), never trusted
// from the renderer afterward, so a drag can only ever move its own container.
let dockWindowDrag=null; // {groupId, startPointer:{x,y}, startBounds}
ipcMain.handle('dock:windowDragStart',(event,payload)=>{
  if(!dockManager)return{ok:false};
  const group=dockGroupForEvent(event);
  const container=group&&dockManager.containers.get(group.id);
  if(!container||container.isDestroyed())return{ok:false};
  dockWindowDrag={groupId:group.id,startPointer:{x:Number(payload?.x)||0,y:Number(payload?.y)||0},startBounds:container.getBounds()};
  dockManager.beginDragHitTest();   // 第七轮 C6：拖拽期间用容器几何快照，见 dock.js hitTest
  // 第六轮 AA6：收起状态下用户把这条标题条拖走了 = 他想让它待在别处。解除吸附，别在他
  // 拖的时候跟他抢位置；下一次收起再重新吸附到左下角。
  dockManager.unpinCollapsed(group.id);
  return{ok:true};
});
ipcMain.handle('dock:windowDragMove',(event,payload)=>{
  if(!dockManager||!dockWindowDrag)return{ok:false};
  const group=dockGroupForEvent(event);
  if(!group||group.id!==dockWindowDrag.groupId)return{ok:false};
  const container=dockManager.containers.get(group.id);
  if(!container||container.isDestroyed())return{ok:false};
  const {startBounds,startPointer}=dockWindowDrag;
  const x=Number(payload?.x)||0,y=Number(payload?.y)||0;
  container.setBounds({...startBounds,x:startBounds.x+(x-startPointer.x),y:startBounds.y+(y-startPointer.y)});
  // 第四轮 N3：拖动一律是整窗移动，落点提示由这里顺带做一次 hitTest 并下发，只在变化
  // 时才发。（旧的"只拖一个标签"路径 dock:dragMove 已随本轮删除，没有调用者。）
  const hit=dockManager.hitTest(x,y,{excludeGroupId:group.id});
  const changed=hit?(dockDragHint?.groupId!==hit.groupId||dockDragHint?.zone!==hit.zone):!!dockDragHint;
  if(changed){
    clearDockDragHint();
    if(hit){sendDockDropHint(hit.groupId,{active:true,zone:hit.zone});dockDragHint=hit;}
  }
  return{ok:true};
});
ipcMain.handle('dock:windowDragEnd',()=>{dockWindowDrag=null;dockManager?.endDragHitTest();return{ok:true};});
// H2: 条上的「— ✕」两个按钮。最小化整条 bar 现在都能拖，抓手（.dock-grip）已经没有存在
// 必要，被这两个按钮取代。
// 第五轮 Q4：这条 IPC 名字保留（dock-preload/dock.html 都在用），语义从"系统最小化"
// 改成"收起/展开标签条"——理由见 dock.js toggleCollapse 的注释。
ipcMain.handle('dock:minimize',(event)=>{
  if(!dockManager)return{ok:false};
  const group=dockGroupForEvent(event);
  if(!group)return{ok:false};
  return{ok:dockManager.toggleCollapse(group.order[0])};
});
ipcMain.handle('dock:closeWindow',(event)=>{
  if(!dockManager)return{ok:false};
  const group=dockGroupForEvent(event);
  if(!group)return{ok:false};
  // 组合在一起才同步关闭：这个 group 的所有成员一起隐藏，工具栏再点还能秒开。标签上
  // 那个 ✕（dock:hide）仍然只关那一个功能，不受影响。
  // 第五轮 Q1：走 hideGroup，别再按成员循环 hideFeatureEntry（见 dock.js hideGroup 注释）。
  for(const k of [...group.order])saveWindowStateFor(k);
  dockManager.hideGroup(group.order[0]);
  return{ok:true};
});
ipcMain.handle('dialog:openMainDraft', async () => {
  const result = await dialog.showOpenDialog(dialogParent(), {
    title: '选择主稿（可多选）',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: '主稿', extensions: ['txt', 'csv', 'xlsx', 'xls', 'pdf', 'docx'] }],
  });
  return result.canceled ? [] : result.filePaths;
});
// 校对的"另选一个校对稿文件"和生图的"从磁盘选图"两条入口早就没有了（校对读的是 CDR
// 文本 + 主稿，图来自截图），对应的 dialog:openCompareDrafts / dialog:openImages 两个
// handler 和 preload 上的桥一起删掉。
ipcMain.handle('dialog:openOutputDirectory', async () => {
  const result = await dialog.showOpenDialog(dialogParent(), {
    title: '选择输出文件夹',
    properties: ['openDirectory', 'createDirectory'],
  });
  return result.canceled || !result.filePaths?.[0] ? { ok: false, canceled: true } : { ok: true, dir: result.filePaths[0] };
});
ipcMain.handle('dialog:saveText', async (_event, payload) => {
  const result = await dialog.showSaveDialog(dialogParent(), {
    title: payload?.title || '导出文本',
    defaultPath: payload?.defaultPath || 'result.txt',
    filters: [{ name: 'Text', extensions: ['txt'] }],
  });
  if (result.canceled || !result.filePath) return { ok: false, canceled: true };
  // 第七轮 D4：handler 本来就是 async，没有理由用同步写占住主进程。
  await fs.promises.writeFile(result.filePath, String(payload?.text || ''), 'utf8');
  return { ok: true, path: result.filePath };
});
ipcMain.handle('shell:openPath', async (_event, targetPath) => shell.openPath(targetPath));
// 第七轮 H1：最近的识别/校对失败。用来回答"失败率高到底是代码还是 API"——
// 一眼能看出是不是集中在 429（限流）、401（密钥）还是超时。
ipcMain.handle('data:failures', async (_event, limit) => { try { return readFailures(Math.max(1,Math.min(200,Number(limit)||30))); } catch (error) { return {ok:false,error:error.message}; } });

app.whenReady().then(async () => {
  if (!singleInstance) return;
  if (!isSmoke && (!hostPid || !/^[a-f0-9]{32}$/.test(sessionToken||''))) return;
  if (isSmoke) app.setPath('userData',fs.mkdtempSync(path.join(app.getPath('temp'),'cdr-tools-smoke-')));
  fs.mkdirSync(isSmoke?app.getPath('userData'):pluginDataRoot,{recursive:true});
  Menu.setApplicationMenu(null);
  app.setAppUserModelId('com.local.cdrtools.plugin');
  // 第六轮 V1：readBridgeSettings 现在默认就不做同步解密（原来只有这里的 allowColdDefault
  // 走后台解密那条路），所以这个参数没有存在意义了。
  resultStore = new ResultStore(path.join(app.getPath('userData'),'result-cache'),readBridgeSettings().retention);
  if(dockEnabledAtStartup()){
    dockManager=createDockManager({
      BaseWindow,WebContentsView,
      resolveIconPath,
      contentHtmlPath:path.join(__dirname,'renderer','index.html'),
      contentPreloadPath:path.join(__dirname,'preload.js'),
      chromeHtmlPath:path.join(__dirname,'renderer','dock.html'),
      chromePreloadPath:path.join(__dirname,'dock-preload.js'),
      isSmoke,
      isQuitting:()=>isQuitting,
      retireFeatureWindow,
      onGroupsChanged:saveDockGroupsSnapshot,
      onContainerChanged:keys=>{for(const key of keys)rebindWindowHandle(key);},
      onWakePoll:wakePolling,
      // 第七轮 C7：只有台架跑起来时才装那条测试专用的合并触发钩子，见 dock.js 0x8004。
      testHooks:process.env.CDR_TOOLS_TEST_DOCK_ENABLED==='1',
      // 第六轮 Y2：CDR 的界面线程还活着吗（最近一次收到回应的时间戳），以及"请 CDR 自己
      // 把这个窗口提到前台"——运行时这边不碰激活链。
      hostResponsive:()=>!!pluginController?.host.responsive(),
      requestHostFocus:key=>pluginController?.host.request({command:'pluginFocus'},key),
      // 第六轮 AA2/AA4：收起的标题条吸附在 CDR 主窗客户区的左下角；拿不到矩形时退回屏幕
      // 工作区（screen）。hostRect 由 pluginState 顺带下发，见 hostStateTick。
      screen,
      hostRect:()=>lastHostRect,
    });
    // 第七轮 C4：后台标签 15 分钟没被看过就回收掉它的渲染进程（非 dock 的窗口一直有这条
    // 策略，见 window-lifecycle.js 的 IDLE_RECYCLE_MS；dock 模式绕开了它，一直没有）。
    dockManager.startIdleSweep();
  }
  pluginController = attach({app,ipcMain,dialog,getWindow:()=>mainWindow,keyForEvent,root:ROOT_DIR});
  pluginController.processArgs(process.argv);
  imageGeneration=attachImageGeneration({ipcMain,host:pluginController.host,settings:readBridgeSettings,root:path.join(isSmoke?app.getPath('userData'):pluginDataRoot,'image-jobs',String(hostPid||'smoke'),'shared'),nativeImage,dialog,nativeOf,getWindow:()=>liveWindow(featureWindows.get('imagegen')?.win)||liveWindow(mainWindow)});
  const initialSpec=pluginController.stateFor(windowKey).launch?{panel:pluginController.stateFor(windowKey).launch.panel,tool:pluginController.stateFor(windowKey).launch.tool,windowKey}:null;
  if (!isSmoke) {
    try { await pluginController.host.request({command:'pluginHello'}); }
    catch(e) { dialog.showErrorBox('CDR Tools 插件',e.message);app.exit(2);return; }
  }
  try{await createWindow(initialSpec);}catch(e){if(isSmoke){console.error(e);app.exit(1);return;}await pluginController.host.request({command:'pluginFault',error:'加载功能页面失败：'+e.message}).catch(()=>{});return;}
  if (!isSmoke) {
    try {
      await activateFeatureWindow(windowKey);
    } catch(e) {dialog.showErrorBox('CDR Tools 插件',e.message);app.exit(2);return;}
    // Windows process existence is read-only; it never starts or terminates CorelDRAW.
    const lifetime=setInterval(()=>{try{process.kill(hostPid,0);}catch{clearInterval(lifetime);isQuitting=true;app.quit();}},1500);
    lifetime.unref();
    // P4-2(d)-3: the main process's owner relationship with CDR's window (Docker.cs
    // SetOwner) can drag CDR's own input handling down if this thread stops pumping its
    // event loop for a while — a spawnSync somewhere, a big synchronous JSON parse, GC
    // pause. Log those so the next real "CDR looks frozen" report has direct evidence
    // instead of only a guess about which of P4-2's suspects it was.
    // 第六轮 V0：判据修正——`late` 是这一拍比预定的 HEARTBEAT_MS 晚了多少，才是真停顿；
    // 原来比的是 gap（两次 tick 的间隔，恒等于 5000），于是每 5 秒无条件记一条。
    const HEARTBEAT_MS=5000,LATE_MS=3000;
    // 启动时先给历史日志收尾：用户机器上那份已经长到 1.3MB 了。
    try{rotateStallLog(stallLogFile(),()=>{});}catch{}
    // 第六轮 Y7：主线程被同步调用占住时，下面这个 setInterval 是不会 fire 的——所以还要
    // 一条 worker 线程在旁边盯着（它不受主线程影响），到点了自己写日志、必要时用一个
    // 独立进程弹提示。CDR 工具栏上的「重启插件」跑在 CDR 的界面线程上，正是卡死时点不动
    // 的那一条，补不上；这条是不依赖 CDR 的另一条出路。
    try{startStallWatchdog({logFile:stallLogFile(),onProblem:line=>appendStallLog(new Date().toISOString()+' | '+line+String.fromCharCode(10))});}catch(error){appendStallLog(new Date().toISOString()+' | 看门狗启动失败 | '+error.message+String.fromCharCode(10));}
    // 第七轮 H5：再拉一个**进程外**的看门狗抓 minidump。exe 随安装包发在 resources 下；
    // 开发环境没编译过 native 时它不存在，startExternalWatchdog 会安静跳过。
    try{
      const watchdogExe=path.join(process.resourcesPath||'','CdrTools.Watchdog.exe');
      const started=startExternalWatchdog({logFile:stallLogFile(),exePath:watchdogExe,dumpDir:path.join(app.getPath('appData'),'CDRToolsPlugin','dumps')});
      appendStallLog(new Date().toISOString()+' | 独立看门狗'+(started?'已拉起':'未拉起（找不到 '+watchdogExe+'）')+String.fromCharCode(10));
    }catch(error){appendStallLog(new Date().toISOString()+' | 独立看门狗启动失败 | '+error.message+String.fromCharCode(10));}
    let lastHeartbeatAt=Date.now(),lastClock=clockSample();
    const heartbeat=setInterval(()=>{
      const now=Date.now(),late=now-lastHeartbeatAt-HEARTBEAT_MS,windowStart=lastHeartbeatAt;
      lastHeartbeatAt=now;
      const clock=clockSample(),delta=clockDelta(lastClock,clock);lastClock=clock;
      if(late<=LATE_MS)return;
      const visible=[...featureWindows.values()].filter(e=>!e.win.isDestroyed()&&e.win.isVisible()).length;
      // 第六轮 Y1：只报"晚了多久"是查不动的——真机上那条 75 秒的记录，最近同步点是 idle，
      // 三个时钟也没有，既分不出是谁卡的，也分不出是不是整台机器睡过去了。
      const mark=syncSnapshot(windowStart);
      appendStallLog(new Date().toISOString()
        +' | 主进程晚了 '+late+'ms'
        +' | '+delta.verdict+'（'+delta.text+'）'
        +' | 慢块='+mark.slow
        +' | 在途工作请求='+(pluginController?.host.workInFlight||0)
        +' | 功能窗口='+featureWindows.size+'（可见 '+visible+'）'
        +' | 渲染进程='+(app.getAppMetrics?.().length||0)
        +' | RSS='+Math.round(process.memoryUsage().rss/1048576)+'MB'
        +' | 当前同步点='+mark.current+(mark.currentMs?'（已 '+mark.currentMs+'ms）':'')+'\n');
    },HEARTBEAT_MS);
    heartbeat.unref();
  }
  if (isSmoke) require('../tests/electron-smoke').run(mainWindow,ROOT_DIR).then(()=>require('../tests/window-recovery-ui').run({createWindow,activateFeatureWindow,retireFeatureWindow,featureWindows,host:pluginController.host,toggleFeatureCollapse,collapsedBars,screen})).then(()=>require('../tests/dock-ui').run({createWindow,activateFeatureWindow,retireFeatureWindow,featureWindows,dockManager,host:pluginController.host,buildDockMenu})).then(()=>{require('../tests/data-isolation').verify(smokeRealDataRoot,smokeDataSnapshot);isQuitting=true;app.quit();}).catch(e=>{console.error(e);try{require('../tests/data-isolation').verify(smokeRealDataRoot,smokeDataSnapshot);}catch(isolationError){console.error(isolationError);}isQuitting=true;app.exit(1);});
  cleanupTimer=setInterval(()=>{const ids=resultStore.prune(); if(ids.length) sendToAllWindows('data:evicted',ids);},60000);
  cleanupTimer.unref();
  // 第六轮 V4：隐藏窗口的 LRU 回收。hideFeatureEntry 每次隐藏都会触发一次，这个定时器
  // 负责"隐藏很久之后才超时"的那部分（PARKED_IDLE_MS）。
  const parkTimer=setInterval(trimParkedWindows,60000);
  parkTimer.unref?.();
  const settings = readBridgeSettings();
  registerSnipHotkey(settings);
  registerToolHotkeys(settings);
});
// Register a created window with the CDR host and start its state polling. The
// pluginState response may carry "spawn" entries: features the host wants this
// shared backend to open as additional windows.
async function activateFeatureWindow(key){
  const entry=featureWindows.get(key);if(!entry)return;
  if(entry.activating)return entry.activating;
  if(entry.registered)return;
  entry.activating=withTimeout(15000,()=>registerFeatureWindow(key,entry),'功能窗口激活超时');
  try{await entry.activating;entry.registered=true;trimLiveWindows(key);}
  catch(error){
    entry.registered=false;
    // 第五轮 R3：注册没成功的窗口是个半开的壳——页面在，CDR 侧 Views[key].Handle 还是 0，
    // 工具栏再点只会重投递 spawn，用户看到的是"点了没反应"。直接回收掉，让下一次点击从
    // 干净状态重来；原因照旧抛给调用方（spawn 循环会 pluginFault 报给用户）。
    try{retireFeatureWindow(key,{force:true});}catch{}
    throw error;
  }
  finally{entry.activating=null;}
}
let sharedPollTimer=null,sharedPolling=false,pollStartedAt=0,pollWatchdog=null,lastSettingsPollAt=0,wakeRequested=false;
// 第六轮 AA4：CDR 主窗的屏幕矩形，由 pluginState 顺带下发。只有"有收起的窗口"时才会用到
// （dock.reanchorCollapsed 自己会在没有收起窗口时立刻返回），所以平时零成本。
let lastHostRect=null,lastHostRectKey='';
// 第七轮 E2：CDR 侧是 GetWindowRect(hostWindow) 出来的**物理像素**（Docker.cs 的
// pluginState），而 Electron 的 setBounds / getBounds 用的是 **DIP**。两者之间一直没有
// 换算——缩放 100% 的屏幕上两者恰好相等，所以一直没暴露；到了 150% / 200% 的屏幕上，
// 收起的标题条会按 1.5 / 2 倍的坐标去摆，直接飞出屏幕。
// screenToDipRect 是 Windows 专有的，非 Windows 或老版本上拿不到就原样返回。
function hostRectToDip(rect){
  if(!rect)return rect;
  try{
    if(typeof screen.screenToDipRect!=='function')return rect;
    const dip=screen.screenToDipRect(null,{x:rect.x,y:rect.y,width:rect.width,height:rect.height});
    return dip&&dip.width>0?dip:rect;
  }catch{return rect;}
}
const spawningKeys=new Set();
// P4-1: CDR-side Views entries that this process has no window for. Reached when a
// window is recycled (LRU / idle timeout) and either the pluginClosed notice from
// retireFeatureWindow was dropped (queue backlog past its 10s expiry) or CDR's
// pluginState simply hasn't caught up yet. Left unreconciled, the next toolbar click
// PostMessages a stale (possibly HWND-recycled) handle and silently does nothing.
const orphanPending=new Set();
const orphanRetry=new Map(); // key -> handle string, from a retireFeatureWindow whose pluginClosed failed
// P1-3: poll faster only while it's likely to matter. A visible window polls at
// 1000ms; everything hidden backs off to 2000ms. (A further "no change for N ticks"
// backoff to 3000ms was tried and reverted: Electron being idle does not mean CDR is
// idle — a user clicking the CDR toolbar shows up here as "nothing changed yet" right
// up until the poll that finally sees it, so that backoff made toolbar clicks feel
// laggy — CDR's own action-to-reaction latency, not a background CPU saving worth it.)
function nextPollInterval(){
  const anyVisible=[...featureWindows.values()].some(e=>!e.win.isDestroyed()&&e.win.isVisible());
  // 按下快捷键、打开新功能、重投递、全部关闭——这几条都由 CDR 侧 WakeRuntime（WM 0x8003）
  // 立刻推过来（见 wakePolling），轮询只兜底主题变化和陈旧视图对账，不必再每半秒跑一次。
  return anyVisible?1000:2000;
}
function wakePolling(){
  if(sharedPolling){wakeRequested=true;return;} // 本轮已在飞：让 finally 立刻再排一次。
  if(!sharedPollTimer)return; // 轮询还没起来（第一个窗口注册时才启动），它自己会排第一拍。
  clearTimeout(sharedPollTimer);
  sharedPollTimer=setTimeout(hostStateTickRef,0);
  sharedPollTimer.unref?.();
}
let hostStateTickRef=null;
// 第五轮 Q3：组合/拆分会换掉一个功能所在的容器窗口。pluginWindow 是唯一会执行
// SetOwner(hwnd, CDR主窗) 并写 Views[key].Handle 的地方，原来一辈子只发一次，于是：
// 合并后 CDR 握着一个已销毁的 HWND；拆分后 CDR 握着的旧容器还活着、装的却是别的功能，
// 工具栏点这个功能弹出来的是别人；而且新容器不是属窗，会沉到 CDR 背后、CDR 最小化后
// 还赖在桌面上。容器一变就补一次注册。
const rebinding=new Set();
// 一个 key 快速连续换两次容器（比如合并后立刻又被拖去拆分）时，第二次调用会撞上第一次
// 还没返回的往返请求，被 rebinding 挡住——如果直接丢弃，entry.boundHandle 最终停在第一次
// 的目标上，而 key 实际已经在第二次换到的容器里，且如果第一次和更早一次的目标恰好是
// 同一个容器（例如反复合并回同一个窗口），"目标没变"的短路会让第二次换容器永远补不上
// 这次注册。用一个"还欠一次检查"标记，等第一次的往返完成后再补跑一次，而不是丢弃。
const rebindPending=new Set();
function rebindWindowHandle(key){
  const entry=featureWindows.get(key);
  if(!entry||entry.win.isDestroyed()||!entry.registered)return;
  if(rebinding.has(key)){rebindPending.add(key);return;}
  let raw=null;
  try{raw=entry.win.getNativeWindowHandle();}catch{return;}
  if(!raw)return;
  const handle=(raw.length===8?raw.readBigUInt64LE():BigInt(raw.readUInt32LE())).toString();
  if(entry.boundHandle===handle)return;   // 没换容器就别浪费一次往返
  rebinding.add(key);
  pluginController?.host.request({command:'pluginWindow',pid:process.pid,handle},key)
    .then(state=>{entry.boundHandle=handle;pluginController.updateLaunch(state,key,entry.win);})
    // 失败不致命也不重试：下一次工具栏点击会走 Docker.cs 的 !LiveHandle 重投递自愈。
    .catch(()=>{})
    .finally(()=>{rebinding.delete(key);if(rebindPending.delete(key))rebindWindowHandle(key);});
}
async function registerFeatureWindow(key,entry){
  // Requests that carry no explicit key are stamped with the host's primary window;
  // keep that pointing at a live window so capture/execute never target a recycled one.
  pluginController.host.windowKey=key;
  const handle=entry.win.getNativeWindowHandle();
  const handleStr=(handle.length===8?handle.readBigUInt64LE():BigInt(handle.readUInt32LE())).toString();
  const state=await pluginController.host.request({command:'pluginWindow',pid:process.pid,handle:handleStr},key);
  entry.boundHandle=handleStr;   // 第五轮 Q3
  pluginController.updateLaunch(state,key,entry.win);
  // Notify Chromium itself, not just Win32 ShowWindow. The HWND is already a CDR child.
  entry.lifecycle.reveal();
  entry.win.webContents.invalidate();
  entry.openRevision=state.revision;entry.lastState=JSON.stringify(state);
  // 排在窗口显示之后：预热只是让第一次截图快一点，不该占用打开窗口这条路径。
  if(CAPTURE_FEATURE_KEYS.has(key))setTimeout(warmSnipWindow,0).unref?.();
  if(sharedPollTimer||sharedPolling)return;
  const hostStateTick=async()=>{
    sharedPollTimer=null;
    if(sharedPolling)return;sharedPolling=true;pollStartedAt=Date.now();
    let changed=false;
    try {
      // Retry any pluginClosed that retireFeatureWindow couldn't deliver (CDR busy past
      // the stateQueue's 10s expiry). Cheap fire-and-forget: succeeds and clears itself
      // once CDR is free, never blocks this tick.
      for(const [retryKey,retryHandle] of orphanRetry){
        pluginController.host.request({command:'pluginClosed',handle:retryHandle},retryKey)
          .then(()=>orphanRetry.delete(retryKey)).catch(()=>{});
      }
      const live=[...featureWindows].find(([,e])=>e.registered&&!e.win.isDestroyed());
      if(!live)return;
      const [pollKey,pollEntry]=live;
      const next=await pluginController.host.request({command:'pluginState'},pollKey);
      // Spawning a window can hang (a stuck renderer, a dead activation). Fire each
      // spawn as its own untracked task so one bad spawn never blocks this tick's
      // finally from running, which is what keeps sharedPolling from ever unsticking.
      for(const spawn of next?.spawn||[]){
        const spawnKey=spawn?.windowKey;
        if(!spawnKey||spawningKeys.has(spawnKey))continue;
        changed=true;
        spawningKeys.add(spawnKey);
        (async()=>{
          try{
            await createWindow(spawn);
            const target=featureWindows.get(spawnKey);
            if(target&&!target.activating)target.registered=false;
            await activateFeatureWindow(spawnKey);
          }catch(e){
            pluginController?.host.request({command:'pluginFault',error:'打开功能窗口失败：'+(e.message||e)},spawnKey).catch(()=>{});
          }finally{
            spawningKeys.delete(spawnKey);
          }
        })();
      }
      // L2: CDR 工具栏右键「全部关闭」通过同一条 pluginState 轮询下发，复用 E5 那套隐藏
      // （不销毁）语义，工具栏点一下还能秒开。
      if(Array.isArray(next?.closeKeys)&&next.closeKeys.length)closeAllFeatureWindows();
      // 第六轮 AA4：CDR 主窗挪了/缩放了，收起的标题条要跟着回到它的左下角。
      if(next?.hostRect&&next.hostRect.width>0){
        // 比较用原始物理值（CDR 发什么就是什么），存下来的是换算过的 DIP。
        const rectKey=[next.hostRect.x,next.hostRect.y,next.hostRect.width,next.hostRect.height].join(',');
        if(rectKey!==lastHostRectKey){lastHostRectKey=rectKey;lastHostRect=hostRectToDip(next.hostRect);dockManager?.reanchorCollapsed();reanchorCollapsedBars();}
      }
      const states=next.windows||{[pollKey]:{...next,spawn:undefined}};
      for(const [stateKey,state] of Object.entries(states)){
        const target=featureWindows.get(stateKey);
        if(!target||target.win.isDestroyed()){
          // CDR's Views still carries a window for this key that this process doesn't
          // have. Tell it once so Open() retires the stale entry instead of PostMessage-ing
          // a dead (or HWND-recycled) handle forever. No `handle` field means Docker.cs's
          // pluginClosed branch removes the entry unconditionally.
          if(!orphanPending.has(stateKey)){
            orphanPending.add(stateKey);
            pluginController.host.request({command:'pluginClosed'},stateKey)
              .finally(()=>orphanPending.delete(stateKey)).catch(()=>{});
          }
          continue;
        }
        orphanPending.delete(stateKey);
        if(Number(state.revision)>Number(target.openRevision??-1)){target.openRevision=state.revision;target.lifecycle.reveal();}
        const serialized=JSON.stringify(state);
        if(serialized!==target.lastState){target.lastState=serialized;changed=true;pluginController.updateLaunch(state,stateKey,target.win);}
      }
      // readBridgeSettings() has an mtime cache, but statSync() itself still runs every
      // call; throttle this poll's copy to once per 2s instead of every tick.
      // 而且它每次都要 structuredClone 一整份设置——绝大多数轮询里配置文件根本没动过，
      // 那份深拷贝直接被丢掉。先只 stat 一下比对时间戳，真的变了才读+广播。
      // 第七轮 F1：每一拍问一次 CDR 的界面线程忙不忙。不 await——它只负责把结果缓存
      // 到 host.health 上，给 responsive() 用；这一拍拿不到就下一拍再说。
      pluginController.host.pollHealth().catch(()=>{});
      if(Date.now()-lastSettingsPollAt>=2000){
        lastSettingsPollAt=Date.now();
        if(bridgeSettingsStamp()!==lastSentSettings){
          const updated=readBridgeSettings();
          if(settingsStamp!==lastSentSettings){lastSentSettings=settingsStamp;sendToAllWindows('plugin:settings',updated);}
        }
      }
    }
    catch {}finally{
      sharedPolling=false;
      const wake=wakeRequested;wakeRequested=false;
      sharedPollTimer=setTimeout(hostStateTick,wake?0:nextPollInterval());sharedPollTimer.unref?.();
    }
  };
  hostStateTickRef=hostStateTick;
  // Watchdog: if some future await inside hostStateTick ever hangs anyway, force the
  // polling loop back to life after 20s instead of leaving every window's toolbar dead.
  if(!pollWatchdog){
    pollWatchdog=setInterval(()=>{
      if(sharedPolling&&Date.now()-pollStartedAt>20000){
        sharedPolling=false;
        clearTimeout(sharedPollTimer);
        sharedPollTimer=setTimeout(hostStateTick,500);
        sharedPollTimer.unref?.();
      }
    },5000);
    pollWatchdog.unref?.();
  }
  sharedPollTimer=setTimeout(hostStateTick,500);sharedPollTimer.unref();
}

app.on('second-instance',(_event,args)=>{pluginController?.processArgs(args);});

app.on('window-all-closed', (event) => {
  event.preventDefault();
});

app.on('before-quit', () => {
  saveWindowState();
  imageGeneration?.close();
  clearInterval(cleanupTimer);
  resultStore?.clear();
  isQuitting = true;
  globalShortcut.unregisterAll();
});
