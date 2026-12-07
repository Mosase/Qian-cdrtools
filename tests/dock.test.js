'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DockStore, createDockManager } = require('../electron/plugin/dock');

test('a new key starts as its own solo group', () => {
  const store = new DockStore();
  const group = store.createSoloGroup('same');
  assert.equal(group.order.length, 1);
  assert.equal(group.order[0], 'same');
  assert.equal(group.active, 'same');
  assert.equal(store.isSolo(group.id), true);
  assert.equal(store.groupFor('same'), group);
});

test('creating a solo group twice for the same key is rejected', () => {
  const store = new DockStore();
  store.createSoloGroup('same');
  assert.throws(() => store.createSoloGroup('same'));
});

test('merge moves a key into another group and rebalances sizes', () => {
  const store = new DockStore();
  const a = store.createSoloGroup('same');
  const b = store.createSoloGroup('ocr');
  store.merge(a.id, 'ocr');
  assert.deepEqual(a.order, ['same', 'ocr']);
  assert.equal(a.active, 'ocr');
  assert.equal(a.sizes.same, 0.5);
  assert.equal(a.sizes.ocr, 0.5);
  // The group 'ocr' used to belong to is gone — groups never linger empty.
  assert.equal(store.groups.has(b.id), false);
  assert.equal(store.groupFor('ocr'), a);
});

test('merging a key that is already in the target group is a no-op', () => {
  const store = new DockStore();
  const a = store.createSoloGroup('same');
  store.merge(a.id, 'same');
  assert.deepEqual(a.order, ['same']);
});

test('merge into a missing group throws', () => {
  const store = new DockStore();
  store.createSoloGroup('same');
  assert.throws(() => store.merge('does-not-exist', 'same'));
});

test('split pulls a member out into its own solo group, leaving the rest behind', () => {
  const store = new DockStore();
  const a = store.createSoloGroup('same');
  store.merge(a.id, 'ocr');
  store.merge(a.id, 'proof');
  const split = store.split('ocr');
  assert.notEqual(split.id, a.id);
  assert.deepEqual(split.order, ['ocr']);
  assert.deepEqual(a.order, ['same', 'proof']);
  assert.equal(a.sizes.same, 0.5);
  assert.equal(a.sizes.proof, 0.5);
  assert.equal(store.groupFor('ocr'), split);
});

test('splitting an already-solo key is a no-op that returns the same group', () => {
  const store = new DockStore();
  const a = store.createSoloGroup('same');
  const result = store.split('same');
  assert.equal(result, a);
});

test('split on an unknown key throws', () => {
  const store = new DockStore();
  assert.throws(() => store.split('ghost'));
});

test('removeKey drops the key and cleans up an emptied group', () => {
  const store = new DockStore();
  const a = store.createSoloGroup('same');
  store.removeKey('same');
  assert.equal(store.groupFor('same'), null);
  assert.equal(store.groups.has(a.id), false);
});

test('removeKey on a multi-member group keeps the rest and reassigns active', () => {
  const store = new DockStore();
  const a = store.createSoloGroup('same');
  store.merge(a.id, 'ocr');
  a.active = 'ocr';
  store.removeKey('ocr');
  assert.deepEqual(a.order, ['same']);
  assert.equal(a.active, 'same');
  assert.equal(store.groups.has(a.id), true);
});

test('removeKey on an unknown key is a harmless no-op', () => {
  const store = new DockStore();
  assert.doesNotThrow(() => store.removeKey('ghost'));
});

test('setMode accepts tabs/stack and rejects anything else', () => {
  const store = new DockStore();
  const a = store.createSoloGroup('same');
  store.setMode(a.id, 'stack');
  assert.equal(a.mode, 'stack');
  assert.throws(() => store.setMode(a.id, 'floating'));
});

test('reorder accepts a permutation of the current members', () => {
  const store = new DockStore();
  const a = store.createSoloGroup('same');
  store.merge(a.id, 'ocr');
  store.merge(a.id, 'proof');
  store.reorder(a.id, ['proof', 'same', 'ocr']);
  assert.deepEqual(a.order, ['proof', 'same', 'ocr']);
});

test('reorder rejects a list that adds, drops or duplicates a member', () => {
  const store = new DockStore();
  const a = store.createSoloGroup('same');
  store.merge(a.id, 'ocr');
  assert.throws(() => store.reorder(a.id, ['same']));
  assert.throws(() => store.reorder(a.id, ['same', 'ocr', 'proof']));
  assert.throws(() => store.reorder(a.id, ['same', 'same']));
});

// C3: hitTest()/applyDrop() are pure geometry + existing-mutation dispatch, so they're
// exercised here against minimal stand-ins for BaseWindow/WebContentsView rather than
// real Electron — no window ever actually renders, only the bookkeeping methods run.
let _fakeWcId = 1;
class FakeWebContents {
  constructor() { this.id = _fakeWcId++; this._destroyed = false; }
  loadFile() { return Promise.resolve(); }
  send(channel, payload) { (this.sent ||= []).push({ channel, payload }); }
  isDestroyed() { return this._destroyed; }
  close() { this._destroyed = true; }
  setZoomFactor() {}
}
class FakeWebContentsView {
  constructor(opts) { this.opts = opts; this.webContents = new FakeWebContents(); }
  setBounds(b) { this.bounds = b; }
}
class FakeContentViewTree {
  constructor() { this.children = []; }
  addChildView(v) { if (!this.children.includes(v)) this.children.push(v); }
  removeChildView(v) { this.children = this.children.filter(c => c !== v); }
}
class FakeBaseWindow {
  constructor(opts) {
    this.opts = opts;
    this.contentView = new FakeContentViewTree();
    this._destroyed = false; this._visible = false; this._focused = false;
    this._bounds = { x: opts.x || 0, y: opts.y || 0, width: opts.width || 400, height: opts.height || 500 };
  }
  getBounds() { this.getBoundsCalls = (this.getBoundsCalls || 0) + 1; return this._bounds; }
  getContentBounds() { return this._bounds; }
  setContentBounds(b) { this._bounds = { ...this._bounds, ...b }; }
  isDestroyed() { return this._destroyed; }
  isVisible() { return this._visible; }
  isFocused() { return this._focused; }
  isMinimized() { return this._minimized || false; }
  minimize() { this._minimized = true; }
  // 第七轮 C1：真机上 restore() = SW_RESTORE（激活，要 owner 线程配合），
  // showInactive() = SW_SHOWNOACTIVATE（同样能把最小化的窗口还原，但不激活）。
  // 假窗口按这个语义实现，计数用来断言 dock.js 走的是哪一条。
  restore() { this.restoreCalls = (this.restoreCalls || 0) + 1; this._minimized = false; }
  show() { this.showCalls = (this.showCalls || 0) + 1; this._visible = true; this._minimized = false; }
  showInactive() { this.showInactiveCalls = (this.showInactiveCalls || 0) + 1; this._visible = true; this._minimized = false; }
  hide() { this._visible = false; }
  focus() { this._focused = true; }
  destroy() { this._destroyed = true; this._visible = false; this.emit('closed'); }
  setSkipTaskbar() {}
  setAlwaysOnTop() {}
  setTitle() {}
  setMinimumSize() {}
  setBounds(b) { this._bounds = { ...this._bounds, ...b }; }
  getNormalBounds() { return this._bounds; }
  getNativeWindowHandle() { return Buffer.alloc(0); }
  on(event, cb) { (this.listeners ||= new Map()).set(event, [...(this.listeners.get(event) || []), cb]); }
  removeListener(event, cb) { this.listeners?.set(event, (this.listeners.get(event) || []).filter(f => f !== cb)); }
  listenerCount(event) { return (this.listeners?.get(event) || []).length; }
  emit(event, ...args) { for (const cb of [...(this.listeners?.get(event) || [])]) cb(...args); }
  hookWindowMessage() {}
}
function makeManager(overrides = {}) {
  return createDockManager({
    BaseWindow: FakeBaseWindow,
    WebContentsView: FakeWebContentsView,
    resolveIconPath: () => '',
    contentHtmlPath: '', contentPreloadPath: '', chromeHtmlPath: '', chromePreloadPath: '',
    isSmoke: true,
    isQuitting: () => false,
    retireFeatureWindow: () => {},
    hostResponsive: () => true,
    requestHostFocus: () => null,
    ...overrides,
  });
}
function openSolo(manager, key, bounds, { focus = true } = {}) {
  const { container } = manager.createSolo(key, { title: key, bounds, webPreferences: {}, callbacks: {} });
  manager.showKey(key, { focus });
  return container;
}

test('hitTest: only the target\'s 26px title bar counts as a drop target; excludeGroupId skips a container', () => {
  const manager = makeManager();
  openSolo(manager, 'a', { x: 0, y: 0, width: 200, height: 400 });
  openSolo(manager, 'b', { x: 1000, y: 0, width: 200, height: 400 });
  const groupIdA = manager.groupIdForKey('a'), groupIdB = manager.groupIdForKey('b');
  // 2026-09-09 第三轮（H1，"只有拖到另一个功能的标题栏上才合并"）：只有落在对方这条
  // 26px 标题条上才算命中；落在正文（哪怕仍在同一容器边界内）一律 null，不再像旧版
  // 那样把整个容器矩形都当成落点。
  assert.deepEqual(manager.hitTest(100, 10), { groupId: groupIdA, zone: 'tabs' });
  assert.equal(manager.hitTest(100, 27), null, 'just below the 26px chrome bar is not a drop target');
  assert.equal(manager.hitTest(100, 100), null, 'the window body is not a drop target');
  assert.equal(manager.hitTest(100, 350), null);
  assert.deepEqual(manager.hitTest(1100, 10), { groupId: groupIdB, zone: 'tabs' });
  assert.equal(manager.hitTest(5000, 5000), null);
  // excludeGroupId: a whole-window drag has already moved the dragged container to sit
  // right under the cursor — without excluding it, hitTest would trivially "hit" the
  // window dragging itself on every single frame.
  assert.equal(manager.hitTest(100, 10, { excludeGroupId: groupIdA }), null);
  assert.deepEqual(manager.hitTest(100, 10, { excludeGroupId: groupIdB }), { groupId: groupIdA, zone: 'tabs' });
  // Overlapping containers: the focused one wins over pure insertion order. Real OS
  // window focus is exclusive, so only 'd' is ever focused here (never both at once).
  const manager2 = makeManager();
  openSolo(manager2, 'c', { x: 0, y: 0, width: 200, height: 400 }, { focus: false });
  const dContainer = openSolo(manager2, 'd', { x: 0, y: 0, width: 200, height: 400 }, { focus: false });
  dContainer.focus();
  assert.equal(manager2.hitTest(100, 10).groupId, manager2.groupIdForKey('d'));
});

test('applyDrop: same-group tab drag only reorders, never merges', () => {
  const manager = makeManager();
  openSolo(manager, 'a', { x: 0, y: 0, width: 300, height: 400 });
  openSolo(manager, 'b', { x: 0, y: 0, width: 1, height: 1 });
  openSolo(manager, 'c', { x: 0, y: 0, width: 1, height: 1 });
  manager.mergeInto('a', 'b');
  manager.mergeInto('a', 'c'); // order is now [a, b, c]
  const groupId = manager.groupIdForKey('a');
  const result = manager.applyDrop('a', { groupId, zone: 'tabs' }, { x: 250 }); // rightmost of 3 equal tabs
  assert.equal(result.ok, true); assert.equal(result.action, 'reorder');
  assert.deepEqual(manager.store.groups.get(groupId).order, ['b', 'c', 'a']);
});

test('applyDrop: cross-group drop on a tab strip merges into tabs at the dropped position', () => {
  const manager = makeManager();
  openSolo(manager, 'a', { x: 0, y: 0, width: 200, height: 400 });
  openSolo(manager, 'b', { x: 500, y: 0, width: 1, height: 1 });
  const groupIdA = manager.groupIdForKey('a');
  const result = manager.applyDrop('b', { groupId: groupIdA, zone: 'tabs' }, { x: 20 }); // left edge -> front
  assert.equal(result.ok, true); assert.equal(result.action, 'merge-tabs');
  const group = manager.store.groups.get(groupIdA);
  assert.deepEqual(group.order, ['b', 'a']);
  assert.equal(group.mode, 'tabs');
  assert.equal(manager.groupIdForKey('b'), groupIdA);
});

// N3: 拖动不再支持"拖到空处拆分"——dock:windowDragMove 已经把窗口物理移动到当前位置，
// hit===null 时 applyDrop 只是确认一下"就停在这儿"，group 不受影响。拆分只走右键菜单
// （splitOut 本身的用例在 dock-ui.js 里，原样保留）。
test('applyDrop: dropping outside every container is a no-op — the window stays put, group unchanged', () => {
  const manager = makeManager();
  openSolo(manager, 'a', { x: 0, y: 0, width: 200, height: 400 });
  openSolo(manager, 'b', { x: 0, y: 0, width: 1, height: 1 });
  manager.mergeInto('a', 'b');
  const originalGroupId = manager.groupIdForKey('a');
  const result = manager.applyDrop('b', null, { x: 900, y: 900 });
  assert.equal(result.ok, true); assert.equal(result.action, 'move');
  assert.equal(manager.groupIdForKey('b'), originalGroupId);
  assert.deepEqual(manager.store.groups.get(originalGroupId).order.sort(), ['a', 'b']);
});

test('applyDrop: an unknown key is rejected instead of throwing', () => {
  const manager = makeManager();
  openSolo(manager, 'a', { x: 0, y: 0, width: 200, height: 400 });
  const result = manager.applyDrop('ghost', null, { x: 0, y: 0 });
  assert.equal(result.ok, false);
});

// H1: whole-window drag (blank/button-area drag, or a solo window's tab drag) — the
// dragged group's members are merged into the target's group one by one, not just the
// one key that happened to be sent as the drag's representative.
test('applyDrop: whole:true merges every member of the dragged group, not just the given key', () => {
  const manager = makeManager();
  openSolo(manager, 'a', { x: 0, y: 0, width: 200, height: 400 });
  openSolo(manager, 'b', { x: 0, y: 0, width: 1, height: 1 });
  openSolo(manager, 'c', { x: 500, y: 0, width: 200, height: 400 });
  manager.mergeInto('a', 'b'); // a's group is now [a, b]
  const sourceGroupId = manager.groupIdForKey('a');
  const targetGroupId = manager.groupIdForKey('c');
  const result = manager.applyDrop('a', { groupId: targetGroupId, zone: 'tabs' }, { whole: true });
  assert.equal(result.ok, true); assert.equal(result.action, 'merge-whole');
  const group = manager.store.groups.get(targetGroupId);
  assert.deepEqual([...group.order].sort(), ['a', 'b', 'c']);
  assert.equal(manager.groupIdForKey('a'), targetGroupId);
  assert.equal(manager.groupIdForKey('b'), targetGroupId, 'b came along even though only a was named in the drop');
  assert.equal(manager.containers.has(sourceGroupId), false, 'the now-empty source container is torn down');
});

test('applyDrop: whole:true with no hit is a no-op — windowDragMove already physically moved the window there', () => {
  const manager = makeManager();
  openSolo(manager, 'a', { x: 0, y: 0, width: 200, height: 400 });
  const result = manager.applyDrop('a', null, { whole: true });
  assert.equal(result.ok, true); assert.equal(result.action, 'move');
  assert.equal(manager.hasKey('a'), true, 'the window was not split or otherwise touched');
});

test('applyDrop: whole:true dropped back onto its own group is a no-op, not a self-merge', () => {
  const manager = makeManager();
  openSolo(manager, 'a', { x: 0, y: 0, width: 200, height: 400 });
  openSolo(manager, 'b', { x: 0, y: 0, width: 1, height: 1 });
  manager.mergeInto('a', 'b');
  const groupId = manager.groupIdForKey('a');
  const result = manager.applyDrop('a', { groupId, zone: 'tabs' }, { whole: true });
  assert.equal(result.ok, true); assert.equal(result.action, 'move');
  assert.deepEqual(manager.store.groups.get(groupId).order.sort(), ['a', 'b']);
});

// ===== 第七轮 C：属窗激活链 + 内存/泄漏/GC =====

test('C1: showKey un-minimizes without SW_RESTORE, and merge never uses the activating show()', () => {
  const manager = makeManager();
  const a = openSolo(manager, 'a', { x: 0, y: 0, width: 200, height: 400 });
  const b = openSolo(manager, 'b', { x: 1000, y: 0, width: 200, height: 400 });
  // 最小化之后再点工具栏：要还原，但不能走 restore()（SW_RESTORE 会激活，进激活链）。
  a.minimize();
  a.restoreCalls = 0;
  manager.showKey('a');
  assert.equal(a.isMinimized(), false, '窗口必须被还原出来');
  assert.equal(a.restoreCalls, 0, 'restore() 走激活链，宿主忙时会同步卡住主进程');
  // 拖拽合并：targetContainer 是已注册的 CDR 属窗，这里原来是裸 show()。
  b.hide();
  a.showCalls = 0; b.showCalls = 0; b.showInactiveCalls = 0;
  manager.mergeInto('b', 'a');   // 目标是 b 的容器，把 a 搬进去
  assert.equal(b.showCalls, 0, 'mergeInto 不能用 show()');
  assert.ok(b.showInactiveCalls > 0, 'mergeInto 要用 showInactive()');
  assert.equal(b.isVisible(), true);
});

test('C1: splitOut uses showInactive() too', () => {
  const manager = makeManager();
  openSolo(manager, 'a', { x: 0, y: 0, width: 200, height: 400 });
  openSolo(manager, 'b', { x: 1000, y: 0, width: 200, height: 400 });
  manager.mergeInto('a', 'b');   // 目标 a 的容器，把 b 搬进去
  const solo = manager.splitOut('b');
  const container = manager.containers.get(solo.id);
  assert.equal(container.showCalls, undefined, 'splitOut 不能用 show()');
  assert.ok(container.showInactiveCalls > 0);
  assert.equal(container.isVisible(), true, '拆出来的窗口必须看得见');
});

test('C2: move/resize listeners follow the key to its new container', () => {
  // 泄漏只在**旧容器还活着**时才成立：源 group 只有这一个成员时，容器随合并一起销毁，
  // 上面的监听器本来就跟着一起没了。所以这里让源容器留有另一个成员。
  const manager = makeManager();
  const a = openSolo(manager, 'a', { x: 0, y: 0, width: 200, height: 400 });
  const b = openSolo(manager, 'b', { x: 1000, y: 0, width: 200, height: 400 });
  openSolo(manager, 'c', { x: 2000, y: 0, width: 200, height: 400 });
  manager.mergeInto('b', 'c');           // b 的容器里现在有 b 和 c
  let moves = 0;
  manager.facadeFor('c').on('move', () => { moves++; });
  assert.equal(b.listenerCount('move'), 1);
  manager.mergeInto('a', 'c');           // c 搬到 a 的容器，b 的容器因为还有 b 而存活
  assert.equal(b.isDestroyed(), false, '源容器必须还活着，否则测不到这个泄漏');
  assert.equal(b.listenerCount('move'), 0, '旧容器上的监听器必须摘掉（泄漏 + 闭包一起留住回调）');
  assert.equal(a.listenerCount('move'), 1, '新容器上必须有——否则窗口位置保存从此失效');
  a.emit('move');
  assert.equal(moves, 1);
  // 再拆回独立窗口，还要跟着走。
  const solo = manager.splitOut('c');
  const container = manager.containers.get(solo.id);
  assert.equal(a.listenerCount('move'), 0);
  assert.equal(container.listenerCount('move'), 1);
  container.emit('move');
  assert.equal(moves, 2);
  // 旧容器已经销毁时不能去碰它（会抛），只把新的挂上。
  const d = openSolo(manager, 'd', { x: 3000, y: 0, width: 200, height: 400 });
  manager.facadeFor('d').on('resize', () => {});
  assert.doesNotThrow(() => manager.mergeInto('a', 'd'));
  assert.equal(d.isDestroyed(), true);
  assert.equal(a.listenerCount('resize'), 2, '容器自己的 _wireContainer resize + 搬过来的这一个');
});

test('C3: closing a container clears every map keyed by it', () => {
  const manager = makeManager();
  openSolo(manager, 'a', { x: 0, y: 0, width: 200, height: 400 });
  const groupId = manager.groupIdForKey('a');
  const container = manager.containers.get(groupId);
  const chromeId = manager.chromeViews.get(groupId).webContents.id;
  manager.toggleCollapse('a');
  assert.equal(manager.collapsed.has(groupId), true);
  assert.equal(manager.groupIdForChromeWebContentsId(chromeId), groupId);
  assert.ok(manager.lastStateSignature.has(groupId));
  container.emit('closed');
  assert.equal(manager.containers.has(groupId), false);
  assert.equal(manager.chromeViews.has(groupId), false);
  assert.equal(manager.groupIdForChromeWebContentsId(chromeId), undefined, 'chromeGroupByWebContentsId 残留');
  assert.equal(manager.lastStateSignature.has(groupId), false, 'lastStateSignature 残留');
  assert.equal(manager.collapsed.has(groupId), false, 'collapsed 残留');
});

test('C4: a background tab is retired once it has been idle, a visible one never is', () => {
  const retired = [];
  const manager = makeManager({ retireFeatureWindow: key => retired.push(key) });
  openSolo(manager, 'a', { x: 0, y: 0, width: 200, height: 400 });
  openSolo(manager, 'b', { x: 1000, y: 0, width: 200, height: 400 });
  manager.mergeInto('a', 'b');   // 目标 a 的容器，把 b 搬进去   // tabs 模式：a 变成后台标签
  assert.equal(manager.isKeyShown('b'), true);
  assert.equal(manager.isKeyShown('a'), false);
  // 第一次扫描只记时刻，不回收。
  assert.deepEqual(manager.sweepIdleMembers(60000), []);
  assert.equal(manager.hiddenSince.has('a'), true);
  // 空闲阈值到了才回收，而且只回收后台的那个。
  assert.deepEqual(manager.sweepIdleMembers(0), ['a']);
  assert.deepEqual(retired, ['a']);
  // 回到前台的成员要把计时清掉，不能被回收。
  manager.showKey('b');
  manager.sweepIdleMembers(0);
  assert.equal(manager.hiddenSince.has('b'), false);
  assert.deepEqual(retired, ['a']);
  // smoke 模式下不启动扫描，免得把测试窗口收掉。
  assert.equal(manager.startIdleSweep(), null);
});

test('C5: the tab strip is only re-sent when something other than pixels changed', () => {
  const manager = makeManager();
  openSolo(manager, 'a', { x: 0, y: 0, width: 200, height: 400 });
  const groupId = manager.groupIdForKey('a');
  const chrome = manager.chromeViews.get(groupId).webContents;
  const before = chrome.sent.filter(m => m.channel === 'dock:state').length;
  for (let i = 0; i < 20; i++) manager._relayout(groupId);   // 模拟 20 个 resize 帧
  assert.equal(chrome.sent.filter(m => m.channel === 'dock:state').length, before, '几何没变就不该重发');
  manager.titleOf.set('a', '换了个标题');
  manager._relayout(groupId);
  const after = chrome.sent.filter(m => m.channel === 'dock:state');
  assert.equal(after.length, before + 1, '标题变了必须重发');
  assert.equal(after.at(-1).payload.members[0].title, '换了个标题');
});

test('C6: a drag re-uses one container-geometry snapshot instead of probing Win32 每帧', () => {
  const manager = makeManager();
  openSolo(manager, 'a', { x: 0, y: 0, width: 200, height: 400 });
  const b = openSolo(manager, 'b', { x: 1000, y: 0, width: 200, height: 400 });
  const groupIdA = manager.groupIdForKey('a');
  manager.beginDragHitTest();
  b.getBoundsCalls = 0;
  for (let i = 0; i < 50; i++) manager.hitTest(1010, 10, { excludeGroupId: groupIdA });
  assert.equal(b.getBoundsCalls, 1, '50 帧只该量一次几何');
  assert.deepEqual(manager.hitTest(1010, 10, { excludeGroupId: groupIdA }), { groupId: manager.groupIdForKey('b'), zone: 'tabs' });
  // 结果本身不能因为缓存而改变：正文区域仍然不算落点。
  assert.equal(manager.hitTest(1010, 300, { excludeGroupId: groupIdA }), null);
  manager.endDragHitTest();
  b.getBoundsCalls = 0;
  manager.hitTest(1010, 10, { excludeGroupId: groupIdA });
  assert.equal(b.getBoundsCalls, 1, '拖拽结束后缓存作废，重新量');
});
