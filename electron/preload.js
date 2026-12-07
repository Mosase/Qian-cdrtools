const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cdrBridge', {
  setEditing: value=>ipcRenderer.invoke('plugin:editing',value),
  onSettings: callback=>ipcRenderer.on('plugin:settings',(_e,value)=>callback(value)),
  pluginOptions: () => ipcRenderer.invoke('plugin:options'),
  pluginSaveOptions: (payload) => ipcRenderer.invoke('plugin:saveOptions', payload),
  pluginLaunch: () => ipcRenderer.invoke('plugin:launch'),
  pluginViewReady: () => ipcRenderer.invoke('plugin:viewReady'),
  pluginFault: (message) => ipcRenderer.invoke('plugin:fault',message),
  imageCapture: () => ipcRenderer.invoke('imagegen:capture'),
  imageOptions: size=>ipcRenderer.invoke('imagegen:options',size),
  imageGenerate: (prompt) => ipcRenderer.invoke('imagegen:run',prompt),
  imageCancel: () => ipcRenderer.invoke('imagegen:cancel'),
  imageSave: () => ipcRenderer.invoke('imagegen:save'),
  imageImport:()=>ipcRenderer.invoke('imagegen:import'),
  vectorExe:()=>ipcRenderer.invoke('imagegen:vectorExe'),
  vectorSend:()=>ipcRenderer.invoke('imagegen:vectorSend'),
  vectorImport:()=>ipcRenderer.invoke('imagegen:vectorImport'),
  onVectorResult:callback=>ipcRenderer.on('imagegen:vectorResult',(_e,value)=>callback(value)),
  onImageProgress:callback=>{
    const handler=(_e,value)=>callback(value);
    ipcRenderer.on('imagegen:progress',handler);
    return ()=>ipcRenderer.removeListener('imagegen:progress',handler);
  },
  toolbarGet: () => ipcRenderer.invoke('plugin:toolbarGet'),
  toolbarSave: (items) => ipcRenderer.invoke('plugin:toolbarSave',items),
  pluginRendered: (payload) => ipcRenderer.invoke('plugin:rendered',payload),
  pluginLocate: (payload) => ipcRenderer.invoke('plugin:locate', payload),
  pluginRecord: (payload) => ipcRenderer.invoke('plugin:record', payload),
  clearDimensions:()=>ipcRenderer.invoke('plugin:clearDimensions'),
  blackConvert: (payload) => ipcRenderer.invoke('plugin:blackConvert', payload),
  exportImage: (payload) => ipcRenderer.invoke('plugin:exportImage', payload),
  ocrPreviewReplace: payload => ipcRenderer.invoke('plugin:previewReplaceText', payload),
  ocrReplaceText: (payload) => ipcRenderer.invoke('plugin:replaceText', payload),
  pluginExecute: (id) => ipcRenderer.invoke('plugin:execute', id),
  dataStats: () => ipcRenderer.invoke('data:stats'),
  dataClear: () => ipcRenderer.invoke('data:clear'),
  dataPolicy: (policy) => ipcRenderer.invoke('data:policy', policy),
  onPluginLaunch: (fn) => { ipcRenderer.removeAllListeners('plugin:launch'); ipcRenderer.on('plugin:launch', (_e,v)=>fn(v)); },
  onDataCleared: (fn) => { ipcRenderer.removeAllListeners('data:cleared'); ipcRenderer.on('data:cleared', (_e,v)=>fn(v)); },
  onDataEvicted: (fn) => { ipcRenderer.removeAllListeners('data:evicted'); ipcRenderer.on('data:evicted', (_e,v)=>fn(v)); },
  dataFailures: (limit) => ipcRenderer.invoke('data:failures', limit),
  readConfig: () => ipcRenderer.invoke('config:read'),
  writeConfig: (patch) => ipcRenderer.invoke('config:write', patch),
  calcLayout: (inputText, plateCount) => ipcRenderer.invoke('calc:layout', inputText, plateCount),
  calcSum: (inputText) => ipcRenderer.invoke('calc:sum', inputText),
  calcDivide: (inputText) => ipcRenderer.invoke('calc:divide', inputText),
  setTopmost: (topmost) => ipcRenderer.invoke('app:setTopmost', topmost),
  quitApp: () => ipcRenderer.invoke('app:quit'),
  openMainDraft: () => ipcRenderer.invoke('dialog:openMainDraft'),
  openOutputDirectory: () => ipcRenderer.invoke('dialog:openOutputDirectory'),
  saveText: (payload) => ipcRenderer.invoke('dialog:saveText', payload),
  openPath: (targetPath) => ipcRenderer.invoke('shell:openPath', targetPath),
  settingsGet: () => ipcRenderer.invoke('bridge:settingsGet'),
  providersSave: changes => ipcRenderer.invoke('bridge:providersSave',changes),
  settingsSave: (settings) => ipcRenderer.invoke('bridge:settingsSave', settings),
  checkCompare: (payload) => ipcRenderer.invoke('check:compare', payload),
  readCdrText: scope=>ipcRenderer.invoke('plugin:readText',scope),
  proofDefaultPrompt: ()=>ipcRenderer.invoke('proof:defaultPrompt'),
  onProofProgress: callback=>ipcRenderer.on('proof:progress',(_e,value)=>callback(value)),
  proofCaptureSelection: () => ipcRenderer.invoke('proof:captureSelection'),
  proofGetLastResult: () => ipcRenderer.invoke('proof:getLastResult'),
  proofTestProvider: () => ipcRenderer.invoke('proof:testProvider'),
  ocrTestLatency: (payload) => ipcRenderer.invoke('ocr:testLatency', payload),
  ocrCaptureRecognize: () => ipcRenderer.invoke('ocr:captureRecognize'),
  ocrDefaultPrompt: () => ipcRenderer.invoke('ocr:defaultPrompt'),
  checkDefaultPrompt: () => ipcRenderer.invoke('check:defaultPrompt'),
  dataFolders: () => ipcRenderer.invoke('data:folders'),
  hubFirstToken: payload=>ipcRenderer.invoke('modelhub:latency',payload),
  hubListModels: payload=>ipcRenderer.invoke('modelhub:list',payload),
  engineListModels: (payload) => ipcRenderer.invoke('engine:listModels', payload),
  onOcrSnipResult: (callback) => {
    ipcRenderer.removeAllListeners('ocr:snipResult');
    ipcRenderer.on('ocr:snipResult', (_event, payload) => callback(payload));
  },
  onProofResult: (callback) => {
    ipcRenderer.removeAllListeners('proof:result');
    ipcRenderer.on('proof:result', (_event, payload) => callback(payload));
  },
  onOcrResult: (callback) => {
    ipcRenderer.removeAllListeners('ocr:result');
    ipcRenderer.on('ocr:result', (_event, payload) => callback(payload));
  },
  onOcrProgress: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('ocr:progress', handler);
    return () => ipcRenderer.removeListener('ocr:progress', handler);
  },
  writeClipboard: (text) => ipcRenderer.invoke('clipboard:writeText', text),
});
