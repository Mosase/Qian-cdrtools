'use strict';
// Preload for the P3/C 组 dock chrome view (electron/renderer/dock.html) — a separate,
// much smaller surface than the main preload.js: this view only ever shows a tab strip,
// never touches CDR or plugin data directly.
//
// 2026-09-09 简化：组合/比例/标签-堆叠切换不再是这个 view 自己的按钮和下拉，改成拖拽
// 手势（dragMove/dragDrop/dragCancel，主进程按屏幕坐标做命中判定）和右键菜单
// （tabContextMenu，菜单本身由主进程用原生 Menu 弹出，这个 view 不渲染任何下拉）。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dockBridge', {
  onState: callback => ipcRenderer.on('dock:state', (_e, value) => callback(value)),
  onDropHint: callback => ipcRenderer.on('dock:dropHint', (_e, value) => callback(value)),
  activate: key => ipcRenderer.invoke('dock:activate', key),
  hide: key => ipcRenderer.invoke('dock:hide', key),
  dragDrop: payload => ipcRenderer.invoke('dock:dragDrop', payload),
  dragCancel: () => ipcRenderer.invoke('dock:dragCancel'),
  tabContextMenu: key => ipcRenderer.invoke('dock:tabContextMenu', key),
  // E2: no system title bar to drag by anymore — the grip streams pointer screen
  // coordinates to the main process, which moves the real container (see main.js's
  // dock:windowDrag* handlers and dock.html's grip pointer handlers).
  windowDragStart: payload => ipcRenderer.invoke('dock:windowDragStart', payload),
  windowDragMove: payload => ipcRenderer.invoke('dock:windowDragMove', payload),
  windowDragEnd: () => ipcRenderer.invoke('dock:windowDragEnd'),
  // E5: right-click on empty chrome-bar space (the grip, or the bar itself outside any
  // tab) — same menu as a tab's context menu minus the tab-specific "拆出" item.
  barContextMenu: () => ipcRenderer.invoke('dock:barContextMenu'),
  // H2: minimize/close buttons in .dock-actions (replaces the old .dock-grip).
  minimize: () => ipcRenderer.invoke('dock:minimize'),
  closeWindow: () => ipcRenderer.invoke('dock:closeWindow'),
});
