const tabs = [
  { id: 'calc', label: '计算' },
  { id: 'check', label: '校对' },
  { id: 'proof', label: '图校' },
  { id: 'ocr', label: 'OCR' },
];

let activeTab = 'calc';
let lastMainTab = 'calc';
let appConfig = {};
let bridgeSettings = {};
let proofSeq = 0;
let mainDraftPaths = [];
let missingItems = [];
let missingIndex = -1;
let lastCheckResult = null;
let lastCheckReportText = '';
let lastLayoutResult = null;
let lastCalcResult = null;
let soundPreviewTimer = null;
let ocrResults = [];
let localDataGeneration = 0;
let currentCdrText = false;
let currentCdrSnapshot=null;
let checkRevision=0;
const earlyProofResults=new Map();
// 连续截图时，pendingId → 已创建的“截图 N”块，结果回来后逐张更新，不会错位。
const pendingProofBlocks = new Map();
let ocrSeq = 0;
let ocrComposing = false, ocrRenderPending = false;
const earlyOcrResults=new Map();
// 连续截图时，pendingId → ocrResults 数组里的占位项（对象引用，直接改字段即可）。
const pendingOcrEntries = new Map();

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

async function init() {
  // 两趟 IPC 互不依赖，一起发：窗口打开时少等一个往返。
  const [config, settingsResult] = await Promise.all([
    window.cdrBridge.readConfig(),
    window.cdrBridge.settingsGet(),
  ]);
  appConfig = config;
  bridgeSettings = settingsResult?.settings || defaultBridgeSettings();
  renderTabs();
  bindEvents();
  applyConfig(appConfig, bridgeSettings);
  activateTab(tabs.some((tab) => tab.id === appConfig.selectedTab) ? appConfig.selectedTab : 'calc');
  setupCalcSplitter();
  // 截图识别快捷键的结果由主进程推送到 OCR 窗口。
  window.cdrBridge.onOcrSnipResult?.(({payload,error})=>{
    activateTab('ocr',false);
    if(error)setOcrNotice(`截图识别失败: ${error}`,'bad');
    else if(payload)appendOcrResult(payload);
  });
  window.cdrBridge.onProofResult?.(handleProofResult);
  window.cdrBridge.onOcrResult?.(handleOcrResult);
  window.cdrBridge.onProofProgress?.(value=>{const p=pendingProofBlocks.get(value.pendingId);if(p)p.block.querySelector('.muted-line').textContent=(value.state==='queued'?'等待前一张完成':'正在请求模型校对')+' · '+Math.round(value.elapsedMs/1000)+' 秒';});
  $('#proofPromptInput').value=bridgeSettings.proof?.prompt||'';
  // 设置折叠统一成「标签在左、控件占满整行」，这一项也跟着用 .prompt-line；
  // 越细致越慢也越贵，这句说明留在 title 上。
  $('#proofTimeoutInput').closest('label').insertAdjacentHTML('beforebegin','<label class="prompt-line" title="推理强度：越细致越慢、也越贵"><span>推理强度</span><select id="proofSpeed"><option value="low">快速</option><option value="medium">标准</option><option value="high">细致</option></select></label>');$('#proofSpeed').value=bridgeSettings.proof?.reasoningEffort||'low';
  $('#proofTimeoutInput').value=bridgeSettings.proof?.timeoutSeconds||90;
  $('#proofConcurrencyInput').value=bridgeSettings.proof?.concurrency||3;
  $('#proofPromptSave').onclick=async()=>{const r=await window.cdrBridge.settingsSave({proof:{reasoningEffort:$('#proofSpeed').value,prompt:$('#proofPromptInput').value,timeoutSeconds:Math.max(15,Math.min(180,Number($('#proofTimeoutInput').value)||90)),concurrency:clampNumber($('#proofConcurrencyInput').value,1,5,3)}});$('#proofPromptStatus').textContent=r?.ok?'已保存，下次截图生效':r?.error||'保存失败';updatePromptFoldTail('proof');};
  $('#proofPromptReset').onclick=async()=>{$('#proofPromptInput').value='';await $('#proofPromptSave').onclick();};
  window.cdrBridge.proofDefaultPrompt?.().then(text=>{$('#proofPromptInput').placeholder=text;});
  $('#ocrPromptInput').value=bridgeSettings.ocr?.prompt||'';
  $('#ocrPromptSave').onclick=async()=>{const r=await window.cdrBridge.settingsSave({ocr:{prompt:$('#ocrPromptInput').value,timeoutSeconds:clampNumber($('#ocrTimeoutInput').value,10,600,120)}});if(r?.ok)bridgeSettings=r.settings;$('#ocrPromptStatus').textContent=r?.ok?'已保存，下次识别生效':r?.error||'保存失败';updatePromptFoldTail('ocr');};
  $('#ocrPromptReset').onclick=async()=>{$('#ocrPromptInput').value='';await $('#ocrPromptSave').onclick();};
  window.cdrBridge.ocrDefaultPrompt?.().then(text=>{$('#ocrPromptInput').placeholder=text;});
  // 用户反馈：校对也要有一个和图校同款的「校对设置」折叠。check.prompt / check.timeoutSeconds
  // 这两个字段第四轮就留好了、一直没有入口，这里一并接上。
  $('#checkPromptInput').value=bridgeSettings.check?.prompt||'';
  $('#checkTimeoutInput').value=bridgeSettings.check?.timeoutSeconds||120;
  $('#checkPromptSave').onclick=async()=>{
    const r=await window.cdrBridge.settingsSave({check:{
      mode:$('#checkModeSelect').value==='ai'?'ai':'exact',
      prompt:$('#checkPromptInput').value,
      timeoutSeconds:clampNumber($('#checkTimeoutInput').value,30,600,120),
      ignorePunctuation:$('#ignorePuncCheck').checked,
      ignoreCase:$('#ignoreCaseCheck').checked,
    }});
    if(r?.ok)bridgeSettings=r.settings;
    $('#checkPromptStatus').textContent=r?.ok?'已保存，下次校对生效':r?.error||'保存失败';
    syncCheckMode();updatePromptFoldTail('check');
    await runCheckIfReady();
  };
  $('#checkPromptReset').onclick=async()=>{$('#checkPromptInput').value='';$('#checkTimeoutInput').value=120;await $('#checkPromptSave').onclick();};
  window.cdrBridge.checkDefaultPrompt?.().then(text=>{$('#checkPromptInput').placeholder=text;});
  // P4-7: 识别设置/校对设置默认收起，展开状态按窗口记忆（config:read/write 已按
  // keyForEvent 分窗口，不用 localStorage）；summary 右侧的 tail 在收起时也能看到
  // "是否已自定义、超时多少秒"，不用展开就一无所知。
  for(const prefix of ['proof','ocr','check']){
    const fold=$('#'+prefix+'PromptFold');
    if(!fold)continue;
    fold.open=!!(appConfig.folds&&appConfig.folds[prefix+'Prompt']);
    fold.addEventListener('toggle',async()=>{
      appConfig=await window.cdrBridge.writeConfig({folds:{...(appConfig.folds||{}),[prefix+'Prompt']:fold.open}});
    });
    $('#'+prefix+'TimeoutInput')?.addEventListener('input',()=>updatePromptFoldTail(prefix));
    updatePromptFoldTail(prefix);
  }
  // pendingId 匹配到具体队列条目时更新那一行的文案；匹配不到（例如快捷键截图，不
  // 走队列、没有占位行）时退回旧的全局提示。
  window.cdrBridge.onOcrProgress?.(({pendingId,state,elapsedMs}) => {
    const seconds = Math.max(1, Math.round(Number(elapsedMs) / 1000));
    const hint = seconds > 45 ? '；服务商队列繁忙，可在顶部换 PP-OCRv6 提速' : '';
    const el=pendingId?document.querySelector(`[data-ocr-status="${CSS.escape(pendingId)}"]`):null;
    if(el){
      const label={queued:'排队中',uploading:'上传中',pending:'服务端排队中',running:'识别中',downloading:'下载中'}[state]||'处理中';
      el.textContent=`${label}…已等待 ${seconds} 秒${hint}`;
      return;
    }
    // 2026-09-09 反馈：去掉了这里原来的全局兜底提示（"Paddle 识别中…已等待 N 秒"）。
    // 快捷键截图这条路不走队列、没有占位行匹配上面的 el，所以现在识别期间不再显示
    // 任何进度文字，成功/失败时才会有提示——这是用户要求的行为，不是漏写。
  });
  window.cdrBridge.onDataCleared?.(() => {
    imageSourceLoaded=false;if($('#imageSource')){$('#imageSource').removeAttribute('src');$('#imageSource').hidden=true;$('#saveGeneratedImage').disabled=true;imageNotice('生图临时数据已清理。');}
    localDataGeneration += 1;
    pendingProofBlocks.clear();earlyProofResults.clear();
    pendingOcrEntries.clear();earlyOcrResults.clear();
    ocrResults=[];renderOcrResults();
    if($('#ocrJumpStrip'))$('#ocrJumpStrip').innerHTML='';
    proofSeq=0;$('#jumpStrip').innerHTML='';$('#resultStream').innerHTML='<div class="empty-state">结果已清空</div>';
    lastLayoutResult=null;lastCalcResult=null;$('#calcOutput').innerHTML='';setCalcStatus('结果已清空');
    resetCheck();
  });
  window.cdrBridge.onDataEvicted?.((ids)=>pruneDisplayedResults(ids));
  const cachedProof = await window.cdrBridge.proofGetLastResult?.();
  if (cachedProof?.ok) appendProofResult(cachedProof, { silent: true });
}

// P4-7: keeps each fold's <summary> tail in sync ("默认"/"已自定义" · timeout seconds)
// so the collapsed 22px bar still tells you whether a custom prompt is in effect.
function updatePromptFoldTail(prefix){
  const tail=$('#'+prefix+'PromptTail');if(!tail)return;
  const promptEmpty=!$('#'+prefix+'PromptInput')?.value.trim();
  const seconds=$('#'+prefix+'TimeoutInput')?.value;
  // 校对：只有开着 AI 模式才在 tail 上标出来——那是会真实计费的状态，收起时也得看得见。
  // 精确模式不写字（用户明确要求第一层 UI 上不要再出现"精确匹配（本地）"）。
  const ai=prefix==='check'&&bridgeSettings?.check?.mode==='ai';
  tail.textContent=(ai?'AI · ':'')+(promptEmpty?'默认':'已自定义')+(seconds?' · '+seconds+'s':'');
}
function applyInterfaceFont(settings){document.documentElement.style.setProperty('--content-font-size',(settings.general?.fontSize||14)+'px');document.documentElement.style.setProperty('--content-font-family',fontStack(settings.general?.fontFamily||'Microsoft YaHei UI'));}
function defaultBridgeSettings() {
  return {
    ocr: {
      hotkey: '·',
      model: 'PaddleOCR-VL-1.6',
      concurrency: 3,
      timeoutSeconds: 120,
      models: {
        'PaddleOCR-VL-1.6': { apiUrl: 'https://paddleocr.aistudio-app.com/api/v2/ocr/jobs', token: '' },
        'PP-OCRv6': { apiUrl: 'https://paddleocr.aistudio-app.com/api/v2/ocr/jobs', token: '' },
        OpenAI: { apiUrl: '', token: '', model: 'gpt-5.5' },
      },
    },
    proof: {
      provider: 'OpenAI',
      hotkey: 'Alt+·',
      ignoreSpaces: true,
      providers: {
        OpenAI: { apiUrl: '', backupUrl: '', token: '', model: 'gpt-5.5', reviewModel: 'gpt-5.5', reasoningEffort: 'medium', models: 'gpt-5.5' },
        'Codex API': { apiUrl: '', backupUrl: '', token: '', model: 'gpt-5', models: 'gpt-5,gpt-4.1' },
        'DeepSeek API': { apiUrl: '', backupUrl: '', token: '', model: 'deepseek-chat', models: 'deepseek-chat,deepseek-reasoner' },
        'Gemini API': { apiUrl: 'https://generativelanguage.googleapis.com/v1beta', backupUrl: '', token: '', model: 'gemini-2.5-pro', models: 'gemini-2.5-pro,gemini-2.5-flash' },
      },
    },
    general: {
      theme: 'light',
      sound: 'Ding',
      soundVolume: 85,
      showToast: true,
      fontSize: 14,
      fontFamily: 'Microsoft YaHei UI',
      closeToTray: true,
      lastPlateCount: 33,
    },
  };
}

function renderTabs() {
  $('#tabs').innerHTML = tabs.map((tab) => (
    `<button class="tab" data-tab="${tab.id}" type="button">${tab.label}</button>`
  )).join('');
}

function applyConfig(config, settings) {
  const theme = config.theme || settings.general?.theme || 'light';
  setTheme(theme, false);
  $('#themeSelect').value = theme;
  $('#plateCountInput').value = String(settings.general?.lastPlateCount || config.lastPlateCount || settings.general?.defaultPlateCount || config.defaultPlateCount || 33);
  $('#sizeStartInput').value = String(settings.general?.lastSizeStart ?? config.lastSizeStart ?? 5);
  $('#includeHalfSizeCheck').checked = settings.general?.includeHalfSize ?? config.includeHalfSize ?? true;
  $('#topmostToggle').checked = Boolean(config.topmost);
  window.cdrBridge.setTopmost(Boolean(config.topmost));

  $('#ocrModelSelect').value = settings.ocr?.model || 'PaddleOCR-VL-1.6';
  $('#ocrConcurrencyInput').value = String(settings.ocr?.concurrency || 3);
  $('#defaultOcrModelInput').value = settings.ocr?.model || 'PaddleOCR-VL-1.6';
  $('#defaultConcurrencyInput').value = String(settings.ocr?.concurrency || 3);
  $('#ocrTimeoutInput').value = String(settings.ocr?.timeoutSeconds || 120);
  $('#vlApiUrlInput').value = settings.ocr?.models?.['PaddleOCR-VL-1.6']?.apiUrl || 'https://paddleocr.aistudio-app.com/api/v2/ocr/jobs';
  $('#vlTokenInput').value = settings.ocr?.models?.['PaddleOCR-VL-1.6']?.token || '';
  $('#v5ApiUrlInput').value = settings.ocr?.models?.['PP-OCRv6']?.apiUrl || 'https://paddleocr.aistudio-app.com/api/v2/ocr/jobs';
  $('#v5TokenInput').value = settings.ocr?.models?.['PP-OCRv6']?.token || '';
  $('#openaiOcrApiUrlInput').value = settings.ocr?.models?.OpenAI?.apiUrl || settings.proof?.providers?.OpenAI?.apiUrl || '';
  $('#openaiOcrTokenInput').value = settings.ocr?.models?.OpenAI?.token || settings.proof?.providers?.OpenAI?.token || '';
  const openaiModel = settings.ocr?.models?.OpenAI?.model || settings.proof?.providers?.OpenAI?.model || 'gpt-5.5';
  $('#openaiOcrModelInput').value = openaiModel;
  $('#proofReasoningInput').value = settings.proof?.providers?.OpenAI?.reasoningEffort || 'medium';
  fillOpenaiModelList(settings.ocr?.models?.OpenAI?.models || settings.proof?.providers?.OpenAI?.models || openaiModel, openaiModel);

  $('#proofIgnoreSpaceCheck').checked = settings.proof?.ignoreSpaces !== false;

  $('#soundSelect').value = settings.general?.sound || 'Ding';
  $('#soundVolumeInput').value = String(settings.general?.soundVolume ?? 85);
  $('#fontSizeInput').value = String(settings.general?.fontSize || 14);
  $('#fontFamilyInput').value = settings.general?.fontFamily || 'Microsoft YaHei UI';
  $('#toastCheck').checked = settings.general?.showToast !== false;
  $('#closeTrayCheck').checked = settings.general?.closeToTray !== false;
  $('#checkModeSelect').value = settings.check?.mode==='ai' ? 'ai' : 'exact';
  $('#cdrTextScope').value = ['page','selection','document'].includes(settings.check?.scope) ? settings.check.scope : 'page';
  // 第六轮 W2：这两个搬进设置之后就要持久化了——以前它们在面板工具条上，每次开窗口都
  // 重置回未勾选。
  $('#ignorePuncCheck').checked = !!settings.check?.ignorePunctuation;
  $('#ignoreCaseCheck').checked = !!settings.check?.ignoreCase;
  syncCheckMode();
  $('#dockEnabledCheck').checked = !!settings.general?.dockEnabled;
  // 第六轮 Y6：同时可见的功能窗口上限（0 = 不限制）。
  $('#maxVisibleWindowsInput').value = Number.isFinite(Number(settings.general?.maxVisibleWindows)) ? Number(settings.general.maxVisibleWindows) : 6;
  document.documentElement.style.setProperty('--content-font-size', `${settings.general?.fontSize || 14}px`);
  document.documentElement.style.setProperty('--content-font-family', fontStack(settings.general?.fontFamily || 'Microsoft YaHei UI'));
  setCalcSplitRatio(config.splitRatio || 0.36);
  if(document.body.classList.contains('cdr-embedded'))applyHostTheme(document.body.dataset.corelTheme||'dark');
}

function activateTab(tabId, persist = true) {
  activeTab = tabId === 'settings' ? 'settings' : (tabs.some((tab) => tab.id === tabId) ? tabId : 'calc');
  if (activeTab !== 'settings') lastMainTab = activeTab;
  $$('.tab').forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === activeTab));
  $$('.panel').forEach((panel) => panel.classList.toggle('active', panel.dataset.panel === activeTab));
  if (persist && activeTab !== 'settings') window.cdrBridge.writeConfig({ selectedTab: activeTab });
}

function bindEvents() {
  $('#tabs').addEventListener('click', (event) => {
    const button = event.target.closest('[data-tab]');
    if (button) activateTab(button.dataset.tab);
  });

  $('#topmostToggle').addEventListener('change', async (event) => {
    const topmost = event.target.checked;
    await window.cdrBridge.setTopmost(topmost);
    appConfig = await window.cdrBridge.writeConfig({ topmost });
  });

  $('#settingsBtn').addEventListener('click', () => activateTab('settings', false));
  $('#backToMainBtn').addEventListener('click', () => activateTab(lastMainTab));
  $('#themeBtn').addEventListener('click', toggleTheme);
  $('#themeSelect').addEventListener('change', (event) => setTheme(event.target.value));
  $('#exitBtn').addEventListener('click', () => window.cdrBridge.quitApp());
  $('#soundVolumeInput').addEventListener('input', previewSoundVolume);

  $$('.button-row button[data-calc]').forEach((button) => button.addEventListener('click', () => runCalc(button.dataset.calc)));

  $('#loadMainBtn').addEventListener('click', loadMainDraft);
  $('#loadCompareBtn').addEventListener('click', loadCompareDrafts);
  // 第六轮 W2：改完既要重算，也要存下来（syncCheckOptions），和图校的忽略空格一个套路。
  $('#ignoreCaseCheck').addEventListener('change', syncCheckOptions);
  $('#ignorePuncCheck').addEventListener('change', syncCheckOptions);
  // 校对方式是折叠里最要紧的一项，改了就立刻生效，不要求再点一次「保存」。
  $('#checkModeSelect').addEventListener('change', () => $('#checkPromptSave').onclick());
  $('#cdrTextScope').addEventListener('change',syncCheckScope);
  $('#exportCheckBtn').addEventListener('click', exportCheck);
  $('#resetCheckBtn').addEventListener('click', resetCheck);

  $('#proofIgnoreSpaceCheck').addEventListener('change', syncProofOptions);
  $('#clearProofBtn').addEventListener('click', clearProofStream);
  $('#captureProofBtn').addEventListener('click', captureProof);
  $('#ocrClearBtn').addEventListener('click', () => window.cdrBridge.dataClear());

  $('#ocrLatencyBtn').textContent='连通测试';$('#ocrLatencyBtn').title='只测网络连通，不代表识别耗时';
  $('#ocrCaptureBtn').addEventListener('click', captureOcr);
  $('#ocrResultList').addEventListener('click', copyOcrResult);
  $('#ocrResultList').addEventListener('click', (event) => {
    // 单击长文本块在“最多 6 行 + 省略号”和“展开全文”之间切换；双击仍然复制（见
    // copyOcrBlock），两者互不冲突。
    const block=event.target.closest('.ocr-block[data-ocr-block]');if(block){block.classList.toggle('expanded');return;}
    const button = event.target.closest('[data-ocr-replace]');
    if (button) replaceOcrText(Number(button.dataset.ocrReplace));
  });
  $('#ocrResultList').addEventListener('input', (event) => {
    const input = event.target.closest('.ocr-replace-input');
    if (!input) return;
    const entry=ocrResults[Number(input.dataset.ocrRow)],block=entry?.blocks[Number(input.dataset.ocrBlock)];
    if(block){block.find=input.value;invalidateOcrPreview(entry);}
  });
  $('#ocrResultList').addEventListener('change',event=>{const select=event.target.closest('[data-ocr-scope]');if(!select)return;const entry=ocrResults[Number(select.dataset.ocrScope)];if(entry){entry.scope=select.value;invalidateOcrPreview(entry);}});
  $('#ocrResultList').addEventListener('dblclick', copyOcrBlock);
  // D2: 输入法组合过程中整表重建会吞掉未上屏的字，组合结束后再补一次渲染。
  $('#ocrResultList').addEventListener('compositionstart', () => { ocrComposing = true; });
  $('#ocrResultList').addEventListener('compositionend', () => { ocrComposing = false; if (ocrRenderPending) { ocrRenderPending = false; renderOcrResults(); } });
  // 用户反馈：OCR 栏这个按钮要做成"测试首 token 延迟"，而不是只跳到设置页。用的是 OCR
  // 顶部当前选中的那个模型；没选模型/接口没配好时才退回原来的跳转，用户点一下就能去配。
  $('#ocrSettingsJumpBtn').addEventListener('click', async () => {
    const hub=bridgeSettings.modelHub, selected=hub?.selections?.ocr;
    const provider=hub?.providers?.find(p=>p.id===selected?.providerId);
    if(!provider||!selected?.model){
      activateTab('settings', false);
      if (typeof activateSettingsPage === 'function') activateSettingsPage('engineSettings');
      return;
    }
    const button=$('#ocrSettingsJumpBtn');
    button.disabled=true;
    setOcrNotice('正在测试 '+selected.model+' 的首 token 延迟…');
    try{
      const r=await window.cdrBridge.hubFirstToken({...provider,model:selected.model});
      setOcrNotice(r.ok?selected.model+' · 首 token '+r.firstTokenMs+' ms（简短文本测试）':r.error,r.ok?'':'bad');
    }catch(e){setOcrNotice(e.message,'bad');}
    finally{button.disabled=false;}
  });
  $('#ocrLatencyBtn').addEventListener('click', testOcrLatency);

  $('#ocrConcurrencyInput').addEventListener('change', syncOcrRuntimeSettings);
  $('#plateCountInput').addEventListener('change', persistLastPlateCount);
  $('#sizeStartInput').addEventListener('change', persistSizeOptions);
  $('#includeHalfSizeCheck').addEventListener('change', persistSizeOptions);

  $('.settings-tabs').addEventListener('click', (event) => {
    const button = event.target.closest('[data-settings-tab]');
    if (button) activateSettingsPage(button.dataset.settingsTab);
  });
  $('#openaiOcrModelInput').addEventListener('input', () => {
    syncModelSelectFromInput();
  });
  $('#openaiModelSelect').addEventListener('change', () => {
    const value = $('#openaiModelSelect').value;
    if (value) $('#openaiOcrModelInput').value = value;
  });
  $('#fetchOpenaiModelsBtn').addEventListener('click', fetchOpenaiModels);
  $('#proofModelTestBtn').addEventListener('click', testProofModel);
  $('#saveSettingsBtn').addEventListener('click', saveSettings);
}

function setupCalcSplitter() {
  const splitter = $('#calcSplitter');
  const stack = $('#calcStack');
  splitter.addEventListener('pointerdown', (event) => {
    splitter.setPointerCapture(event.pointerId);
    const rect = stack.getBoundingClientRect();
    let lastRatio = 0.36;
    const move = (moveEvent) => {
      const y = moveEvent.clientY - rect.top;
      lastRatio = Math.max(0.15, Math.min(0.8, y / rect.height));
      setCalcSplitRatio(lastRatio);
    };
    const up = async () => {
      splitter.removeEventListener('pointermove', move);
      splitter.removeEventListener('pointerup', up);
      splitter.removeEventListener('pointercancel', up);
      splitter.releasePointerCapture(event.pointerId);
      appConfig = await window.cdrBridge.writeConfig({ splitRatio: lastRatio });
    };
    splitter.addEventListener('pointermove', move);
    splitter.addEventListener('pointerup', up);
    splitter.addEventListener('pointercancel', up);
  });
}

function setCalcSplitRatio(ratio) {
  $('#calcStack').style.setProperty('--split-ratio', String(Math.max(0.15, Math.min(0.8, Number(ratio) || 0.36))));
}

async function persistLastPlateCount() {
  const value = parseInt($('#plateCountInput').value, 10);
  if (!Number.isInteger(value) || value < 1) return;
  bridgeSettings.general = { ...(bridgeSettings.general || {}), lastPlateCount: value };
  appConfig = await window.cdrBridge.writeConfig({ lastPlateCount: value });
}

async function persistSizeOptions() {
  const sizeOptions = getSizeOptions();
  bridgeSettings.general = {
    ...(bridgeSettings.general || {}),
    lastSizeStart: sizeOptions.start,
    includeHalfSize: sizeOptions.includeHalf,
  };
  appConfig = await window.cdrBridge.writeConfig({
    lastSizeStart: sizeOptions.start,
    includeHalfSize: sizeOptions.includeHalf,
  });
  if (lastLayoutResult) renderLayoutTable();
}

async function toggleTheme() {
  const nextTheme = document.body.classList.contains('dark') ? 'light' : 'dark';
  await setTheme(nextTheme);
}

async function setTheme(theme, persist = true) {
  const nextTheme = theme === 'dark' ? 'dark' : 'light';
  document.body.classList.toggle('dark', nextTheme === 'dark');
  document.body.classList.toggle('light', nextTheme === 'light');
  $('#themeSelect').value = nextTheme;
  $('#themeBtn').textContent = nextTheme === 'dark' ? '浅色' : '深色';
  if (persist) {
    bridgeSettings.general = { ...(bridgeSettings.general || {}), theme: nextTheme };
    appConfig = await window.cdrBridge.writeConfig({ theme: nextTheme });
  }
}

async function runCalc(mode) {
  const input = $('#calcInput');
  if (mode === 'clear') {
    input.value = '';
    lastLayoutResult = null;
    lastCalcResult = null;
    $('#calcOutput').innerHTML = '';
    setCalcStatus('等待输入', '');
    return;
  }

  if (mode === 'resultToInput') {
    if (!lastCalcResult?.values?.length) {
      setCalcStatus('没有可写回的求和或连除结果', 'bad');
      return;
    }
    input.value = lastCalcResult.values.map((value) => fmt(value)).join('\n');
    setCalcStatus(`结果已写回 ${lastCalcResult.values.length} 行`, 'ok');
    return;
  }

  const payload = input.value;
  let result;
  if (mode === 'layout') result = await window.cdrBridge.calcLayout(payload, $('#plateCountInput').value);
  else if (mode === 'sum') result = await window.cdrBridge.calcSum(payload);
  else if (mode === 'divide') result = await window.cdrBridge.calcDivide(payload);
  renderCalcResult(mode, result);
  if (mode === 'layout' && result?.ok) await persistLastPlateCount();
}

function renderCalcResult(mode, result) {
  if (!result?.ok) {
    lastLayoutResult = null;
    lastCalcResult = null;
    $('#calcOutput').innerHTML = `<pre>${escapeHtml((result?.errors || ['计算失败。']).join('\n'))}</pre>`;
    setCalcStatus((result?.errors || ['请检查输入数据。'])[0], 'bad');
    return;
  }

  if (mode === 'layout') {
    lastLayoutResult = JSON.parse(JSON.stringify(result));
    lastCalcResult = null;
    renderLayoutTable();
    return;
  }

  const lines = result.rows.map((row) => `${row.expression} = ${fmt(row.value)}`);
  if (mode === 'sum') {
    lines.push('-'.repeat(36));
    lines.push(`总和 = ${fmt(result.summary.grandTotal)}`);
    setCalcStatus(`求和完成，共 ${result.summary.itemCount} 行`, 'ok');
    lastCalcResult = { mode, values: result.rows.map((row) => row.value) };
  } else {
    setCalcStatus(`连除完成，共 ${result.summary.itemCount} 行`, 'ok');
    lastCalcResult = { mode, values: result.rows.map((row) => row.value) };
  }
  lastLayoutResult = null;
  $('#calcOutput').innerHTML = `<pre>${escapeHtml(lines.join('\n'))}</pre>`;
}

function renderLayoutTable() {
  if (!lastLayoutResult) return;
  const { grandTotal, plateCount, totalQty } = lastLayoutResult.summary;
  const sizeOptions = getSizeOptions();
  const summaryItems = [
    ['总数量', fmt(grandTotal)],
    ['排版合计', `<span id="layoutTotalQty" class="layout-total-qty">${totalQty}</span>/<span>${fmt(plateCount)}</span>`],
  ];
  const rowsHtml = lastLayoutResult.rows.map((row, index) => {
    const printCount = Math.ceil(row.total / Math.max(1, Number(row.qty) || 1));
    const sizeValue = Number.isFinite(Number(row.sizeValue)) ? Number(row.sizeValue) : sizeOptions.start + index * sizeOptions.step;
    const sizeLabel = formatSizeLabel(sizeValue);
    return `
      <div class="layout-row" data-index="${index}">
        <div class="layout-cell"><input class="layout-size-input" value="${escapeHtml(sizeLabel)}" aria-label="码数" /></div>
        <div class="layout-cell"><input class="layout-total-input" type="number" min="0.0001" step="any" value="${fmt(row.total)}" aria-label="数量" /></div>
        <div class="layout-cell"><span class="layout-result-value">${fmtFixed(row.exact, 1)}</span></div>
        <div class="layout-cell">
          <label class="layout-qty-wrap">
            <input class="layout-qty" type="number" min="1" step="1" value="${row.qty}" aria-label="排版片数" />
            <span>片</span>
          </label>
        </div>
        <div class="layout-cell"><span class="layout-print"><b>${printCount}</b>版</span></div>
      </div>`;
  }).join('');
  $('#calcOutput').innerHTML = `
    <div class="layout-result">
      <div class="layout-scroll">
        <div class="layout-summary">${summaryItems.map(([label, value]) => `<span>${label}: ${value}</span>`).join('')}</div>
        <div class="layout-rule"></div>
        <div class="layout-table">
          <div class="layout-head-row">
            <div class="layout-head">码数</div>
            <div class="layout-head">数量</div>
            <div class="layout-head">结果</div>
            <div class="layout-head">排版</div>
            <div class="layout-head">印刷</div>
          </div>
          ${rowsHtml}
        </div>
      </div>
      <div class="layout-copy-bar">
        <button id="copyLayoutQtyBtn" type="button">复制排版数量</button>
        <button id="copyLayoutPrintBtn" type="button">复制印刷版数</button>
        <span id="layoutCopyStatus" class="layout-copy-status"></span>
      </div>
    </div>
  `;
  $$('.layout-size-input').forEach((input) => {
    input.addEventListener('change', handleLayoutSizeChange);
  });
  $$('.layout-total-input').forEach((input) => {
    input.addEventListener('change', handleLayoutTotalChange);
  });
  $$('.layout-qty').forEach((input) => {
    input.addEventListener('input', handleLayoutQtyChange);
  });
  $('#copyLayoutQtyBtn')?.addEventListener('click', () => copyLayoutValues('qty'));
  $('#copyLayoutPrintBtn')?.addEventListener('click', () => copyLayoutValues('print'));
  updateLayoutTotals();
  setCalcStatus('', '');
}

async function handleLayoutTotalChange(event) {
  if (!lastLayoutResult) return;
  const rowEl = event.target.closest('.layout-row');
  const index = Number(rowEl.dataset.index);
  const value = Number(event.target.value);
  if (!Number.isFinite(value) || value <= 0) {
    event.target.value = fmt(lastLayoutResult.rows[index]?.total || 0);
    setCalcStatus('数量必须大于 0', 'bad');
    return;
  }
  const previousSizes = lastLayoutResult.rows.map((row) => row.sizeValue);
  const totals = lastLayoutResult.rows.map((row, rowIndex) => (rowIndex === index ? value : row.total));
  const payload = totals.map((total) => fmt(total)).join('\n');
  $('#calcInput').value = payload;
  const result = await window.cdrBridge.calcLayout(payload, $('#plateCountInput').value);
  if (!result?.ok) {
    renderCalcResult('layout', result);
    return;
  }
  lastLayoutResult = JSON.parse(JSON.stringify(result));
  lastLayoutResult.rows.forEach((row, rowIndex) => {
    if (Number.isFinite(Number(previousSizes[rowIndex]))) row.sizeValue = Number(previousSizes[rowIndex]);
  });
  renderLayoutTable();
  await persistLastPlateCount();
}

function handleLayoutSizeChange(event) {
  if (!lastLayoutResult) return;
  const rowEl = event.target.closest('.layout-row');
  const index = Number(rowEl.dataset.index);
  const value = Number(event.target.value);
  if (!Number.isFinite(value)) {
    const current = lastLayoutResult.rows[index]?.sizeValue;
    event.target.value = formatSizeLabel(Number.isFinite(Number(current)) ? Number(current) : getSizeOptions().start + index * getSizeOptions().step);
    setCalcStatus('码数必须是数字', 'bad');
    return;
  }
  const { step } = getSizeOptions();
  for (let rowIndex = index; rowIndex < lastLayoutResult.rows.length; rowIndex += 1) {
    const nextValue = value + (rowIndex - index) * step;
    lastLayoutResult.rows[rowIndex].sizeValue = nextValue;
    const input = $(`.layout-row[data-index="${rowIndex}"] .layout-size-input`);
    if (input) input.value = formatSizeLabel(nextValue);
  }
  setCalcStatus('', '');
}

function handleLayoutQtyChange(event) {
  const rowEl = event.target.closest('.layout-row');
  const index = Number(rowEl.dataset.index);
  const value = Math.max(1, Math.floor(Number(event.target.value) || 1));
  event.target.value = String(value);
  lastLayoutResult.rows[index].qty = value;
  const row = lastLayoutResult.rows[index];
  const printTarget = rowEl.querySelector('.layout-print b');
  if (printTarget) printTarget.textContent = String(Math.ceil(row.total / value));
  updateLayoutTotals();
}

function updateLayoutTotals() {
  if (!lastLayoutResult) return;
  const total = lastLayoutResult.rows.reduce((sum, row) => sum + Math.max(1, Number(row.qty) || 1), 0);
  lastLayoutResult.summary.totalQty = total;
  const target = $('#layoutTotalQty');
  if (target) {
    target.textContent = String(total);
    target.classList.toggle('bad', total !== lastLayoutResult.summary.plateCount);
  }
  const plate = lastLayoutResult.summary.plateCount;
  setCalcStatus('', total === plate ? '' : 'bad');
}

async function copyLayoutValues(kind) {
  const values = kind === 'print'
    ? $$('.layout-print b').map((item) => item.textContent.trim()).filter(Boolean)
    : $$('.layout-qty').map((input) => input.value.trim()).filter(Boolean);
  const status = $('#layoutCopyStatus');
  if (!values.length) {
    if (status) {
      status.textContent = '未识别到数量';
      setTimeout(() => {
        if (status.textContent) status.textContent = '';
      }, 1500);
    }
    return;
  }
  await window.cdrBridge.writeClipboard(values.join(' '));
  if (!status) return;
  status.textContent = kind === 'print' ? '已复制印刷版数' : '已复制排版数量';
  setTimeout(() => {
    if (status.textContent) status.textContent = '';
  }, 1500);
}

function getSizeOptions() {
  const start = Number($('#sizeStartInput')?.value);
  const includeHalf = $('#includeHalfSizeCheck')?.checked !== false;
  return {
    start: Number.isFinite(start) ? start : 5,
    includeHalf,
    step: includeHalf ? 0.5 : 1,
  };
}

function formatSizeLabel(value) {
  return fmt(value, 1);
}

function setCalcStatus(text, tone = '') {
  const target = $('#calcStatusText');
  target.textContent = text;
  target.classList.toggle('ok', tone === 'ok');
  target.classList.toggle('bad', tone === 'bad');
}

async function loadMainDraft() {
  if(!currentCdrSnapshot){await loadCompareDrafts();if(!currentCdrSnapshot)return;}
  const files = await window.cdrBridge.openMainDraft();
  if (!files.length) return;
  mainDraftPaths = files;
  setCheckStatus(files.length === 1 ? `主稿: ${shortName(files[0])}` : `主稿: ${files.length} 个文档`);
  await runCheckIfReady();
}

const withUiTimeout=(promise,ms,message)=>Promise.race([promise,
  new Promise((_,reject)=>setTimeout(()=>reject(new Error(message)),ms))]);

async function loadCompareDrafts() {
  const revision=++checkRevision;
  $('#loadCompareBtn').disabled=true;
  try{
    setCheckStatus('正在读取 CDR 文本…');
    const r=await withUiTimeout(window.cdrBridge.readCdrText($('#cdrTextScope').value),
      60000,'读取 CDR 文本超过 60 秒没有响应：CDR 可能有对话框挡住、文档过大或正在忙；请切到 CDR 检查后重试');
    if(revision!==checkRevision){setCheckStatus('已被新的操作取代');return;}
    if(!r?.ok)throw new Error(r?.error||'读取失败');
    currentCdrSnapshot=r;currentCdrText=true;
    // 用户反馈：结果区在真的校对出结果之前不显示任何东西，所以这里不再拿刚读到的
    // 文字对象拼一份"空结果"占位。
    lastCheckResult=null;lastCheckReportText='';
    renderCheckReport();
    setCheckStatus('已读取 '+r.items.length+' 个文本对象，请导入主稿');
    await runCheckIfReady();
  }catch(e){currentCdrSnapshot=null;currentCdrText=false;setCheckStatus(e.message,'bad');}
  finally{$('#loadCompareBtn').disabled=false;}
}

let checkRunning=false,checkRerunPending=false;
async function runCheckIfReady() {
  if (!mainDraftPaths.length || !currentCdrText) return;
  if (checkRunning) { checkRerunPending = true; return; }
  checkRunning = true;
  try { await runCheckNow(); }
  finally {
    checkRunning = false;
    if (checkRerunPending) { checkRerunPending = false; await runCheckIfReady(); }
  }
}

async function runCheckNow() {
  const generation=localDataGeneration;
  const revision=++checkRevision;
  $('#checkProgress').hidden = false;
  $('#checkProgress').value = 35;
  // AI 模式一次要跑一到多批模型请求，比本地逐项匹配慢得多——提示语先说清楚别让用户
  // 以为卡死了。bridgeSettings 在设置页加载后才有；没读到时按精确模式的提示处理。
  setCheckStatus(bridgeSettings?.check?.mode==='ai' ? '正在用 AI 校对，可能需要 10–60 秒…' : '正在比较...');
  const result = await window.cdrBridge.checkCompare({
    mainPaths: mainDraftPaths,
    documentSnapshot:currentCdrSnapshot,
    scope:$('#cdrTextScope').value,
    ignoreCase: $('#ignoreCaseCheck').checked,
    ignorePunctuation: $('#ignorePuncCheck').checked,
  });
  if (generation!==localDataGeneration || revision!==checkRevision) {
    $('#checkProgress').value = 0;
    $('#checkProgress').hidden = true;
    if (revision!==checkRevision) setCheckStatus('已被新的操作取代');
    return;
  }
  $('#checkProgress').value = 0;
  $('#checkProgress').hidden = true;
  if (!result?.ok) {
    lastCheckResult = null;
    lastCheckReportText = result?.error || '校对失败。';
    renderCheckReport();
    setCheckStatus(result?.error || '校对失败', 'bad');
    return;
  }
  lastCheckResult = result;
  lastCheckReportText = result.report || '';
  // 第五轮 T2：仅部分一致的条目也要能逐条定位——它们正是"主稿里没有产地和码数"这类
  // 问题的落点。真正对不上的（missing）排在前面。
  missingItems = [...(result.missingEntries||result.missing?.map(t=>({text:t}))||[]), ...(result.partialEntries||[])];
  missingIndex = -1;
  renderCheckReport();
  // AI 模式带上模型名，用户要能一眼看出这次到底走没走 AI（每次校对都真实计费）。
  // 用户反馈：不匹配多少条、这次花了多久，两个数都要写在结果里。
  const partialCount = Array.isArray(result.partial) ? result.partial.length : 0;
  const summary = (result.mode==='ai' ? `AI 校对完成（${result.model||'模型'}）：` : '校对完成：')
    + `匹配 ${result.found.length} · 仅部分一致 ${partialCount} · 不匹配 ${result.missing.length}`
    + checkElapsedText(result);
  setCheckStatus(summary);
  // 结果条目现在逐条可点（见 renderCheckReport），不再自动跳到第一条并把 CDR 视图带走。
}

// 校对耗时（秒）。主进程对精确/AI 两种模式都会带 elapsedMs 回来。
function checkElapsedText(result){
  const ms = Number(result?.elapsedMs);
  return Number.isFinite(ms) && ms >= 0 ? ` · 耗时 ${(ms/1000).toFixed(1)} 秒` : '';
}

// 用户反馈：「上一条 / 下一条」去掉，改成结果里点哪条就在 CDR 里定位到哪条——原来
// 底下那份「当前 CDR 文字」清单就是这么用的，现在这份清单去掉了，能力挪到错误条目上。
// 只改高亮，不重绘整份结果：重绘会把用户滚动到的位置和展开状态一起丢掉。
function selectMissing(index) {
  if (!Number.isInteger(index) || index < 0 || index >= missingItems.length) return;
  missingIndex = index;
  const view = $('#checkResult');
  view.querySelectorAll('.check-line.current').forEach(el => el.classList.remove('current'));
  const target = view.querySelector(`[data-missing-index="${index}"]`);
  if (target) { target.classList.add('current'); target.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
  const item = missingItems[index];
  if (!item || !item.id) { setCheckStatus('这一条没有对应的 CDR 文字对象，无法定位', 'bad'); return; }
  window.cdrBridge.pluginLocate({ ...item, documentToken: lastCheckResult?.documentToken })
    .then(r => { if (!r.ok) setCheckStatus(r.error, 'bad'); else setCheckStatus(`已在 CDR 中定位第 ${index + 1} 条（共 ${missingItems.length} 条不匹配）`); });
}

async function exportCheck() {
  const text = lastCheckReportText;
  if (!text.trim()) {
    setCheckStatus('没有可导出的结果');
    return;
  }
  const result = await window.cdrBridge.saveText({ title: '导出校对结果', defaultPath: '校对结果.txt', text });
  if (result?.ok) setCheckStatus(`已导出: ${shortName(result.path)}`);
}


// 第五轮 U3：切没切到 AI 模式，在校对面板上必须看得见——AI 模式每次校对都真实计费，
// 不能靠"跑完看结果里那句说明"才知道。模型下拉只在 AI 模式下有意义，精确模式下收起来。
function syncCheckMode(){
  // 第六轮 W1：这里原来有一句 `picker.hidden = !ai`。模型下拉那时挂在校对面板第一行，
  // 而选一个模型会触发 settingsSave → 主进程广播 plugin:settings → onSettings →
  // syncCheckMode()，于是"刚选完，下拉自己就没了"（用户报的那个）。现在下拉在
  // 「校对设置」折叠里，是一个设置项，任何时候都看得见，不再隐藏。
  // 当前模式改为体现在折叠标题右侧的 tail 上（见 updatePromptFoldTail）。
  updatePromptFoldTail('check');
}

function renderCheckReport() {
  const target = $('#checkResult');
  if (!lastCheckResult) {
    // 用户反馈：没有结果时整块收起来，不留"校对结果会显示在这里"这种占位。
    target.innerHTML = lastCheckReportText ? `<pre>${escapeHtml(lastCheckReportText)}</pre>` : '';
    target.hidden = !lastCheckReportText;
    return;
  }
  const found = (Array.isArray(lastCheckResult.found) ? [...lastCheckResult.found] : []).sort(new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'}).compare);
  const missing = Array.isArray(lastCheckResult.missing) ? lastCheckResult.missing : [];
  // 第五轮 T2：精确模式才有这两个字段；AI 模式天然是空数组。
  const partial = Array.isArray(lastCheckResult.partial) ? lastCheckResult.partial : [];
  const uncovered = Array.isArray(lastCheckResult.uncovered) ? lastCheckResult.uncovered : [];
  const foundHtml = found.length
    ? found.map((word, index) => `<div class="check-line ok"><span>${index + 1}.</span><b>${escapeHtml(word)}</b></div>`).join('')
    : '<div class="check-muted">无匹配项</div>';
  const missingHtml = missingItems.length
    ? missingItems.map((item, index) => {
        const word=typeof item==='string'?item:(item.text||''); const count=item.count||1;
        // AI 模式下 reason/status==='uncertain' 才有值；精确模式下 status 是
        // 'missing'/'partial'，reason 走 item.unmatched（没对上的那几段）。两者互斥，
        // 都渲染到同一个位置。tag 是行内 <small>，跟着文字放进 <b> 里；reason 是块级
        // div，当 .check-line 的第三个 grid 子项（.check-reason 用 grid-column:1/-1
        // 撑满整行），不能塞进 <b>（inline 里放 block 是无效嵌套）。
        const tag = item.status==='uncertain' ? '<small class="check-tag">待确认</small>'
          : item.status==='partial' ? '<small class="check-tag">仅部分一致</small>' : '';
        const reasonText = item.reason || (Array.isArray(item.unmatched) && item.unmatched.length ? item.unmatched.join(' / ') : '');
        const reason = reasonText ? `<div class="check-reason">${escapeHtml(reasonText)}</div>` : '';
        const lineClass = item.status==='partial' ? 'partial' : 'missing';
        return `<div class="check-line ${lineClass} ${index === missingIndex ? 'current' : ''}" data-missing-index="${index}"><span>${index + 1}.</span><b>${escapeHtml(word)}${count>1?' <small style="color:var(--muted)">×'+count+'</small>':''}${tag}</b>${reason}</div>`;
      }).join('')
    : '<div class="check-muted">无不匹配项</div>';
  const hintHtml = uncovered.length
    ? `<div class="check-hint">主稿中从未出现：${escapeHtml(uncovered.map(u=>u.text+(u.count>1?`（${u.count} 处）`:'')).join('、'))}</div>`
    : '';
  const modeLabel = lastCheckResult.mode==='ai' ? 'AI 智能校对' : '本地逐项匹配，非 AI 全文审校';
  const elapsed = checkElapsedText(lastCheckResult).replace(/^ · /, '');
  target.hidden = false;
  target.innerHTML = `
    <div class="check-summary">匹配 ${found.length} · 仅部分一致 ${partial.length} · 不匹配 ${missing.length}</div>
    ${hintHtml}
    <div class="check-section-title">匹配项</div>
    ${foundHtml}
    <div class="check-section-title missing-title">仅部分一致 / 不匹配（点击定位到 CDR）</div>
    ${missingHtml}
    <div class="check-elapsed">${modeLabel}${elapsed ? ' · ' + elapsed : ''}</div>
  `;
  // 用户反馈：底下那份「当前 CDR 文字」整块去掉；点击定位的能力挪到上面这些错误条目上。
  target.querySelectorAll('[data-missing-index]').forEach(line =>
    line.addEventListener('click', () => selectMissing(Number(line.dataset.missingIndex))));
}

function resetCheck() {
  checkRevision++;currentCdrText=false;currentCdrSnapshot=null;
  mainDraftPaths = [];
  missingItems = [];
  missingIndex = -1;
  lastCheckResult = null;
  lastCheckReportText = '';
  $('#checkProgress').value = 0;
  $('#checkProgress').hidden = true;
  renderCheckReport();
  setCheckStatus('已重置');
}

function setCheckStatus(text, tone = '') {
  const status = $('#checkStatus');
  status.textContent = text || '';
  status.title = text || '';
  // 用户反馈：没话说的时候这一行也不占位。
  status.hidden = !text;
  status.classList.toggle('bad', tone === 'bad');
  if (tone === 'bad') {
    // 一行省略号里看不到两百字的真实原因，出错时把全文写进结果区。
    const view = $('#checkResult');
    view.hidden = false;
    view.innerHTML = `<div class="empty-state check-error">${escapeHtml(text)}</div>`;
  }
}

// 「校对范围」改了立刻生效并记住；已经读过 CDR 文本的话按新范围重读一次。
async function syncCheckScope() {
  const scope=$('#cdrTextScope').value;
  bridgeSettings.check={...(bridgeSettings.check||{}),scope};
  await window.cdrBridge.settingsSave({check:{scope}});
  if(currentCdrSnapshot)await loadCompareDrafts();
}

// 第六轮 W2：忽略标点/忽略大小写现在是设置项。存完再重算一次结果，勾选的效果立刻可见。
async function syncCheckOptions() {
  const ignorePunctuation=$('#ignorePuncCheck').checked, ignoreCase=$('#ignoreCaseCheck').checked;
  bridgeSettings.check={...(bridgeSettings.check||{}),ignorePunctuation,ignoreCase};
  await window.cdrBridge.settingsSave({check:{ignorePunctuation,ignoreCase}});
  await runCheckIfReady();
}

async function syncProofOptions() {
  bridgeSettings.proof = {
    ...(bridgeSettings.proof || {}),
    ignoreSpaces: $('#proofIgnoreSpaceCheck').checked,
  };
  await window.cdrBridge.settingsSave({proof:{ignoreSpaces:$('#proofIgnoreSpaceCheck').checked}});
}

async function captureProof() {
  const generation=localDataGeneration;
  const stream = $('#resultStream');
  if (stream.querySelector('.empty-state')) stream.innerHTML = '';
  proofSeq += 1;
  const seq=proofSeq;
  const pending = appendProofStatusItem(proofSeq, '正在框选截图...');
  const result = await window.cdrBridge.proofCaptureSelection();
  if(generation!==localDataGeneration || !pending.isConnected || result?.canceled) return;
  if (!result?.ok) {
    pending.querySelector('.muted-line').textContent = result?.error || '截图失败';
    return;
  }
  pendingProofBlocks.set(result.id, { block: pending, seq });
  pending.querySelector('.muted-line').textContent = '已截图，等待模型校对…';
  if(earlyProofResults.has(result.id)){const early=earlyProofResults.get(result.id);earlyProofResults.delete(result.id);handleProofResult(early);}
}

// 后台逐张返回的校对结果：优先更新对应截图的占位块，未知来源（如缓存恢复）再追加。
function handleProofResult(result) {
  if(result?.canceled)return;
  const pending = result?.pendingId ? pendingProofBlocks.get(result.pendingId) : null;
  if (pending) {
    pendingProofBlocks.delete(result.pendingId);
    if (!result?.ok) {
      pending.block.querySelector('.muted-line').textContent = result?.error || '图校失败';
      return;
    }
    if (pending.block.isConnected) {
      renderProofReviewItem(pending.block, pending.seq, result);
      playSuccessSound();
      addJumpButton(pending.seq);
      pruneDisplayedResults(result.evicted || []);
      return;
    }
    // 占位块已被清理（超时/条数裁剪）：直接追加为新结果，别塞回 earlyProofResults 等一个
    // 永远不会再出现的 pendingId。
    appendProofResult(result,{silent:true});
    return;
  }
  if(result?.pendingId){earlyProofResults.set(result.pendingId,result);if(earlyProofResults.size>30)earlyProofResults.delete(earlyProofResults.keys().next().value);return;}
  appendProofResult(result);
}

function appendProofResult(result, options = {}) {
  if(result?.canceled)return;
  const stream = $('#resultStream');
  if (stream.querySelector('.empty-state')) stream.innerHTML = '';
  proofSeq += 1;
  const block = appendProofStatusItem(proofSeq, result?.ok ? '正在整理图校结果...' : '图校失败');
  if (!result?.ok) {
    block.querySelector('.muted-line').textContent = result?.error || '图校失败';
    return;
  }
  renderProofReviewItem(block, proofSeq, result);
  if (!options.silent) playSuccessSound();
  addJumpButton(proofSeq);
  pruneDisplayedResults(result.evicted || []);
}

function appendProofStatusItem(seq, text) {
  const block = document.createElement('div');
  block.className = 'result-block';
  block.id = `proof-${seq}`;
  block.dataset.createdAt=String(Date.now());
  block.innerHTML = `
    <div class="result-title">截图 ${seq}</div>
    <div class="muted-line">${escapeHtml(text)}</div>
  `;
  // 第七轮 A2（用户反馈"OCR 和图校返回的结果按照最新的在上面排列"）：新结果插到最前。
  $('#resultStream').prepend(block);
  block.scrollIntoView({ behavior: 'smooth', block: 'start' });
  return block;
}

function renderProofReviewItem(block, seq, result) {
  block.dataset.recordId=result.id || '';
  const summary = result.summary || {};
  const pairs = Array.isArray(result.pairs) ? result.pairs : [];
  const rows = pairs.map((pair, index) => `
    <div class="proof-pair ${pair.status === 'ok' ? 'ok' : pair.status === 'uncertain' ? 'uncertain' : 'bad'}">
      <div class="proof-index">${index + 1}</div>
      <div class="proof-cell">${escapeHtml(pair.leftText || '')}</div>
      <div class="proof-cell">${escapeHtml(pair.rightText || '')}</div>
      <div class="proof-reason">${pair.status === 'ok' ? '✓' : pair.status === 'uncertain' ? '?' : '×'}</div>
    </div>
  `).join('');
  block.innerHTML = `
    <div class="result-title proof-title">
      <span>图校 ${seq}: 差异 ${summary.diff || 0} / 待确认 ${summary.uncertain || 0} / ${escapeHtml(result.elapsedMs || 0)}ms</span>
    </div>
    <div class="proof-table">
      <div class="proof-head">#</div>
      <div class="proof-head">原文</div>
      <div class="proof-head">待校</div>
      <div class="proof-head">结果</div>
      ${rows || '<div class="proof-empty">AI 未返回配对结果。</div>'}
    </div>
  `;
}

function addJumpButton(seq) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = String(seq);
  button.addEventListener('click', () => document.getElementById(`proof-${seq}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  // 跳转条跟着结果列表一起倒序，序号大的（最新的）在最左边。
  $('#jumpStrip').prepend(button);
}

function clearProofStream() {
  window.cdrBridge.dataClear();
}

function addOcrJumpButton(entry) {
  const strip = $('#ocrJumpStrip'); if (!strip) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = String(entry.seq);
  button.dataset.ocrJumpId = entry.id;
  button.addEventListener('click', () => document.querySelector(`[data-ocr-id="${CSS.escape(entry.id)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  strip.prepend(button);
}

// 第四轮 P5：快速导航是横向条，滚轮默认不驱动它——把纵向滚轮量换算成横向滚动。
// 没有可滚内容时不拦截，免得把页面本身的滚动也吞掉。
for (const strip of document.querySelectorAll('.jump-strip')) {
  strip.addEventListener('wheel', (event) => {
    if (strip.scrollWidth <= strip.clientWidth) return;
    event.preventDefault();
    strip.scrollLeft += (event.deltaY || 0) + (event.deltaX || 0);
  }, { passive: false });
}

// P2-5c: 截图立刻返回并插入“排队中”占位条目，可以连续截图；识别在后台按
// settings.ocr.concurrency 并发跑，结果通过 onOcrResult 按 pendingId 就地更新对应条目。
async function captureOcr() {
  const generation=localDataGeneration;
  const button=$('#ocrCaptureBtn');
  ocrSeq+=1;
  const entry={id:'temp-'+ocrSeq,seq:ocrSeq,pending:true,createdAt:Date.now(),text:'',blocks:[]};
  ocrResults.push(entry);renderOcrResults();
  if(button)button.disabled=true;
  try{
    const result=await window.cdrBridge.ocrCaptureRecognize();
    if(generation!==localDataGeneration||!ocrResults.includes(entry))return;
    if(result?.canceled||!result?.ok){
      const i=ocrResults.indexOf(entry);if(i>=0)ocrResults.splice(i,1);
      renderOcrResults();
      if(!result?.canceled)setOcrNotice(`截图失败: ${result?.error||'OCR 失败'}`,'bad');
      return;
    }
    entry.id=result.id;
    pendingOcrEntries.set(result.id,entry);
    renderOcrResults();
    if(earlyOcrResults.has(result.id)){const early=earlyOcrResults.get(result.id);earlyOcrResults.delete(result.id);handleOcrResult(early);}
  }finally{if(button)button.disabled=false;}
}

// 后台逐张返回的识别结果：优先更新对应截图的占位条目；没有 pendingId 的（快捷键截图，
// 不走队列）直接追加为新结果。
function handleOcrResult(result) {
  const entry = result?.pendingId ? pendingOcrEntries.get(result.pendingId) : null;
  if (entry) {
    pendingOcrEntries.delete(result.pendingId);
    if (result?.canceled) { const i=ocrResults.indexOf(entry); if(i>=0)ocrResults.splice(i,1); renderOcrResults(); return; }
    if (!result?.ok) {
      const i=ocrResults.indexOf(entry); if(i>=0)ocrResults.splice(i,1);
      renderOcrResults(); setOcrNotice(`识别失败: ${result?.error||'OCR 失败'}`,'bad'); return;
    }
    fillOcrEntry(entry, result);
    playSuccessSound();
    addOcrJumpButton(entry);
    setOcrNotice('');
    // pruneDisplayedResults 内部会重渲结果列表，无需再渲一次。
    pruneDisplayedResults(result.evicted || []);
    return;
  }
  if (result?.canceled) return;
  if (result?.pendingId) { earlyOcrResults.set(result.pendingId, result); if (earlyOcrResults.size>30) earlyOcrResults.delete(earlyOcrResults.keys().next().value); return; }
  appendOcrResult(result);
}

function fillOcrEntry(entry, result) {
  const currentText = String(result.text || '');
  entry.pending=false;
  entry.text=currentText;
  // 模型返回的每个 block 再按换行拆成一行一条：CDR 里的替换是逐行对照做的。
  entry.blocks=(result.blocks?.length?result.blocks:[{text:currentText}]).flatMap(b=>String(b.text||'').split(/\r\n|\r|\n/).filter(t=>t.trim()).map(text=>({text,find:''})));
  entry.createdAt=result.createdAt||entry.createdAt||Date.now();
  entry.model=result.model;
  entry.scope=entry.scope||'page';
  entry.revision=0;
}

// 快捷键截图（snipHotkeyToOcr）走这条路：主进程仍是同步一次性返回完整结果，不走队列。
async function appendOcrResult(result) {
  if(result?.canceled)return;
  if (!result?.ok) {
    setOcrNotice(`识别失败: ${result?.error || 'OCR 失败'}`, 'bad');
    return;
  }
  playSuccessSound();
  ocrSeq+=1;
  // 和队列那条路（handleOcrResult → fillOcrEntry）共用同一份填充逻辑：按行拆分、
  // createdAt/model/scope/revision 的默认值只有一处，两条路不会再各自漂移。
  const entry={id:result.id||crypto.randomUUID(),seq:ocrSeq};
  fillOcrEntry(entry,result);
  ocrResults.push(entry);
  addOcrJumpButton(entry);
  // pruneDisplayedResults 内部会重渲结果列表，无需再渲一次。
  pruneDisplayedResults(result.evicted || []);
  setOcrNotice('');
}

// Screen captures have no reliable CDR object identity. Never infer it from block counts.
async function prefillOcrFindText() { return; }
// 编辑输入/切换范围/切换完整单词后让正在进行的替换请求失效——replaceOcrText 用这个
// revision 判断“预览时的输入”和“现在的输入”是否还是同一份，不一致就拒绝执行替换。
function invalidateOcrPreview(entry){
 entry.revision=(entry.revision||0)+1;
}
function renderOcrResults() {
  // 输入法组合过程中重建 DOM 会吞掉未上屏的字；等这一轮输入结束再渲染。
  if (ocrComposing) { ocrRenderPending = true; return; }
  const target = $('#ocrResultList');
  if (!target) return;
  if (!ocrResults.length) { target.innerHTML = ''; return; }
  // 第七轮 A2：最新的排在最上面。在顶部时保持在顶部（能立刻看到新结果）；
  // 已经翻到下面在看旧结果时，按"距底部的距离"还原滚动位置——新结果插在上面，
  // 正在看的那几条不会被顶走。
  const atTop=target.scrollTop<24,fromBottom=target.scrollHeight-target.scrollTop;
  const active=document.activeElement,focus=target.contains(active)?{entry:ocrResults.find(e=>e.id===active.closest('[data-ocr-id]')?.dataset.ocrId),block:active.dataset.ocrBlock,scope:active.hasAttribute('data-ocr-scope'),start:active.selectionStart,end:active.selectionEnd}:null;
  target.innerHTML = ocrResults.map((entry, index) => entry.pending ? `
    <div class="ocr-result-row ocr-result-pending" data-ocr-id="${escapeHtml(entry.id)}">
      <div class="result-title">截图 ${entry.seq}</div>
      <div class="muted-line" data-ocr-status="${escapeHtml(entry.id)}">排队中…</div>
    </div>
  ` : `
    <div class="ocr-result-row" data-ocr-id="${escapeHtml(entry.id)}">
      <div class="ocr-blocks">${entry.blocks.map((b,i)=>`
        <div class="ocr-replace-row">
          <input class="ocr-replace-input" data-ocr-row="${index}" data-ocr-block="${i}" value="${escapeHtml(b.find||'')}" placeholder="CDR 里的原文…" aria-label="第 ${i+1} 段的 CDR 原文">
          <div class="ocr-block" data-ocr-row="${index}" data-ocr-block="${i}" title="点击展开/收起，双击复制">${escapeHtml(b.text)}</div>
        </div>`).join('')}</div>
      <div class="ocr-actions">
        <select class="ocr-replace-scope" data-ocr-scope="${index}" aria-label="替换范围">
          <option value="page" ${!entry.scope||entry.scope==='page'?'selected':''}>当前页</option>
          <option value="document" ${entry.scope==='document'?'selected':''}>全文档</option>
          <option value="selection" ${entry.scope==='selection'?'selected':''}>当前选中</option>
        </select>
        <button data-ocr-copy="${index}" type="button">复制</button>
        <button data-ocr-replace="${index}" class="primary" type="button" ${entry.busy?'disabled':''}>替换</button>
      </div>
    </div>
  `).reverse().join('');
  if(focus?.entry){const index=ocrResults.indexOf(focus.entry);if(index>=0){const el=target.querySelector(focus.scope?'[data-ocr-scope="'+index+'"]':'input[data-ocr-row="'+index+'"][data-ocr-block="'+focus.block+'"]');if(el){el.focus({preventScroll:true});if(!focus.scope&&focus.start!==null)el.setSelectionRange(focus.start,focus.end);}}}
  target.scrollTop=atTop?0:Math.max(0,target.scrollHeight-fromBottom);
}

// D2: busy 切换不再整表重建（会打断正在输入的原文框），只改按钮本身。
const setRowBusy=(index,busy)=>{const b=document.querySelector(`[data-ocr-replace="${index}"]`);if(b)b.disabled=busy;};
// P2-3/P2-5e: 直接替换，不再暴露单独的“预览”步骤给用户——内部仍然先
// ocrPreviewReplace 拿 previewId，再立刻 ocrReplaceText，只是中间不回 UI。
async function replaceOcrText(index) {
 const entry=ocrResults[index];if(!entry||entry.busy||entry.pending)return;
 const pairs=entry.blocks.filter(b=>String(b.find||'').trim()).map(b=>({find:String(b.find).trim(),replace:b.text}));
 if(!pairs.length){setOcrNotice('请先在左侧填写需要替换的 CDR 原文','bad');return;}
 const revision=entry.revision||0;
 entry.busy=true;setRowBusy(index,true);
 try{
  const preview=await window.cdrBridge.ocrPreviewReplace({scope:entry.scope||'page',wholeWord:false,pairs});
  if(!ocrResults.includes(entry))return;
  if(!preview?.ok)throw Error(preview?.error||'请求失败');
  if((entry.revision||0)!==revision){setOcrNotice('输入已修改，请重新点击替换');return;}
  const result=await window.cdrBridge.ocrReplaceText({previewId:preview.previewId});
  if(!ocrResults.includes(entry))return;
  if(!result?.ok)throw Error(result?.error||'请求失败');
  setOcrNotice(`已替换 ${preview.targets.length} 处${preview.missed?' · 未匹配 '+preview.missed+' 处':''}`,'ok');
 }catch(error){if(ocrResults.includes(entry))setOcrNotice(error.message,'bad');}
 finally{entry.busy=false;const at=ocrResults.indexOf(entry);if(at>=0)setRowBusy(at,false);}
}

function setOcrNotice(text, tone = '') {
  const target = $('#ocrNotice');
  if (!target) return;
  target.textContent = text;
  target.classList.toggle('ok', tone === 'ok');
  target.classList.toggle('bad', tone === 'bad');
}

async function copyOcrResult(event) {
  const button = event.target.closest('[data-ocr-copy]');
  if (!button) return;
  const text = ocrResults[Number(button.dataset.ocrCopy)]?.text || '';
  if (!text) {
    setOcrNotice('没有可复制的识别结果', 'bad');
    return;
  }
  await window.cdrBridge.writeClipboard(text);
  setOcrNotice('识别结果已复制', 'ok');
}

async function copyOcrBlock(event) {
 const block=event.target.closest('.ocr-block[data-ocr-block]');if(!block)return;
 const text=ocrResults[Number(block.dataset.ocrRow)]?.blocks[Number(block.dataset.ocrBlock)]?.text;
 if(text){await window.cdrBridge.writeClipboard(text);setOcrNotice('已复制这一项','ok');}
}
function pruneDisplayedResults(ids=[]) {
 const count=Math.max(1,Math.min(100,Number(bridgeSettings.retention?.count)||20)),hours=Number(bridgeSettings.retention?.hours)||24;
 ocrResults=ocrResults.filter(e=>!ids.includes(e.id)&&Date.now()-e.createdAt<hours*3600000).slice(-count);
 const blocks=[...$('#resultStream').querySelectorAll('.result-block')];
 // 第七轮 A2：#resultStream 现在是"最新在上"，超出条数上限要删的是排在后面的旧结果。
 blocks.forEach((b,i)=>{if(ids.includes(b.dataset.recordId)||Date.now()-Number(b.dataset.createdAt)>hours*3600000||i>=count)b.remove();});
 const kept=new Set([...$('#resultStream').querySelectorAll('.result-block')].map(b=>b.id.replace('proof-','')));
 [...$('#jumpStrip').children].forEach(b=>{if(!kept.has(b.textContent))b.remove();});
 if($('#ocrJumpStrip')){const keptOcrIds=new Set(ocrResults.map(e=>e.id));[...$('#ocrJumpStrip').children].forEach(b=>{if(!keptOcrIds.has(b.dataset.ocrJumpId))b.remove();});}
 renderOcrResults();
}

// 统一的测试按钮交互：原始文字记在 dataset 里，进度/结果短暂顶替按钮文字，随后恢复。
// 这样「测试中…」阶段和快速连点都不会让恢复值错乱。
function setButtonBusy(button, text) {
  if (!button.dataset.flashLabel) button.dataset.flashLabel = button.textContent;
  clearTimeout(button._flashTimer);
  button.textContent = text;
}
function flashButtonResult(button, text, duration = 3000) {
  setButtonBusy(button, String(text || '').length > 12 ? String(text).slice(0, 12) + '…' : text);
  button._flashTimer = setTimeout(() => { button.textContent = button.dataset.flashLabel; }, duration);
}

async function testOcrLatency() {
  await syncOcrRuntimeSettings(false);
  const selection = bridgeSettings.modelHub?.selections?.ocr;
  const provider = bridgeSettings.modelHub?.providers?.find(p => p.id === selection?.providerId);
  const model = $('#ocrModelSelect').value;
  const apiUrl = provider?.apiUrl || bridgeSettings.ocr?.models?.[model]?.apiUrl || '';
  const btn = $('#ocrLatencyBtn');
  btn.disabled = true;
  setButtonBusy(btn, '测试中…');
  try {
    const result = await window.cdrBridge.ocrTestLatency({ apiUrl });
    flashButtonResult(btn, result?.ok ? `${result.elapsedMs}ms` : (result?.error || '失败'));
  } catch (e) {
    flashButtonResult(btn, '失败');
  } finally {
    btn.disabled = false;
  }
}

async function syncOcrRuntimeSettings(persist = true) {
  bridgeSettings.ocr = {
    ...(bridgeSettings.ocr || {}),
    model: $('#ocrModelSelect').value,
    concurrency: clampNumber($('#ocrConcurrencyInput').value, 1, 5, 3),
    timeoutSeconds: clampNumber($('#ocrTimeoutInput').value, 10, 600, 120),
  };
  $('#defaultOcrModelInput').value = bridgeSettings.ocr.model;
  $('#defaultConcurrencyInput').value = String(bridgeSettings.ocr.concurrency);
  if (persist) {
    const {model,concurrency,timeoutSeconds}=bridgeSettings.ocr;
    // 只回写运行参数标量；models 里的接口与密钥归模型中心管理，旧快照不该覆盖它。
    await window.cdrBridge.settingsSave({ocr:{model,concurrency,timeoutSeconds}});
  }
}

function activateSettingsPage(pageId) {
  $$('.settings-tab').forEach((btn) => btn.classList.toggle('active', btn.dataset.settingsTab === pageId));
  $$('.settings-page').forEach((page) => page.classList.toggle('active', page.dataset.settingsPage === pageId));
}

function openaiModelOptions() {
  return [...$('#openaiModelSelect').querySelectorAll('option')]
    .map((option) => option.value)
    .filter(Boolean);
}

function fillOpenaiModelList(modelsValue, selectedValue = '') {
  const models = [...new Set(String(modelsValue || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean))];
  const selected = selectedValue || $('#openaiOcrModelInput').value.trim() || models[0] || '';
  if (selected && !models.includes(selected)) models.unshift(selected);
  $('#openaiModelSelect').innerHTML = models.map((model) => (
    `<option value="${escapeHtml(model)}"${model === selected ? ' selected' : ''}>${escapeHtml(model)}</option>`
  )).join('');
  if (selected) $('#openaiOcrModelInput').value = selected;
}

function syncModelSelectFromInput() {
  const value = $('#openaiOcrModelInput').value.trim();
  if (!value) return;
  const select = $('#openaiModelSelect');
  if (![...select.options].some((option) => option.value === value)) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = value;
    select.prepend(option);
  }
  select.value = value;
}

function syncOpenaiProofProviderFields() {
  const apiUrl = $('#openaiOcrApiUrlInput').value.trim().replace(/\/+$/, '');
  const token = $('#openaiOcrTokenInput').value.trim();
  const model = $('#openaiOcrModelInput').value.trim() || 'gpt-5.5';
  const reasoningEffort = $('#proofReasoningInput').value.trim() || 'medium';
  const models = openaiModelOptions().join(',');
  bridgeSettings.proof = {
    ...(bridgeSettings.proof || {}),
    provider: bridgeSettings.proof?.provider||'OpenAI',
    providers: {
      ...(bridgeSettings.proof?.providers || {}),
      OpenAI: {
        ...(bridgeSettings.proof?.providers?.OpenAI || {}),
        apiUrl,
        token,
        model,
        reviewModel: model,
        reasoningEffort,
        models: models || model,
      },
    },
  };
}

async function testProofModel() {
  syncOpenaiProofProviderFields();
  // 只保存本页编辑的 OpenAI 子树：全量快照会把其他窗口刚在模型中心配好的接口回滚掉。
  await window.cdrBridge.settingsSave({proof:{providers:{OpenAI:bridgeSettings.proof?.providers?.OpenAI||{}}}});
  const btn = $('#proofModelTestBtn');
  setButtonBusy(btn, '测试中...');
  try{
    const result = await window.cdrBridge.proofTestProvider();
    flashButtonResult(btn, result?.ok ? `成功 ${result.elapsedMs}ms` : (result?.error || '测试失败'));
  }catch(e){flashButtonResult(btn,'测试失败');}
}

async function fetchOpenaiModels() {
  syncOpenaiProofProviderFields();
  const button = $('#fetchOpenaiModelsBtn');
  button.disabled = true;
  setButtonBusy(button, '拉取中');
  try{
    const result = await window.cdrBridge.engineListModels({
      apiUrl: $('#openaiOcrApiUrlInput').value.trim(),
      token: $('#openaiOcrTokenInput').value.trim(),
    });
    if (!result?.ok) {
      flashButtonResult(button, '失败');
      return;
    }
    fillOpenaiModelList(result.models.join(','), $('#openaiOcrModelInput').value.trim() || result.models[0]);
    syncOpenaiProofProviderFields();
    flashButtonResult(button, `${result.models.length} 个`);
  }catch(e){
    flashButtonResult(button, '失败');
  }finally{
    button.disabled = false;
  }
}

async function saveSettings() {
  try{
    // Native toolbar drag order is saved at the point of interaction.
    if(typeof savePaddleWaitSettings==='function'&&paddleWaitDirty)await savePaddleWaitSettings();
  }catch(error){flashButtonResult($('#saveSettingsBtn'),'保存失败');return;}
  const theme = $('#themeSelect').value;
  const lastPlateCount = clampNumber($('#plateCountInput').value, 1, 99999, bridgeSettings.general?.lastPlateCount || appConfig.lastPlateCount || 33);
  const sizeOptions = getSizeOptions();
  const dockEnabled = $('#dockEnabledCheck').checked;
  // dockEnabledAtStartup() (main.js) only reads this once when the plugin process
  // starts — toggling it here changes what gets saved immediately, but every already-
  // open window (including this one) keeps running under whichever mode it started in
  // until CDR is fully closed and reopened.
  const dockEnabledChanged = dockEnabled !== !!bridgeSettings.general?.dockEnabled;
  // Deliberately omit modelHub here: providers are only saved from the model center,
  // so a stale window snapshot can never roll back APIs configured elsewhere.
  const patch={general:{
    theme,sound:$('#soundSelect').value,soundVolume:clampNumber($('#soundVolumeInput').value,0,300,85),
    showToast:$('#toastCheck').checked,fontSize:clampNumber($('#fontSizeInput').value,8,24,14),
    fontFamily:$('#fontFamilyInput').value,closeToTray:$('#closeTrayCheck').checked,
    dockEnabled,maxVisibleWindows:clampNumber($('#maxVisibleWindowsInput').value,0,15,6),
    lastPlateCount,lastSizeStart:sizeOptions.start,includeHalfSize:sizeOptions.includeHalf
  // 第六轮 W2/W3：校对和图校的开关现在都在设置页里，底部「保存设置」也要一并写下去
  //（它们各自的 change 事件已经即时保存过，这里是为了和页面上看到的完全一致）。
  },check:{mode:$('#checkModeSelect').value==='ai'?'ai':'exact',ignorePunctuation:$('#ignorePuncCheck').checked,ignoreCase:$('#ignoreCaseCheck').checked}
  ,proof:{ignoreSpaces:$('#proofIgnoreSpaceCheck').checked}};
  const saved = await window.cdrBridge.settingsSave(patch);
  // 和下面接口保存失败那条走同一套反馈：切到能看见提示的那一页 + 按钮闪字 + 就地文本。
  if(!saved?.ok){activateSettingsPage('engineSettings');const notice=$('#hubNotice');if(notice)notice.textContent='设置未保存：'+(saved?.error||'请重试');flashButtonResult($('#saveSettingsBtn'),'保存失败');return;}
  if (saved?.settings) bridgeSettings = saved.settings;
  // The bottom save button is what most users click after fetching models; persist the
  // model center draft too so the list is never lost between 拉取 and 功能栏 selection.
  const hubSaved = typeof persistHubProviders==='function' ? await persistHubProviders().catch(error=>({ok:false,error:error.message})) : null;
  if(hubSaved&&!hubSaved.ok){
    activateSettingsPage('engineSettings');
    $('#hubNotice').textContent='接口未保存：'+(hubSaved.error||'请重试')+'；其他设置已保存，接口草稿已保留。';
    flashButtonResult($('#saveSettingsBtn'),'接口未保存');return;
  }
  if (hubSaved?.ok) bridgeSettings = hubSaved.settings;
  appConfig = await window.cdrBridge.writeConfig({
    theme,
    lastPlateCount,
    lastSizeStart: sizeOptions.start,
    includeHalfSize: sizeOptions.includeHalf,
    closeToTray: $('#closeTrayCheck').checked,
  });
  applyConfig(appConfig, bridgeSettings);
  flashButtonResult($('#saveSettingsBtn'),dockEnabledChanged?'已保存，需重启':'已保存');
}

function displayHotkey(value) {
  return String(value || '')
    .replace(/Backquote/gi, '·')
    .replace(/`/g, '·')
    .replace(/CommandOrControl/gi, 'Ctrl')
    .replace(/Control/gi, 'Ctrl')
    .replace(/\s*\+\s*/g, '+')
    .trim();
}

function fontStack(value) {
  const family = String(value || 'Microsoft YaHei UI').replace(/["']/g, '');
  if (family === 'Consolas') return 'Consolas, "Microsoft YaHei UI", monospace';
  if (family === 'Microsoft YaHei UI') return '"Microsoft YaHei UI", "Microsoft YaHei", "Segoe UI", sans-serif';
  if (family === 'Segoe UI') return '"Segoe UI", "Microsoft YaHei UI", sans-serif';
  if (family === 'SimSun') return 'SimSun, "Microsoft YaHei UI", serif';
  return `"${family}", "Microsoft YaHei UI", sans-serif`;
}

function previewSoundVolume() {
  bridgeSettings.general = {
    ...(bridgeSettings.general || {}),
    soundVolume: clampNumber($('#soundVolumeInput').value, 0, 300, 85),
  };
  clearTimeout(soundPreviewTimer);
  soundPreviewTimer = setTimeout(() => {
    playSuccessSound();
  }, 120);
}

function playSuccessSound() {
  const sound = bridgeSettings.general?.sound || 'Ding';
  if (sound === 'Silent') return;
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    const context = new AudioContext();
    const gain = context.createGain();
    const volume = Math.max(0, Math.min(3, Number(bridgeSettings.general?.soundVolume ?? 85) / 100));
    gain.gain.value = volume;
    gain.connect(context.destination);
    const now = context.currentTime;
    const notes = sound === 'Coin' ? [880, 1320] : sound === 'LevelUp' ? [660, 880, 1175] : sound === 'Tech' ? [740, 988] : [784, 1046];
    notes.forEach((freq, index) => {
      const osc = context.createOscillator();
      const noteGain = context.createGain();
      osc.type = sound === 'Tech' ? 'square' : 'sine';
      osc.frequency.value = freq;
      noteGain.gain.setValueAtTime(0, now + index * 0.08);
      noteGain.gain.linearRampToValueAtTime(0.72, now + index * 0.08 + 0.012);
      noteGain.gain.exponentialRampToValueAtTime(0.001, now + index * 0.08 + 0.16);
      osc.connect(noteGain).connect(gain);
      osc.start(now + index * 0.08);
      osc.stop(now + index * 0.08 + 0.18);
    });
    setTimeout(() => context.close(), 520);
  } catch {
    // Ignore sound playback failures; Electron may block audio until user interaction.
  }
}

function bindHotkeyCapture(input, options = {}) {
  input.addEventListener('keydown', async (event) => {
    if (event.key === 'Tab') return;
    event.preventDefault();
    if (event.key === 'Backspace' || event.key === 'Delete' || event.key === 'Escape') {
      input.value = '';
      return;
    }
    const key = normalizeKeyLabel(event);
    if (!key) return;
    const parts = [];
    if (event.ctrlKey || event.metaKey) parts.push('Ctrl');
    if (event.altKey) parts.push('Alt');
    if (event.shiftKey) parts.push('Shift');
    const isModifierOnly = ['Ctrl', 'Alt', 'Shift'].includes(key);
    if (!isModifierOnly) parts.push(key);
    if (!parts.length || isModifierOnly) return;
    if (!options.allowBare && parts.length === 1) return;
    input.value = parts.join('+');
    if (typeof options.onChange === 'function') await options.onChange();
  });
}

function normalizeKeyLabel(event) {
  if (event.code === 'Backquote' || event.key === '`' || event.key === '·') return '·';
  const key = event.key || '';
  if (key === 'Control' || key === 'Meta') return 'Ctrl';
  if (key === 'Alt') return 'Alt';
  if (key === 'Shift') return 'Shift';
  if (key.length === 1) return key.toUpperCase();
  if (/^F\d{1,2}$/.test(key)) return key;
  return key.length <= 12 ? key : '';
}

function fmt(value, digits = 4) {
  if (!Number.isFinite(Number(value))) return String(value);
  const rounded = Number(Number(value).toFixed(digits));
  return Number.isInteger(rounded) ? String(rounded) : String(rounded).replace(/\.?0+$/, '');
}

function fmtFixed(value, digits = 1) {
  if (!Number.isFinite(Number(value))) return String(value);
  return Number(value).toFixed(digits);
}

function shortName(filePath) {
  return String(filePath || '').split(/[\\/]/).pop() || String(filePath || '');
}

function clampNumber(value, min, max, fallback) {
  const number = parseInt(value, 10);
  if (!Number.isInteger(number)) return fallback;
  return Math.max(min, Math.min(max, number));
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

init().then(initPluginUI).catch(error=>{window.cdrBridge.pluginFault('界面初始化失败：'+error.message);document.body.insertAdjacentHTML('beforeend',`<p role="alert">初始化失败：${escapeHtml(error.message)}</p>`);});
