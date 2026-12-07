'use strict';
// P3 (docs/development-plan-2026-09-08 §P3 · 窗口吸附与组合): several feature windows
// sharing one container (a BaseWindow with one WebContentsView per member, per the
// plan's P3-1 technical selection), with drag-to-reorder, tabs/stack layout switching,
// and split back to an independent window.
//
// Gated behind settings.general.dockEnabled, defaulting to and normally false — when off,
// main.js's window creation is byte-for-byte the pre-P3 BrowserWindow-per-feature path
// and none of this module's Electron-dependent code (DockManager) ever runs. This has
// NOT been validated against a real CorelDRAW instance (does a WebContentsView render
// correctly as a child of a window that is itself a CDR child HWND?) — the plan's P3-5
// risk note calls for a 30-minute spike before full investment, which wasn't possible in
// the environment this was built in. It HAS been exercised against real Electron via
// tests/multiwindow.harness.js (merge/split/mode-switch/close/reopen), which catches
// bugs in the windowing logic itself, just not the CDR-child-HWND interaction.
// If WebContentsView turns out not to render inside CDR's reparented child window, the
// plan's documented fallback is: containers stay BaseWindow, but members become
// independent BrowserWindows set as the container's owned/positioned children instead of
// WebContentsViews (no tab strip live-reparenting, stack-only). That fallback is NOT
// implemented — swapping DockManager's view primitive is the extent of the prep here.
//
// Core invariant (P3-2): "independent window" and "combined window" are the SAME code
// path, not two — an independent window is simply a group containing exactly one key.
// Callers should never special-case "no group" for a dock-enabled feature window; every
// live key belongs to exactly one group, solo or not.
//
// C3 (docs/development-plan-2026-09-09 §C3): cross-window tab drag — merge into another
// container's tab strip, merge-and-stack against its top/bottom half, or tear off into a
// new window by dropping outside every container. Since a tab strip is its own
// WebContentsView, HTML5 dragover/drop never fires across that boundary; the chrome view
// instead streams pointermove screen coordinates to the main process (dock:dragMove) and
// the main process does its own geometry hit test (hitTest()/applyDrop() below) against
// every live container's real screen bounds — see dock.html for the pointer-capture side.
// This has NOT been validated against a real CorelDRAW instance (same caveat as the
// WebContentsView-in-a-reparented-child-window question above) — the right-click "拆出为
// 独立窗口" context menu (built natively via Menu.buildFromTemplate, not rendered inside a
// view) is the required fallback if drag turns out not to work there. (2026-09-09 第四轮
// O1: this menu used to also offer "与…组合", a popup list of every other open feature to
// merge with directly; removed per feedback — merging now only happens via drag or via
// this same "拆出为独立窗口" fallback in reverse, i.e. combine by dragging one onto another.)
//
// Stack mode still has no live 4px drag divider between stacked members (dragging between
// two separate native WebContentsViews has no shared DOM surface to hook the drag on) —
// members split into equal shares on every merge (DockStore._rebalance), which is what the
// 2026-09-09 feedback asked for (no more 1:1/1:2/2:1 preset buttons either).
class DockStore {
  constructor() {
    // groupId -> {id, mode:'tabs'|'stack', order:[key,...], active:key, sizes:{key:ratio}}
    this.groups = new Map();
    this.groupOfKey = new Map(); // key -> groupId
    this._nextId = 1;
  }

  groupFor(key) {
    const id = this.groupOfKey.get(key);
    return id ? this.groups.get(id) : null;
  }

  isSolo(groupId) {
    const group = this.groups.get(groupId);
    return !!group && group.order.length === 1;
  }

  // Every feature window starts life as a solo group — this is the "independent window"
  // state, and it's the only way to introduce a new key into the store.
  createSoloGroup(key) {
    if (this.groupOfKey.has(key)) throw new Error('key 已属于某个 group: ' + key);
    const id = 'g' + this._nextId++;
    const group = { id, mode: 'tabs', order: [key], active: key, sizes: { [key]: 1 } };
    this.groups.set(id, group);
    this.groupOfKey.set(key, id);
    return group;
  }

  // Moves `key` into `intoGroupId`, leaving whatever group it was previously in (which
  // may become solo, or be removed entirely if it was already solo).
  merge(intoGroupId, key) {
    const into = this.groups.get(intoGroupId);
    if (!into) throw new Error('目标 group 不存在: ' + intoGroupId);
    const from = this.groupFor(key);
    if (from && from.id === intoGroupId) return into;
    if (from) this._detach(from, key);
    into.order.push(key);
    this._rebalance(into);
    into.active = key;
    this.groupOfKey.set(key, into.id);
    return into;
  }

  // Pulls `key` out into its own new solo group. The group it leaves behind keeps its
  // remaining members (or, if `key` was already alone, this is a no-op).
  split(key) {
    const from = this.groupFor(key);
    if (!from) throw new Error('key 不属于任何 group: ' + key);
    if (from.order.length === 1) return from;
    this._detach(from, key);
    return this.createSoloGroup(key);
  }

  // Drops `key` from the store entirely (its feature window closed). The group it was
  // in is removed once empty — groups never linger with zero members.
  removeKey(key) {
    const group = this.groupFor(key);
    if (!group) return;
    this._detach(group, key);
  }

  // 2026-09-09 反馈（E3）：拖拽已经不会再把 group 切到 'stack' 了（hitTest 只返回
  // 'tabs'，applyDrop 删掉了上/下半区合并分支）——但这个方法和 'stack' 分支本身保留，
  // 因为既有单测（dock.test.js/dock-ui.js）覆盖着它，删能力等于连带改一批测试，收益为零。
  setMode(groupId, mode) {
    if (mode !== 'tabs' && mode !== 'stack') throw new Error('未知布局模式: ' + mode);
    const group = this.groups.get(groupId);
    if (group) group.mode = mode;
    return group;
  }

  // Applies a full drag-reordered member list. Rejects anything that isn't exactly a
  // permutation of the current members — this is a reorder, not a way to sneak a merge
  // or removal in through the side door.
  reorder(groupId, order) {
    const group = this.groups.get(groupId);
    if (!group) return null;
    // A real permutation check, not just "every element is somewhere in the group" —
    // that weaker check would also accept a list with a member repeated twice and
    // another dropped, silently corrupting membership instead of rejecting the reorder.
    const sortedGiven = [...order].sort(), sortedCurrent = [...group.order].sort();
    const same = sortedGiven.length === sortedCurrent.length && sortedGiven.every((k, i) => k === sortedCurrent[i]);
    if (!same) throw new Error('重排列表与 group 成员不一致');
    group.order = [...order];
    return group;
  }

  // Fully detaches `key` from `group`: removes it from membership/sizing, clears its
  // groupOfKey entry, and — since groups never linger with zero members — deletes the
  // group itself if that was its last member. Every caller that moves a key elsewhere
  // (merge, split) or drops it (removeKey) goes through this so those invariants can't
  // drift out of sync between call sites.
  _detach(group, key) {
    group.order = group.order.filter(k => k !== key);
    delete group.sizes[key];
    if (group.active === key) group.active = group.order[group.order.length - 1];
    this._rebalance(group);
    this.groupOfKey.delete(key);
    if (group.order.length === 0) this.groups.delete(group.id);
  }

  _rebalance(group) {
    if (group.order.length === 0) return;
    const share = 1 / group.order.length;
    for (const k of group.order) group.sizes[k] = share;
  }
}

const { markSync, traceWindowCalls } = require('./stall-log');

const CHROME_HEIGHT = 26;
const STACK_GAP = 1;

// Owns the Electron side of P3: real BaseWindow containers, one WebContentsView per
// member plus one chrome WebContentsView per container, on top of a DockStore for the
// group bookkeeping. Everything Electron-specific is injected via `deps` (see
// createDockManager below) so this class is never constructed outside a real Electron
// main process — DockStore alone is what tests/dock.test.js exercises under plain node.
class DockManager {
  constructor(deps) {
    this.deps = deps; // {BaseWindow, WebContentsView, resolveIconPath, contentHtmlPath,
                       //  contentPreloadPath, chromeHtmlPath, chromePreloadPath, isSmoke,
                       //  isQuitting, retireFeatureWindow}
    this.store = new deps.DockStore();
    this.containers = new Map();   // groupId -> BaseWindow
    this.chromeViews = new Map();  // groupId -> WebContentsView (chrome bar)
    this.contentViews = new Map(); // key -> WebContentsView (feature content)
    this.contentKeyByWebContentsId = new Map(); // content webContents.id -> key
    this.chromeGroupByWebContentsId = new Map(); // chrome webContents.id -> groupId
    this.entryCallbacks = new Map(); // key -> {onActivate, onHidden}
    this.titleOf = new Map(); // key -> display title (without the "千 · " prefix)
    // "shown" = attached to its container's contentView AND the container is OS-visible.
    // Distinct from group membership: a background tab in tabs mode is a member but not
    // shown; a member explicitly hidden (P3-3 point 4, "关闭标签") is a member but not
    // shown either, and stays that way across a tabs<->stack mode switch.
    this.shownKeys = new Set();
    // D4: last chrome-state signature sent per group, so a resize doesn't re-broadcast
    // dock:state (and force a tab-strip re-render) every single frame when nothing about
    // membership/active/mode actually changed — only the pixel geometry did.
    this.lastStateSignature = new Map();
    // 第六轮 AA1：groupId -> {bounds: 收起前的完整几何, at: 收起时刻, floating: 用户拖走过}
    this.collapsed = new Map();
    // 第七轮 C2：key -> {container, entries:[{event,cb}]}。facade.on('move'/'resize') 原来
    // 直接把回调挂在"注册那一刻"的容器上，而 mergeInto/splitOut 会把 key 换到另一个容器：
    // 旧容器（源 group 不是 solo 时不会销毁）上的监听器永久残留、闭包连带把回调也留住，
    // 新容器上又没有监听——既是泄漏，也是功能 bug：窗口位置保存（main.js 的
    // scheduleWindowSaveFor 就挂在这两个事件上）从换容器那一刻起就失效了。
    this.boundListeners = new Map();
    // 第七轮 C4：key -> 变成后台成员的时刻，给下面的空闲回收扫描用。
    this.hiddenSince = new Map();
    // 第七轮 C5：拖拽期间的容器几何快照，见 hitTest()。
    this._hitCache = null;
  }

  // 第七轮 C4：后台标签的空闲回收。
  //
  // tabs 模式下切走的成员只是被 removeChildView 摘掉（_detach），它的 WebContentsView 和
  // 整个渲染进程都还活着——台架场景 B 实测 9 个功能窗口时运行时吃到 2.0GB / 22 个进程，
  // 这是整个模块里最大的一块。原来唯一的回收路径是 CDR 侧 LRU 发 0x8002 时才轮到
  // retireFeatureWindow，非常被动（而且 0x8002 只在容器**所有**成员都隐藏后才会来，
  // 见 _wireContainer 里那段 Shared-HWND caveat）。
  //
  // 非 dock 的窗口本来就有这条策略：window-lifecycle.js 的 IDLE_RECYCLE_MS = 15 分钟。
  // dock 模式绕开了 attachWindowLifecycle，所以一直没有。这里补上同样的 15 分钟。
  //
  // 每分钟扫一次，不去挂每一处 shownKeys 的增删（那样容易漏）：不在 shownKeys 里就记下
  // 时刻，回到 shownKeys 就清掉，连续超时才回收。回收走的是既有的 retireFeatureWindow
  // ——和 0x8002 完全同一条路，pluginClosed 通知和记账都在一个地方；下次点这个标签会走
  // 既有的重建路径。
  startIdleSweep({ idleMs = 15 * 60 * 1000, intervalMs = 60 * 1000 } = {}) {
    if (this._idleTimer || this.deps.isSmoke) return null;   // smoke 里别把测试窗口收掉
    this._idleTimer = setInterval(() => { try { this.sweepIdleMembers(idleMs); } catch {} }, intervalMs);
    this._idleTimer.unref?.();
    return this._idleTimer;
  }
  stopIdleSweep() { if (this._idleTimer) { clearInterval(this._idleTimer); this._idleTimer = null; } }
  sweepIdleMembers(idleMs = 15 * 60 * 1000) {
    const now = Date.now(), retired = [];
    for (const key of [...this.contentViews.keys()]) {
      if (this.shownKeys.has(key)) { this.hiddenSince.delete(key); continue; }
      const since = this.hiddenSince.get(key);
      if (since === undefined) { this.hiddenSince.set(key, now); continue; }
      if (now - since < idleMs) continue;
      this.hiddenSince.delete(key);
      retired.push(key);
    }
    // 回收会改 contentViews/groups，所以先收集再执行。
    for (const key of retired) { try { this.deps.retireFeatureWindow(key); } catch {} }
    return retired;
  }

  hasKey(key) { return this.store.groupOfKey.has(key); }
  keyForWebContentsId(id) { return this.contentKeyByWebContentsId.get(id); }
  groupIdForChromeWebContentsId(id) { return this.chromeGroupByWebContentsId.get(id); }
  groupIdForKey(key) { return this.store.groupOfKey.get(key) || null; }

  // Creates a brand-new container (BaseWindow) holding exactly one member — this is how
  // every dock-enabled feature window starts (P3-2's "independent window = solo group").
  // `bounds` mirrors createWindow()'s restoreWindowBounds() result; `webPreferences`
  // mirrors the existing per-window webPreferences object. Returns {facade, ready} where
  // `ready` is the content page's loadFile() promise, for the caller to wrap in the same
  // withTimeout() main.js already uses for the non-docked path.
  createSolo(key, { panel, tool, title, bounds, webPreferences, callbacks }) {
    const { BaseWindow, WebContentsView } = this.deps;
    const group = this.store.createSoloGroup(key);
    this.titleOf.set(key, title);
    this.entryCallbacks.set(key, callbacks || {});
    const container = new BaseWindow({
      ...bounds,
      minWidth: 240, minHeight: 180,
      // Confirmed by direct probe: BaseWindow's frame-chrome deduction from a plain
      // width/height differs from BrowserWindow's (334x681 content out of a requested
      // 350x720, vs BrowserWindow's exact 350x720) — without this, every dock-enabled
      // window would render ~16px narrower / ~39px shorter content than the identical
      // non-docked window, which is exactly what the smoke test's "tools overflow"
      // check caught. useContentSize makes width/height (and restoreWindowBounds'
      // saved bounds) mean content size on both window types, matching BrowserWindow's
      // effective default here.
      useContentSize: true,
      title: '千 · ' + title,
      icon: this.deps.resolveIconPath(),
      backgroundColor: '#282828',
      show: false,
      // 2026-09-09 反馈（E2）：标签条上已经有功能名字了，系统标题栏是重复的，且带着
      // 用不上的最小化/最大化/关闭按钮。去掉后窗口仍可缩放（Windows 隐形拖拽边框，
      // thickFrame 保留 WS_THICKFRAME）；拖动改由标签条右端的抓手用指针事件驱动
      // （见 dock.html 的 .dock-grip 和 main.js 的 dock:windowDrag* 处理器）。
      frame: false,
      thickFrame: true,
      skipTaskbar: true,
    });
    // 第六轮 Y1：容器窗口的每一个 Win32 调用都过一遍探针——它是 CDR 主窗的属窗，
    // 任何一个都可能被 owner 线程的激活链同步卡住。
    traceWindowCalls(container, 'dock:' + key);
    this.containers.set(group.id, container);
    const chrome = new WebContentsView({ webPreferences: { preload: this.deps.chromePreloadPath, contextIsolation: true, nodeIntegration: false } });
    container.contentView.addChildView(chrome);
    this.chromeViews.set(group.id, chrome);
    this.chromeGroupByWebContentsId.set(chrome.webContents.id, group.id);
    chrome.webContents.loadFile(this.deps.chromeHtmlPath).catch(() => {});
    const content = new WebContentsView({ webPreferences: { ...webPreferences, preload: this.deps.contentPreloadPath } });
    this.contentViews.set(key, content);
    this.contentKeyByWebContentsId.set(content.webContents.id, key);
    content.webContents.setZoomFactor(Math.max(.6, Math.min(1.8, Number(webPreferences?.zoom) || 1)));
    // A WebContentsView that's never actually added to a contentView tree has no real
    // render surface — Chromium never gives its renderer a viewport (confirmed by direct
    // measurement: window.innerWidth stayed 0 despite setBounds() reporting the "right"
    // geometry back). _relayout() alone only calls setBounds(); it never adds the view.
    this._attach(key, group);
    this._wireContainer(container, group.id);
    this._relayout(group.id);
    const ready = content.webContents.loadFile(this.deps.contentHtmlPath);
    return { facade: this.facadeFor(key), ready, content, container };
  }

  // The object main.js's featureWindows.get(key).win becomes for a dock-enabled key.
  // Deliberately thin: focus/closed/close semantics need group awareness (see the class
  // header) and are wired directly in _wireContainer/hideKey/destroyKey instead of routed
  // generically through here, so this only needs to cover what createWindow()'s docked
  // branch and the rest of main.js actually call on `entry.win`.
  facadeFor(key) {
    const manager = this;
    return {
      get webContents() { return manager.contentViews.get(key)?.webContents; },
      get nativeWindow() { return manager.containers.get(manager.groupIdForKey(key)); },
      isDestroyed() {
        const content = manager.contentViews.get(key);
        const container = manager.nativeContainerFor(key);
        return !content || content.webContents.isDestroyed() || !container || container.isDestroyed();
      },
      isVisible() { return manager.shownKeys.has(key); },
      isMinimized() { return manager.nativeContainerFor(key)?.isMinimized() ?? false; },
      isFocused() {
        const container = manager.nativeContainerFor(key);
        const group = manager.store.groupFor(key);
        return !!container && container.isFocused() && group?.active === key;
      },
      getNormalBounds() { return manager.nativeContainerFor(key)?.getNormalBounds(); },
      setSkipTaskbar(flag) { manager.nativeContainerFor(key)?.setSkipTaskbar(flag); },
      setAlwaysOnTop(flag) { manager.nativeContainerFor(key)?.setAlwaysOnTop(flag); },
      setMenu() {}, // BaseWindow has no menu-bar concept; nothing to suppress.
      setMenuBarVisibility() {},
      setTitle(title) { manager.nativeContainerFor(key)?.setTitle(title); },
      getContentSize() { const b = manager.nativeContainerFor(key)?.getContentBounds(); return b ? [b.width, b.height] : [0, 0]; },
      setContentSize(width, height) { const c = manager.nativeContainerFor(key); if (c) c.setContentBounds({ ...c.getContentBounds(), width, height }); },
      getNativeWindowHandle() { return manager.nativeContainerFor(key)?.getNativeWindowHandle(); },
      // BrowserWindow.capturePage() captures its own single webContents; the equivalent
      // for a dock-enabled key is capturing that key's own content webContents (used by
      // tests/electron-smoke.js's screenshot regressions, not by any production path).
      capturePage(...args) { return manager.contentViews.get(key)?.webContents.capturePage(...args); },
      show() { manager.showKey(key); },
      showInactive() { manager.showKey(key, { inactive: true }); },
      hide() { manager.hideKey(key); },
      focus() { manager.showKey(key, { focus: true }); },
      destroy() { manager.destroyKey(key); },
      on(event, cb) {
        // Only move/resize are registered directly on entry.win by createWindow() for a
        // dock-enabled key; focus/closed/close are container-level and handled inside
        // _wireContainer/hideKey/destroyKey via the `callbacks` passed to createSolo, not
        // through generic per-key event forwarding (see the class header comment on why:
        // hooking the same native window-message multiple times per key is untested and
        // avoided entirely rather than guessed at).
        // 第七轮 C2：记下来，换容器时由 _rebindWindowListeners() 搬过去。
        if (event !== 'move' && event !== 'resize') return;
        let record = manager.boundListeners.get(key);
        if (!record) { record = { container: null, entries: [] }; manager.boundListeners.set(key, record); }
        record.entries.push({ event, cb });
        const container = manager.nativeContainerFor(key);
        if (container) { record.container = container; container.on(event, cb); }
      },
    };
  }

  nativeContainerFor(key) { return this.containers.get(this.groupIdForKey(key)); }

  isKeyShown(key) { return this.shownKeys.has(key); }

  // List every currently-open key for the "⊞ 组合" picker (P3-3 point 1), flagging which
  // ones already share `key`'s group so the picker can pre-check them.
  listOpenKeys(key) {
    const myGroupId = this.groupIdForKey(key);
    return [...this.titleOf.keys()].map(k => ({ key: k, title: this.titleOf.get(k), inGroup: this.groupIdForKey(k) === myGroupId }));
  }

  showKey(key, { focus = false, inactive = false } = {}) {
    const group = this.store.groupFor(key);
    const container = this.containers.get(group?.id);
    if (!group || !container || container.isDestroyed()) return;
    this._setActive(group, key);
    this.shownKeys.add(key);
    this._attach(key, group);
    // H2: a minimized container is skipTaskbar:true, so it has no taskbar entry to click
    // back — the CDR toolbar's showKey() call is the ONLY way back. Restoring here first
    // means "minimize" never means "gone until CDR restarts".
    // 第七轮 C1：restore() 和 show() 是同一类风险——SW_RESTORE 会激活窗口，一样要 owner
    // 线程配合，Y2 那轮只改了 show()，这一句漏了。showInactive() 走的是 SW_SHOWNOACTIVATE：
    // 同样能把最小化的窗口还原出来，但不抢激活，所以不进激活链。
    // 万一某个 Electron/Windows 组合上它还原不了，才退回 restore()，而且只在宿主刚回过话
    // 时——宁可让窗口留在最小化，也不要把主进程冻住 30 秒。
    if (container.isMinimized()) {
      container.showInactive();
      if (container.isMinimized() && this.deps.hostResponsive?.()) container.restore();
    }
    // 第五轮 Q4：收起状态下点工具栏，要展开，而不是只把一条 26px 的空条提到前面。
    if (this.collapsed.has(group.id)) this.toggleCollapse(key);
    // 第六轮 Y2：容器是 CDR 主窗的属窗，show() 走 Windows 的激活链，要 owner 线程配合。
    // 台架实测宿主 UI 线程阻塞 30s 时这一句同步卡了 28.5 秒（慢块=show:dock:group 28507ms），
    // 主进程的事件循环整个停摆。改成永远 showInactive()（不抢前台，属窗本来就在 owner
    // 之上，照样看得见），focus 单独走下面那条受保护的路。
    if (!container.isVisible()) container.showInactive();
    if (focus) this._focusWhenHostAlive(container, key);
    this._relayout(group.id);
    if (focus || container.isFocused()) this._fireActivate(group.id);
  }

  // 第六轮 Y2：focus() 是唯一一个非走激活链不可的调用（SetForegroundWindow），也是这一
  // 轮里唯一还能把主进程冻住的地方——第一版只加了"CDR 最近 2 秒回过话"这个判据，台架
  // 里照样卡了 28.5 秒：窗口是在 CDR 卡住之后 1.5 秒才被唤醒的，判据当时还是"活着"。
  // 正确的做法是把这件事交给 owner 自己那条线程做（Docker.cs 的 pluginFocus）：CDR 忙
  // 的时候那条命令根本轮不上，超时了事，运行时这边一秒都不用等。
  _focusWhenHostAlive(container, key) {
    const request = this.deps.requestHostFocus?.(key);
    if (!request) return;
    // 老版本 DLL 不认识 pluginFocus，会回一个错误——但"能回错误"本身就证明它的界面线程
    // 刚刚是活的，这时候自己 focus 一次是安全的（比 2 秒前的判据强得多）。超时则跳过。
    request.catch(() => {
      if (!container.isDestroyed() && this.deps.hostResponsive?.()) markSync('dock.focus:' + key, () => container.focus());
    });
  }

  hideKey(key) {
    const group = this.store.groupFor(key);
    if (!group) return;
    this.shownKeys.delete(key);
    try { this.entryCallbacks.get(key)?.onHidden?.(); } catch {}
    this._detach(key, group);
    if (group.mode === 'tabs' && group.active === key) {
      // 后台标签本来就不在 shownKeys 里，只在 shownKeys 里找必然找不到人 →
      // group.active 会卡在刚隐藏的成员上，标签条不刷新、内容区没有 view = 黑屏。
      const nextActive = group.order.find(k => k !== key);
      if (nextActive) { this._setActive(group, nextActive); this.showKey(nextActive); }
    }
    const container = this.containers.get(group.id);
    if (!container || container.isDestroyed()) return;
    const anyShown = group.order.some(k => this.shownKeys.has(k));
    if (!anyShown) container.hide();
    else this._relayout(group.id);
  }

  // 第五轮 Q1：整窗关闭/全部关闭必须一次把一个 group 的成员全部隐藏。不能在外面按成员
  // 循环调 hideKey()——hideKey 隐藏当前标签时会把 active 挪到剩下的成员并 showKey() 它
  // （E1 要的行为，不能删），两个成员循环下来正好互相把对方又拉起来，容器永远隐藏不掉。
  // 这就是"多个功能拼合好的界面不能关闭了"。
  hideGroup(key) {
    const group = this.store.groupFor(key);
    if (!group) return;
    for (const k of [...group.order]) {
      this.shownKeys.delete(k);
      try { this.entryCallbacks.get(k)?.onHidden?.(); } catch {}
      this._detach(k, group);
    }
    const container = this.containers.get(group.id);
    if (container && !container.isDestroyed()) container.hide();
  }

  // 第五轮 Q4：容器是 frame:false + skipTaskbar:true 的属窗（owner=CDR 主窗）。真的
  // minimize() 之后 Windows 既给不了任务栏按钮，也没有标题栏可画，只会在桌面角落留下一个
  // 空白的"图标化窗口"——用户看到的那圈橙色（系统强调色）、没有功能名、没有还原按钮，都是
  // 它。属窗设 skipTaskbar(false) 也拿不到可靠的任务栏项，所以不走系统最小化：收起成只剩
  // 26px 的标签条，功能名就在标签上，再点一次展开。
  //
  // 第六轮 AA：收起之后**吸附到左下角**，而不是原地把高度压掉——用户反馈"现在是在原有
  // 功能栏上直接往上收起来了，最小化应该收到只有标题吸附在左下角，再点一次恢复"。
  // 为此 collapsed 记的从"收起前的高度"变成收起前的整份几何（x/y/宽/高），否则还原时
  // 位置回不去。
  _collapsedBarWidth(group) {
    return Math.max(240, Math.min(420, 150 + 70 * group.order.length));
  }
  // 吸附的参照：优先用 CDR 主窗（插件本来就是它的属窗，跟着它走才不违和），拿不到就退回
  // 当前屏幕的工作区。第六轮 AA4：hostRect 由 Docker.cs 的 pluginState 顺带下发。
  _collapsedAnchor(container) {
    const MARGIN = 8;
    const host = this.deps.hostRect?.();
    if (host && host.width > 0 && host.height > 0) return { left: host.x + MARGIN, bottom: host.y + host.height - MARGIN };
    try {
      const area = this.deps.screen.getDisplayMatching(container.getBounds()).workArea;
      return { left: area.x + MARGIN, bottom: area.y + area.height - MARGIN };
    } catch { return { left: MARGIN, bottom: 600 }; }
  }
  // 多个收起的窗口沿左下角向上堆叠，不重叠；堆得太高就换一列。
  // ⚠️ 步进不能用 CHROME_HEIGHT 算：WS_THICKFRAME 的窗口有一条 Windows 自己的最小高度
  // （实测约 39px），setContentBounds 要多少给不了多少。所以每摆一条就把**实际**高度读
  // 回来，用它决定下一条摆哪儿——按 26 算的话两条会叠掉 11px。
  _restackCollapsed() {
    const entries = [...this.collapsed.entries()].filter(([, state]) => !state.floating).sort((a, b) => a[1].at - b[1].at);
    if (entries.length === 0) return;
    const GAP = 2;
    let anchor = null, bottom = 0, column = 0, columnWidth = 0, ceiling = 0;
    for (const [groupId] of entries) {
      const container = this.containers.get(groupId);
      const group = this.store.groups.get(groupId);
      if (!container || container.isDestroyed() || !group) continue;
      if (!anchor) {
        anchor = this._collapsedAnchor(container);
        bottom = anchor.bottom;
        const host = this.deps.hostRect?.();
        ceiling = host && host.height > 0 ? host.y + host.height / 2 : anchor.bottom - 320;
      }
      const width = this._collapsedBarWidth(group);
      columnWidth = Math.max(columnWidth, width);
      container.setContentBounds({ x: anchor.left + column * (columnWidth + 4), y: bottom - CHROME_HEIGHT, width, height: CHROME_HEIGHT });
      const actual = container.getContentBounds();
      if (actual.y + actual.height !== bottom) container.setContentBounds({ ...actual, y: bottom - actual.height });
      bottom -= actual.height + GAP;
      if (bottom - actual.height < ceiling) { column++; bottom = anchor.bottom; columnWidth = width; }
      this._relayout(groupId);
    }
  }
  toggleCollapse(key) {
    const group = this.store.groupFor(key);
    const container = this.containers.get(group?.id);
    if (!group || !container || container.isDestroyed()) return false;
    if (this.collapsed.has(group.id)) {
      const restored = this.collapsed.get(group.id).bounds;
      this.collapsed.delete(group.id);
      container.setMinimumSize(240, 180);
      container.setContentBounds(restored);
      this._relayout(group.id);
      this._restackCollapsed();   // 空出来的那一格要补上，否则堆叠中间留窟窿
    } else {
      this.collapsed.set(group.id, { bounds: container.getContentBounds(), at: Date.now(), floating: false });
      // 建窗时的 minHeight:180 会把下面这次 setContentBounds 顶回去，必须先放开。
      container.setMinimumSize(240, CHROME_HEIGHT);
      this._restackCollapsed();
    }
    return true;
  }
  // 收起状态下用户把这条标题条拖走了 = 他想让它待在别处，别再跟他抢位置（AA6）。
  // 下一次收起时重新吸附。
  unpinCollapsed(groupId) {
    const state = this.collapsed.get(groupId);
    if (state) state.floating = true;
  }
  // CDR 主窗移动/缩放之后重新吸附（AA4）。没有收起的窗口时零成本。
  reanchorCollapsed() {
    if (this.collapsed.size === 0) return false;
    this._restackCollapsed();
    return true;
  }

  // Permanently removes `key` (its feature window is closing, not just hiding). Destroys
  // its content view; destroys the whole container too if `key` was that container's last
  // member — groups never linger empty (DockStore's own invariant) and neither do their
  // containers.
  destroyKey(key) {
    const group = this.store.groupFor(key);
    if (!group) return;
    const wasLastMember = group.order.length === 1;
    const wasActive = group.active === key;
    this.shownKeys.delete(key);
    this._detach(key, group);
    const view = this.contentViews.get(key);
    this.contentKeyByWebContentsId.delete(view?.webContents?.id);
    this.contentViews.delete(key);
    this.entryCallbacks.delete(key);
    this.titleOf.delete(key);
    // 第七轮 C2/C4：监听器记录和空闲计时一起清掉，别留在 map 里。
    const listeners = this.boundListeners.get(key);
    if (listeners?.container && !listeners.container.isDestroyed()) {
      for (const { event, cb } of listeners.entries) { try { listeners.container.removeListener(event, cb); } catch {} }
    }
    this.boundListeners.delete(key);
    this.hiddenSince.delete(key);
    try { view && !view.webContents.isDestroyed() && view.webContents.close(); } catch {}
    this.store.removeKey(key);
    if (wasLastMember) {
      const container = this.containers.get(group.id);
      const chrome = this.chromeViews.get(group.id);
      this.chromeGroupByWebContentsId.delete(chrome?.webContents?.id);
      this.containers.delete(group.id);
      this.chromeViews.delete(group.id);
      this.lastStateSignature.delete(group.id);
      if (this.collapsed.delete(group.id)) this._restackCollapsed();   // 第六轮 AA3
      try { chrome && !chrome.webContents.isDestroyed() && chrome.webContents.close(); } catch {}
      try { container && !container.isDestroyed() && container.destroy(); } catch {}
    } else {
      // store.removeKey()（经由 DockStore._detach）已经把 group.active 挪到剩下的最后一个
      // 成员，但那只是数据模型层面的挪动——tabs 模式下后台标签本来就不在容器里，_relayout()
      // 只 setBounds 不 addChildView；被销毁的正好是当前标签时，不补一次 showKey 就是 E1
      // 那种"标签条以为切换了、内容区却没有任何 view"的黑屏。
      if (wasActive) this.showKey(group.order[group.order.length - 1]);
      this._relayout(group.id);
    }
    this._emitGroupsChanged();
  }

  // Moves `movingKey` into the group `targetKey` belongs to, becoming its active tab.
  // The group `movingKey` came from keeps its remaining members (or is torn down by
  // DockStore.merge/​our own cleanup below if `movingKey` was its last one).
  mergeInto(targetKey, movingKey) {
    if (targetKey === movingKey) return this.store.groupFor(targetKey);
    const targetGroup = this.store.groupFor(targetKey);
    const sourceGroup = this.store.groupFor(movingKey);
    if (!targetGroup || !sourceGroup) throw new Error('组合失败：目标或来源功能不存在');
    if (targetGroup.id === sourceGroup.id) return targetGroup;
    // Captured before store.merge() runs: DockStore.merge() itself already sets
    // into.active = movingKey as part of its own bookkeeping, so by the time _setActive
    // would normally run its "is the old active different from the new one" check, there
    // IS no difference left to detect — group.active already equals movingKey. Demoting
    // whichever key was active in the target group before this merge has to be done here
    // explicitly instead (this bug shipped once already: the previous active tab silently
    // stayed in shownKeys after a merge, caught by tests/dock-ui.js).
    const previousActive = targetGroup.active;
    const sourceWasSolo = sourceGroup.order.length === 1;
    const sourceContainer = this.containers.get(sourceGroup.id);
    this._detach(movingKey, sourceGroup);
    const merged = this.store.merge(targetGroup.id, movingKey);
    const view = this.contentViews.get(movingKey);
    const targetContainer = this.containers.get(merged.id);
    if (view && sourceContainer && sourceContainer !== targetContainer) {
      try { sourceContainer.contentView.removeChildView(view); } catch {}
    }
    if (sourceWasSolo) {
      const chrome = this.chromeViews.get(sourceGroup.id);
      this.chromeGroupByWebContentsId.delete(chrome?.webContents?.id);
      this.containers.delete(sourceGroup.id);
      this.chromeViews.delete(sourceGroup.id);
      this.lastStateSignature.delete(sourceGroup.id);
      if (this.collapsed.delete(sourceGroup.id)) this._restackCollapsed();   // 第六轮 AA3
      try { chrome && !chrome.webContents.isDestroyed() && chrome.webContents.close(); } catch {}
      try { sourceContainer && !sourceContainer.isDestroyed() && sourceContainer.destroy(); } catch {}
    } else {
      this._relayout(sourceGroup.id);
    }
    // merged.active is already movingKey (DockStore.merge() sets it); only tabs mode
    // needs the previous occupant demoted — stack mode keeps every member simultaneously
    // shown, so there's nothing to hide.
    if (merged.mode === 'tabs' && previousActive && previousActive !== movingKey && this.shownKeys.has(previousActive)) {
      this.shownKeys.delete(previousActive);
      this._detach(previousActive, merged);
    }
    this.shownKeys.add(movingKey);
    this._attach(movingKey, merged); // _relayout() alone never calls addChildView (see createSolo's comment)
    // 第七轮 C1：这里原来是裸的 show()，走激活链。targetContainer 是已经走过 SetOwner 的
    // 既有容器，也就是货真价实的 CDR 属窗——拖拽合并时 CDR 恰好在忙，主进程就同步卡在这
    // 一句上，而 applyDrop 的整窗合并分支是循环调 mergeInto，一次拖拽能踩好几次。
    // 与 showKey 保持一致：showInactive() 让它可见（属窗本来就在 owner 之上），要前台就走
    // 下面那条受保护的路。
    if (targetContainer && !targetContainer.isVisible()) targetContainer.showInactive();
    if (targetContainer) this._focusWhenHostAlive(targetContainer, movingKey);
    this._rebindWindowListeners(movingKey);
    this._relayout(merged.id);
    // 第五轮 Q3：这个 key 现在换了容器（HWND 变了）。CDR 侧 Views[key].Handle 还指着旧的，
    // 而且新建的容器从没走过 pluginWindow，SetOwner 没执行过——它不是 CDR 的属窗。必须
    // 让 main.js 立刻重新注册一次，见 main.js rebindWindowHandle()。
    this.deps.onContainerChanged?.([movingKey]);
    this._emitGroupsChanged();
    return merged;
  }

  // Pops `key` out of its current group into a brand-new solo group/container — the
  // explicit "拆出" action that stands in for the plan's cross-window tab-drag gesture
  // (see class header). No-op (returns the existing group) if `key` is already solo.
  splitOut(key, { bounds } = {}) {
    const group = this.store.groupFor(key);
    if (!group) throw new Error('拆分失败：功能不存在');
    if (group.order.length === 1) return group;
    const { BaseWindow } = this.deps;
    // 第五轮 Q2：必须在 _detach/store.split 之前取——之后 group.active 已经被
    // DockStore._detach 挪走，判断不出来"拆掉的是不是当前标签"。
    const wasActive = group.active === key;
    const oldContainer = this.containers.get(group.id);
    this._detach(key, group);
    const view = this.contentViews.get(key);
    if (view && oldContainer) { try { oldContainer.contentView.removeChildView(view); } catch {} }
    const title = this.titleOf.get(key) || '功能';
    const solo = this.store.split(key);
    const newContainer = new BaseWindow({
      ...(bounds || {}),
      minWidth: 240, minHeight: 180,
      useContentSize: true, // see createSolo()'s comment on this
      title: '千 · ' + title,
      icon: this.deps.resolveIconPath(),
      backgroundColor: '#282828',
      show: false, frame: false, thickFrame: true, skipTaskbar: true, // see createSolo()'s comment on E2
    });
    this.containers.set(solo.id, newContainer);
    const { WebContentsView } = this.deps;
    const chrome = new WebContentsView({ webPreferences: { preload: this.deps.chromePreloadPath, contextIsolation: true, nodeIntegration: false } });
    newContainer.contentView.addChildView(chrome);
    this.chromeViews.set(solo.id, chrome);
    this.chromeGroupByWebContentsId.set(chrome.webContents.id, solo.id);
    chrome.webContents.loadFile(this.deps.chromeHtmlPath).catch(() => {});
    if (view) newContainer.contentView.addChildView(view);
    this._wireContainer(newContainer, solo.id);
    // 第五轮 Q2：拆走的正是当前标签时，旧 group 的 active 已经落到剩下的最后一个成员，
    // 但它在 tabs 模式下是"没 attach 的后台标签"，_relayout 只 setBounds 不 addChildView
    // （见 createSolo 的注释）——不补这一次 showKey 就是用户看到的黑屏。destroyKey() 里
    // 有同样一段，splitOut 一直漏着。
    const remaining = this.store.groups.get(group.id);
    if (wasActive && remaining) this.showKey(remaining.active);
    this._relayout(group.id);
    this._relayout(solo.id);
    // 第五轮 Q2：拆出是一次显式的用户动作，结果必须看得见。原来只有"拆的正好是当前标签"
    // 才 show()，右键拆一个后台标签就会拆出一个永远不显示的窗口 = 用户说的"有一个消失了"。
    this.shownKeys.add(key);
    this._attach(key, solo);
    // 第七轮 C1：改成 showInactive()。注意这个容器在这一刻还**不是** CDR 的属窗——把它
    // 注册给 CDR 的 onContainerChanged 在下面两行才执行——所以它原本就不太可能被 owner
    // 线程卡住；改它是为了和其余路径一致、并且不抢焦点。
    newContainer.showInactive();
    this._relayout(solo.id);
    this.deps.onContainerChanged?.([key]);
    this._rebindWindowListeners(key);
    this._emitGroupsChanged();
    return solo;
  }

  setMode(key, mode) {
    const group = this.store.groupFor(key);
    if (!group) return;
    this.store.setMode(group.id, mode);
    if (mode === 'tabs') {
      // Tabs mode always shows exactly the active member — demote every other member
      // unconditionally (a background tab isn't "closed", P3-3 point 4's explicit hide
      // is a separate action, but tabs mode only ever displays one at a time) and
      // guarantee the active one is shown, regardless of what shownKeys held before this
      // call (e.g. coming from stack mode, where every member was shown at once).
      for (const k of group.order) if (k !== group.active) { this.shownKeys.delete(k); this._detach(k, group); }
      this.shownKeys.add(group.active);
      this._attach(group.active, group);
    } else {
      // Entering stack means "show everyone at once" — that's what the mode is for. A
      // member that was a background tab a moment ago isn't hidden/closed, so switching
      // modes reveals it rather than leaving it parked (caught by tests/dock-ui.js: the
      // previous "only re-attach whatever shownKeys already had" version left the
      // non-active tab invisible after switching to stack).
      for (const k of group.order) { this.shownKeys.add(k); this._attach(k, group); }
    }
    this._relayout(group.id);
  }

  reorder(key, order) {
    const group = this.store.groupFor(key);
    if (!group) return;
    this.store.reorder(group.id, order);
    this._relayout(group.id);
  }

  // Preset ratios for a 2-member stack (see class header re: no live drag divider).
  applyStackRatio(key, ratios) {
    const group = this.store.groupFor(key);
    if (!group || group.order.length !== 2 || group.mode !== 'stack') return;
    const sum = (Number(ratios[0]) || 0) + (Number(ratios[1]) || 0);
    if (sum < 0.5 || sum > 1.5) return;
    group.sizes[group.order[0]] = Math.max(0.15, Math.min(0.85, Number(ratios[0]) / sum));
    group.sizes[group.order[1]] = 1 - group.sizes[group.order[0]];
    this._relayout(group.id);
  }

  // C3: pure-geometry hit test against every live container's screen bounds, given a
  // point in screen coordinates (as reported by the dragged tab's own pointermove —
  // see dock.html). Returns {groupId, zone:'tabs'|'top'|'bottom'} for whichever container
  // is under that point, or null if the point is over no container (drag-to-empty-space,
  // i.e. "tear off into a new window"). Deliberately has no Electron-specific calls beyond
  // container.getBounds()/isDestroyed()/isVisible()/isFocused(), so tests/dock.test.js can
  // exercise it under plain node with stub containers.
  // 第七轮 C6：拖拽期间 dock:windowDragMove 是每个 pointermove 帧都调一次的，而 hitTest
  // 原来每次都要 [...entries] → filter → find → 再 spread/reverse 造 3~4 个临时数组，还要
  // 对每个容器做 isDestroyed/isVisible/isFocused/getBounds 四次调用——这四个都在
  // WINDOW_METHODS 里，也就是每次都过一遍 markSync 探针。三个窗口就是每帧 12 次。
  //
  // 拖拽开始时拍一次快照（beginDragHitTest），拖拽期间只做纯数值比较；被拖的那个容器
  // 自己每帧在动，但它一直被 excludeGroupId 排除在外。快照 200ms 过期重拍一次兜底。
  beginDragHitTest() { this._hitCache = null; }
  endDragHitTest() { this._hitCache = null; }
  _hitCandidates(excludeGroupId) {
    const now = Date.now();
    if (this._hitCache && this._hitCache.at + 200 > now && this._hitCache.exclude === excludeGroupId) return this._hitCache.list;
    const list = [];
    for (const [groupId, c] of this.containers) {
      if (groupId === excludeGroupId || c.isDestroyed() || !c.isVisible()) continue;
      list.push({ groupId, bounds: c.getBounds(), focused: c.isFocused() });
    }
    // 有焦点的那个视觉上在最上层，优先命中；否则按插入顺序的倒序（最近建的画在最上面）。
    const focused = list.findIndex(e => e.focused);
    if (focused > 0) list.unshift(list.splice(focused, 1)[0]);
    else if (focused < 0) list.reverse();
    this._hitCache = { at: now, exclude: excludeGroupId, list };
    return list;
  }
  hitTest(x, y, { excludeGroupId = null } = {}) {
    // H1 (第三轮反馈"只有拖到另一个功能的标题栏上才合并"): excludeGroupId 排除被拖拽窗口
    // 自己的 group——整窗跟随光标移动时，它自己一直盖在光标底下，不排除的话每一帧都会先
    // 命中自己。
    for (const { groupId, bounds: b } of this._hitCandidates(excludeGroupId)) {
      if (x < b.x || x > b.x + b.width || y < b.y || y > b.y + b.height) continue;
      // 只有落在对方这条 26px 标题条上才算合并，落在正文上不算——返回 null 而不是
      // continue，因为正文挡住了它后面的窗口，不该穿透去命中被它遮住的容器。
      if (y - b.y <= CHROME_HEIGHT) return { groupId, zone: 'tabs' };
      return null;
    }
    return null;
  }

  // Where in the target group's (already equally-divided, see C2) tab strip a drop at
  // screen-x `x` should land — used both for a cross-group merge-into-tabs drop and for
  // an in-place reorder drag. `extraTab` accounts for the dragged tab not being a member
  // of `targetOrder` yet (cross-group merges insert one more tab than currently exist).
  _tabDropIndex(groupId, x, targetOrder, extraTab) {
    const container = this.containers.get(groupId);
    if (!container) return targetOrder.length;
    const b = container.getBounds();
    const count = targetOrder.length + (extraTab ? 1 : 0);
    if (count <= 0) return 0;
    const tabWidth = b.width / count;
    return Math.max(0, Math.min(targetOrder.length, Math.round((x - b.x) / tabWidth)));
  }

  // C3: executes whatever `hitTest(x,y)` decided a drag-drop of `key` should do. Every
  // branch below reuses an existing, already-tested mutation (mergeInto/setMode/reorder/
  // splitOut) rather than hand-rolling new window bookkeeping here.
  applyDrop(key, hit, { x = 0, y = 0, whole = false } = {}) {
    const group = this.store.groupFor(key);
    if (!group) return { ok: false, error: 'key 不属于任何 group: ' + key };
    if (!hit) {
      // N3: every drag is a whole-window drag now (dock.html no longer has a separate
      // "tab-only" mode) — dock:windowDragMove has already physically moved the container
      // to sit under the cursor, so there is nothing left to "drop" here. Dropping on empty
      // space no longer tears the window into a new one; that's right-click-menu-only now
      // (splitOut itself is unchanged, just no longer reachable from a plain drag-to-empty).
      return { ok: true, action: 'move' };
    }
    const targetGroup = this.store.groups.get(hit.groupId);
    if (!targetGroup) return { ok: false, error: '目标 group 不存在: ' + hit.groupId };
    const sameGroup = group.id === hit.groupId;
    if (whole) {
      // H1: "整窗合并" — 落在别的容器标题条上，源 group（可能不止一个成员）逐个
      // mergeInto 目标 anchor；mergeInto 每次都会把源 group 清理干净，最后一个成员搬完
      // 源容器自然销毁（createSolo/mergeInto 的 sourceWasSolo 分支）。
      if (sameGroup) return { ok: true, action: 'move' };
      const anchor = targetGroup.active;
      for (const k of [...group.order]) this.mergeInto(anchor, k);
      return { ok: true, action: 'merge-whole' };
    }
    if (sameGroup && hit.zone === 'tabs') {
      // In-place reorder only — never route a same-group tab drag through merge.
      const withoutKey = group.order.filter(k => k !== key);
      const index = this._tabDropIndex(group.id, x, withoutKey, true);
      withoutKey.splice(index, 0, key);
      this.reorder(key, withoutKey);
      return { ok: true, action: 'reorder' };
    }
    const anchor = targetGroup.active;
    const withoutKey = targetGroup.order.filter(k => k !== key);
    const index = this._tabDropIndex(hit.groupId, x, withoutKey, true);
    this.mergeInto(anchor, key);
    this.setMode(key, 'tabs');
    const order = withoutKey.slice(); order.splice(index, 0, key);
    this.reorder(key, order);
    return { ok: true, action: 'merge-tabs' };
  }

  // N4: lets main.js persist "who was combined with whom" (dock-groups.json) so that
  // closing every window in a group and reopening one from the CDR toolbar re-combines
  // it with whichever of its old groupmates is open again — see main.js's
  // rememberedPartnerFor() / createDockedWindow(). Deliberately not called from
  // destroyKey()'s early "group not found" no-op or splitOut()/mergeInto()'s own no-op
  // returns (nothing about membership changed in those cases).
  _emitGroupsChanged() {
    try { this.deps.onGroupsChanged?.([...this.store.groups.values()].map(g => [...g.order])); }
    catch {}
  }

  _setActive(group, key) {
    if (group.mode === 'tabs' && group.active && group.active !== key && this.shownKeys.has(group.active)) {
      this.shownKeys.delete(group.active);
      this._detach(group.active, group);
    }
    group.active = key;
  }

  _attach(key, group) {
    const view = this.contentViews.get(key);
    const container = this.containers.get(group.id);
    if (!view || !container) return;
    if (!container.contentView.children.includes(view)) container.contentView.addChildView(view);
  }

  _detach(key, group) {
    const view = this.contentViews.get(key);
    const container = this.containers.get(group.id);
    if (view && container) { try { container.contentView.removeChildView(view); } catch {} }
  }

  // 第七轮 C2：key 换了容器之后，把它的 move/resize 监听器从旧容器摘下来挂到新容器上。
  _rebindWindowListeners(key) {
    const record = this.boundListeners.get(key);
    if (!record) return;
    const next = this.nativeContainerFor(key) || null;
    if (record.container === next) return;
    if (record.container && !record.container.isDestroyed()) {
      for (const { event, cb } of record.entries) { try { record.container.removeListener(event, cb); } catch {} }
    }
    record.container = next;
    if (next) for (const { event, cb } of record.entries) next.on(event, cb);
  }

  _fireActivate(groupId) {
    const group = this.store.groups.get(groupId);
    if (!group) return;
    try { this.entryCallbacks.get(group.active)?.onActivate?.(); } catch {}
  }

  _relayout(groupId) {
    const container = this.containers.get(groupId);
    const chrome = this.chromeViews.get(groupId);
    const group = this.store.groups.get(groupId);
    if (!container || container.isDestroyed() || !chrome || !group) return;
    const bounds = container.getContentBounds();
    const width = Math.max(0, bounds.width), height = Math.max(0, bounds.height);
    const chromeHeight = Math.min(CHROME_HEIGHT, height);
    chrome.setBounds({ x: 0, y: 0, width, height: chromeHeight });
    const bodyY = chromeHeight, bodyH = Math.max(0, height - bodyY);
    if (group.mode === 'tabs') {
      const view = this.contentViews.get(group.active);
      if (view) view.setBounds({ x: 0, y: bodyY, width, height: bodyH });
    } else {
      const shown = group.order.filter(k => this.shownKeys.has(k));
      const totalGap = STACK_GAP * Math.max(0, shown.length - 1);
      const usable = Math.max(0, bodyH - totalGap);
      let y = bodyY;
      for (const k of shown) {
        const ratio = group.sizes[k] || 1 / shown.length;
        const h = Math.round(usable * ratio);
        const view = this.contentViews.get(k);
        if (view) view.setBounds({ x: 0, y, width, height: h });
        y += h + STACK_GAP;
      }
    }
    if (!chrome.webContents.isDestroyed()) {
      // D4: geometry (setBounds above) is recalculated every resize frame regardless —
      // only the IPC + tab-strip re-render is worth skipping when nothing but pixels moved.
      //
      // 第七轮 C5：去重的思路是对的，但原来每一个 resize 帧都要先 map 出一个 members 数组、
      // 构造完整 state 对象，再 JSON.stringify 一遍——而绝大多数帧的结论是"没变、不发"。
      // 改成先拼一条纯字符串签名（不建数组、不建对象），只有签名变了才构造 state。
      // 签名覆盖的字段和原来 JSON.stringify(state) 完全一致：成员顺序、标题、是否 shown、
      // active、mode、solo、collapsed。
      let signature = group.active + '\u0001' + group.mode + '\u0001' +
        (group.order.length === 1 ? '1' : '0') + '\u0001' + (this.collapsed.has(groupId) ? '1' : '0');
      for (const k of group.order) {
        signature += '\u0001' + k + '\u0002' + (this.titleOf.get(k) || '') + '\u0002' + (this.shownKeys.has(k) ? '1' : '0');
      }
      if (this.lastStateSignature.get(groupId) !== signature) {
        this.lastStateSignature.set(groupId, signature);
        chrome.webContents.send('dock:state', {
          members: group.order.map(k => ({ key: k, title: this.titleOf.get(k), shown: this.shownKeys.has(k) })),
          active: group.active,
          mode: group.mode,
          solo: group.order.length === 1,
          collapsed: this.collapsed.has(groupId),
        });
      }
    }
  }

  _wireContainer(container, groupId) {
    container.on('resize', () => this._relayout(groupId));
    container.on('focus', () => this._fireActivate(groupId));
    // H2: restoring from minimized doesn't itself fire 'resize' on every platform — force
    // a relayout so the chrome/content views are correctly sized again immediately.
    container.on('restore', () => this._relayout(groupId));
    container.on('close', (event) => {
      if (this.deps.isQuitting()) return;
      event.preventDefault();
      const group = this.store.groups.get(groupId);
      if (group) this.hideGroup(group.order[0]);
      try { container.setSkipTaskbar(true); } catch {}
    });
    container.on('closed', () => {
      // 第七轮 C3：原来只删了 containers 和 chromeViews，chromeGroupByWebContentsId /
      // lastStateSignature / collapsed 里的条目会留下来。量不大，但属于该清没清。
      // 反查 webContents.id 时不去碰已销毁的 chrome 对象，直接按 groupId 扫这张小表。
      this.containers.delete(groupId);
      this.chromeViews.delete(groupId);
      for (const [id, g] of this.chromeGroupByWebContentsId) if (g === groupId) this.chromeGroupByWebContentsId.delete(id);
      this.lastStateSignature.delete(groupId);
      this.collapsed.delete(groupId);
      this._hitCache = null;
    });
    // Native messages Docker.cs PostMessages to the registered HWND (electron/plugin/
    // window-lifecycle.js's SHOW_FEATURE/HOST_RECYCLE constants — kept in sync manually
    // since this container bypasses attachWindowLifecycle entirely, see class header).
    container.hookWindowMessage(0x8001, () => setImmediate(() => {
      // Which key to actually reveal is decided by the existing per-key revision-bump
      // path in main.js's hostStateTick (entry.lifecycle.reveal() → showKey(key,{focus}));
      // this raw PostMessage carries no key, so it can only bring the container forward
      // showing whatever is already active (P3-4's Docker.cs Open() note).
      const group = this.store.groups.get(groupId);
      if (group) this.showKey(group.active, { focus: true });
    }));
    container.hookWindowMessage(0x8002, () => setImmediate(() => {
      // Shared-HWND caveat (P3-4's Docker.cs StartRecycler note): IsWindowVisible on the
      // container's HWND is true as long as ANY member is shown, even one a tab strip is
      // covering — so CDR's LRU only ever offers to recycle a container once every member
      // is hidden. Conservative, not incorrect: retire just the hidden members here (via
      // the existing retireFeatureWindow, reused so pluginClosed/bookkeeping stays in one
      // place); the container itself is torn down by destroyKey() once it has none left.
      const group = this.store.groups.get(groupId);
      const container2 = this.containers.get(groupId);
      if (!group || !container2 || container2.isDestroyed()) return;
      for (const k of group.order.filter(k => !this.shownKeys.has(k))) this.deps.retireFeatureWindow(k);
    }));
    // 第五轮 R2：CDR 投递了新的 spawn，立刻去取，别等下一次轮询（最长 2000ms）。
    container.hookWindowMessage(0x8003, () => setImmediate(() => { try { this.deps.onWakePoll?.(); } catch {} }));
    // 第七轮 C7：**测试专用**，只在 deps.testHooks 为真时才注册——生产运行里这个钩子
    // 根本不存在。存在的理由：mergeInto 是 C1 三处激活链修复里最严重的一处
    //（targetContainer 是已注册的 CDR 属窗，原来是裸 show()），但它只能由拖拽和右键菜单
    // 到达，tests/FreezeHarness.cs 那个 C# 台架够不着，于是这一处就只有假窗口单测撑着 =
    // 和上一轮"改了 showKey、漏了 mergeInto"同一种"看着对"。有了这条通道，场景 C 就能在
    // 宿主 UI 线程真阻塞的时候触发一次真实的合并并测量。
    // 语义：把其余所有 group 合并进本容器所在的 group。
    if (this.deps.testHooks) container.hookWindowMessage(0x8004, () => setImmediate(() => {
      const target = this.store.groups.get(groupId);
      if (!target) return;
      for (const other of [...this.store.groups.values()]) {
        if (other.id === groupId) continue;
        for (const key of [...other.order]) { try { this.mergeInto(target.order[0], key); } catch {} }
      }
    }));
  }
}

function createDockManager(deps) { return new DockManager({ DockStore, ...deps }); }

module.exports = { DockStore, DockManager, createDockManager };
