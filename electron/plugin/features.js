'use strict';
// 功能清单唯一来源：窗口标题（主进程）、工具名（控制器）、工具下拉/工具栏编辑器（渲染端）共用。
// 浏览器端通过 <script> 引入挂到全局 CDR_FEATURES，Node 端 require。
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CDR_FEATURES = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  const titles = {
    same: '选择相同', group: '智能群组', layout: '快速排版', replace: '精确替换', center: '批量入框',
    dimensions: '尺寸标注', unify: '统一尺寸', black: '四色黑转单色黑', export: '导图',
    calc: '计算', check: '校对', proof: '图校', ocr: 'OCR', imagegen: '生图', settings: '设置',
  };
  return {
    titles,
    toolOrder: ['same', 'group', 'layout', 'replace', 'center', 'dimensions', 'unify', 'black', 'export'],
    panelOrder: ['calc', 'check', 'proof', 'ocr', 'imagegen'],
  };
});
