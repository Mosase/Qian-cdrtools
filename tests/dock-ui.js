'use strict';
// Real-Electron validation for P3's DockManager (merge/split/mode-switch), run from
// within the smoke-test chain (main.js's isSmoke branch) the same way
// tests/window-recovery-ui.js validates the plain single-window lifecycle — direct
// function calls into the running app, not a simulated CDR pipe, so it exercises the
// actual BaseWindow/WebContentsView machinery. Only runs when dockEnabled was forced on
// for this smoke run (CDR_TOOLS_TEST_DOCK_ENABLED=1); a no-op otherwise, so the normal
// (default, dockEnabled=false) smoke run is unaffected.
const assert = require('node:assert/strict');
async function run(context) {
  const { createWindow, activateFeatureWindow, retireFeatureWindow, featureWindows, dockManager, host, buildDockMenu } = context;
  if (!dockManager) { console.log('SKIP dock UI tests: dockManager not active this run'); return; }
  const old = host.request, states = {};
  // 第五轮 Q3：记录每次 pluginWindow 调用的 key/handle，验证组合/拆分换了容器（HWND
  // 变了）之后 main.js 的 onContainerChanged -> rebindWindowHandle 确实补发了一次重新注册。
  const pluginWindowCalls = [];
  const wait = ms => new Promise(r => setTimeout(r, ms));
  // Same conversion main.js's rebindWindowHandle()/registerFeatureWindow() use, so the
  // Q3 assertions below compare like for like.
  const handleOf = win => { const raw = win.getNativeWindowHandle(); return (raw.length === 8 ? raw.readBigUInt64LE() : BigInt(raw.readUInt32LE())).toString(); };
  host.request = async (p, key) => {
    key = key || host.windowKey;
    const state = states[key] || { ok: true, panel: 'tools', tool: key, revision: 1, action: 0, theme: 'light' };
    if (p.command === 'pluginWindow') { states[key] = state; pluginWindowCalls.push({ key, handle: p.handle }); return state; }
    if (p.command === 'pluginState') return { ...state, windows: states };
    if (p.command === 'pluginClosed') delete states[key];
    return { ok: true };
  };
  const waitForEmbedded = async win => { for (let n = 0; n < 60; n++) { if (await win.webContents.executeJavaScript(`document.body.classList.contains('cdr-embedded')`).catch(() => false)) return; await wait(50); } throw new Error('page never reached cdr-embedded'); };
  try {
    await createWindow({ panel: 'tools', tool: 'layout', windowKey: 'layout' }); await activateFeatureWindow('layout');
    await createWindow({ panel: 'tools', tool: 'dimensions', windowKey: 'dimensions' }); await activateFeatureWindow('dimensions');
    const layoutEntry = featureWindows.get('layout'), dimsEntry = featureWindows.get('dimensions');
    await waitForEmbedded(layoutEntry.win); await waitForEmbedded(dimsEntry.win);

    // E2: frame:false must not silently drop the Windows resize border (thickFrame) or
    // the ability to reposition the container — both are all the window management a
    // frameless BaseWindow has left once the system title bar is gone.
    const layoutContainer = layoutEntry.win.nativeWindow;
    assert.equal(layoutContainer.isResizable(), true, 'a frameless dock container is still resizable (thickFrame)');
    const beforeMove = layoutContainer.getBounds();
    layoutContainer.setBounds({ ...beforeMove, x: beforeMove.x + 17, y: beforeMove.y + 11 });
    const afterMove = layoutContainer.getBounds();
    assert.equal(afterMove.x, beforeMove.x + 17, 'container actually moved on the x axis');
    assert.equal(afterMove.y, beforeMove.y + 11, 'container actually moved on the y axis');
    console.log('PASS dock: a frameless (E2) container is still resizable and movable via setBounds');

    assert.notEqual(dockManager.groupIdForKey('layout'), dockManager.groupIdForKey('dimensions'), 'fresh dock-enabled windows start as separate solo groups');

    const merged = dockManager.mergeInto('layout', 'dimensions');
    assert.equal(dockManager.groupIdForKey('dimensions'), merged.id);
    assert.equal(dockManager.groupIdForKey('layout'), merged.id);
    assert.deepEqual([...merged.order].sort(), ['dimensions', 'layout']);
    assert.equal(merged.active, 'dimensions', 'the merged-in key becomes the active tab');
    assert.equal(layoutEntry.win.nativeWindow, dimsEntry.win.nativeWindow, 'merged members share one real container BaseWindow');
    assert.equal(dockManager.isKeyShown('dimensions'), true);
    assert.equal(dockManager.isKeyShown('layout'), false, 'the non-active tab in a tabs-mode group is not "shown"');
    console.log('PASS dock: merging a second solo window folds it into the first one\'s container');

    // N1: 组合后点非活动标签的名字要能切换——第三轮 H1 把指针逻辑挪到整条 bar 上后，
    // bar.setPointerCapture() 期间 Chromium 会把兼容 click 事件重定向到 bar 本身，标签是
    // bar 的子元素、不在这条重定向路径上，导致标签自己的 click 监听永远不触发。第四轮
    // N1 把切换标签挪到了 bar 级 pointerup 里（没越过起拖阈值 = 单击）。这里用合成的
    // PointerEvent 走真实的 dock.html 事件处理代码验证修复——合成事件不是一个真实活跃
    // 指针，setPointerCapture/releasePointerCapture 会抛 InvalidPointerId，就地替换成
    // 空实现（只影响这次注入的这份页面脚本，不改生产代码）。
    const dockChrome = dockManager.chromeViews.get(dockManager.groupIdForKey('layout'));
    await dockChrome.webContents.executeJavaScript(`(function(){
      const bar = document.getElementById('dockBar');
      bar.setPointerCapture = () => {};
      bar.releasePointerCapture = () => {};
      const el = document.querySelector('.dock-tab[data-key="layout"]');
      const opts = { bubbles: true, pointerId: 77, screenX: 12, screenY: 12, clientX: 12, clientY: 12, button: 0 };
      el.dispatchEvent(new PointerEvent('pointerdown', opts));
      el.dispatchEvent(new PointerEvent('pointerup', opts));
    })();`);
    await wait(80);
    assert.equal(dockManager.store.groupFor('layout').active, 'layout', 'N1: tapping the non-active tab switches the active member');
    assert.equal(dockManager.isKeyShown('layout'), true, 'N1: the newly-activated tab is shown');
    console.log('PASS dock: N1 tapping a tab switches it (pointer-capture click redirect fixed)');

    // 第五轮 S1：设置/全部关闭挪到了 CDR 顶部工具栏（S2，native 侧），dock 条右键菜单
    // 现在只剩"拆出为独立窗口"（仅 group 成员 > 1 时出现）。solo 窗口/空白区右键的菜单
    // 应该是空数组——调用方（dock:tabContextMenu/dock:barContextMenu）据此直接不弹出。
    const groupMenu = buildDockMenu(merged, 'dimensions');
    assert.ok(!groupMenu.some(it => it.label === '设置'), 'buildDockMenu no longer carries 设置 (moved to the native CDR toolbar)');
    assert.ok(!groupMenu.some(it => it.label === '全部关闭'), 'buildDockMenu no longer carries 全部关闭 (moved to the native CDR toolbar)');
    assert.ok(groupMenu.some(it => it.label === '拆出为独立窗口'), 'a combined group\'s tab menu still offers 拆出为独立窗口');
    const barMenu = buildDockMenu(merged, null);
    assert.deepEqual(barMenu, [], 'the bar (no-key) fallback menu has no per-tab action and is now empty');
    console.log('PASS dock: buildDockMenu only offers 拆出为独立窗口 now; 设置/全部关闭 moved to the native toolbar');

    dockManager.showKey('layout', { focus: true });
    assert.equal(dockManager.isKeyShown('layout'), true);
    assert.equal(dockManager.isKeyShown('dimensions'), false);
    // The actual point of this test suite: confirm the newly-active tab's content has a
    // real rendered viewport, not the "window.innerWidth stayed 0" bug this caught during
    // development (see dock.js's createSolo/_attach comments) — a real Chromium check via
    // executeJavaScript, not just bookkeeping-state assertions.
    const afterSwitch = await layoutEntry.win.webContents.executeJavaScript(`({w:document.querySelector('[data-panel=tools]').clientWidth,tool:document.body.dataset.feature})`);
    assert.ok(afterSwitch.w > 50, 'switched-to tab has a real rendered viewport, got width ' + afterSwitch.w);
    console.log('PASS dock: switching the active tab actually re-renders that member\'s content');

    dockManager.setMode('layout', 'stack');
    assert.equal(dockManager.isKeyShown('layout'), true);
    assert.equal(dockManager.isKeyShown('dimensions'), true, 'stack mode shows every member simultaneously');
    const stackDims = await dimsEntry.win.webContents.executeJavaScript(`({w:document.querySelector('[data-panel=tools]').clientWidth,h:document.querySelector('[data-panel=tools]').clientHeight})`);
    assert.ok(stackDims.w > 50 && stackDims.h > 20, 'the non-active member also has a real viewport once stacked, got ' + JSON.stringify(stackDims));
    console.log('PASS dock: stack mode shows and renders every member at once');

    dockManager.setMode('layout', 'tabs');
    const active = dockManager.store.groupFor('layout').active;
    const inactive = active === 'layout' ? 'dimensions' : 'layout';
    assert.equal(dockManager.isKeyShown(active), true);
    assert.equal(dockManager.isKeyShown(inactive), false, 'switching back to tabs re-hides the non-active member');
    console.log('PASS dock: tabs<->stack mode switch round-trips membership correctly');

    // 第五轮 Q2：此时 'layout' 是 active（第 91 行 showKey('layout',{focus:true}) 之后一直
    // 没变过），'dimensions' 是后台标签——这正是"拆一个非当前标签"的场景（老代码的
    // wasShown 只在拆的正好是当前标签时才 show()，拆后台标签会拆出一个永远不显示的窗口）。
    assert.equal(dockManager.store.groupFor('dimensions').active, 'layout', 'sanity: dimensions is the background tab, not active, before this split');
    assert.equal(dockManager.isKeyShown('dimensions'), false, 'sanity: the background tab is not shown before the split');
    const split = dockManager.splitOut('dimensions');
    assert.notEqual(split.id, merged.id);
    assert.equal(dockManager.groupIdForKey('dimensions'), split.id);
    assert.equal(merged.order.length, 1); assert.equal(merged.order[0], 'layout');
    assert.notEqual(featureWindows.get('layout').win.nativeWindow, featureWindows.get('dimensions').win.nativeWindow, 'split members get separate real containers');
    assert.equal(dockManager.isKeyShown('dimensions'), true, 'Q2: splitting out a background tab still shows the new window, not left invisible');
    assert.equal(dockManager.containers.get(split.id).isVisible(), true, 'Q2: the new container for a background-tab split is actually OS-visible');
    await waitForEmbedded(featureWindows.get('dimensions').win);
    const splitDims = await featureWindows.get('dimensions').win.webContents.executeJavaScript(`document.querySelector('[data-panel=tools]').clientWidth`);
    assert.ok(splitDims > 50, 'the split-out window still renders after becoming independent again, got width ' + splitDims);
    console.log('PASS dock: Q2 splitting out a background tab shows and renders the new window');

    // 第五轮 Q2 第二种情形：拆的正好是当前标签——旧 group 剩下的最后一个成员在 tabs 模式
    // 下是"没 attach 的后台标签"，_relayout 只 setBounds 不 addChildView，不补一次
    // showKey() 就是黑屏。合并回去，把 active 切到即将被拆走的那个键上再拆。
    dockManager.mergeInto('layout', 'dimensions');
    dockManager.showKey('dimensions', { focus: true }); // dimensions becomes the active tab
    const groupBeforeActiveSplit = dockManager.store.groupFor('layout');
    assert.equal(groupBeforeActiveSplit.active, 'dimensions', 'sanity: dimensions is now the active tab before this split');
    const activeSplit = dockManager.splitOut('dimensions');
    const oldGroupAfterActiveSplit = dockManager.store.groups.get(groupBeforeActiveSplit.id);
    assert.equal(oldGroupAfterActiveSplit.active, 'layout', 'the old group promotes its one remaining member to active');
    assert.equal(dockManager.isKeyShown('layout'), true, 'Q2: splitting out the active tab leaves the remaining member shown, not black');
    assert.equal(dockManager.isKeyShown('dimensions'), true, 'Q2: the split-out (former active) tab is also shown in its new container');
    await waitForEmbedded(featureWindows.get('dimensions').win);
    const remainingWidth = await featureWindows.get('layout').win.webContents.executeJavaScript(`document.querySelector('[data-panel=tools]').clientWidth`);
    assert.ok(remainingWidth > 50, 'Q2: the old group\'s remaining member actually re-rendered (not just bookkeeping), got width ' + remainingWidth);
    console.log('PASS dock: Q2 splitting out the current active tab keeps the remaining member visible and rendered');

    featureWindows.get('dimensions').lifecycle.hide();
    assert.equal(featureWindows.get('dimensions').win.isVisible(), false, 'hide() on a (now solo again) dock window still works');
    console.log('PASS dock: hide() after split still works on the now-independent window');

    // C3: the same code path a real cross-window pointer drag drives (dock:dragDrop ->
    // dockManager.applyDrop). 2026-09-09 反馈（E3）取消了上/下堆叠落点——容器内任意位置
    // 落下都合并为标签，即便 'dimensions' 刚在上面被隐藏，合并后也要重新显示。
    const dropTarget = { groupId: dockManager.groupIdForKey('layout'), zone: 'tabs' };
    const dropResult = dockManager.applyDrop('dimensions', dropTarget, { x: 0, y: 0 });
    assert.equal(dropResult.ok, true, 'applyDrop reports success: ' + JSON.stringify(dropResult));
    const droppedGroup = dockManager.store.groupFor('layout');
    assert.equal(dockManager.groupIdForKey('dimensions'), droppedGroup.id, 'dropped key joins the target\'s group');
    assert.equal(droppedGroup.mode, 'tabs', 'E3: dropping anywhere in a container only ever merges into tabs now');
    assert.equal(dockManager.isKeyShown('dimensions'), true, 'merging re-shows a member that was hidden before the drop');
    console.log('PASS dock: applyDrop (the drag-drop entry point) merges a dropped tab into tabs, never stack');

    // E1: closing the active tab of a combined group (retireFeatureWindow, the real path
    // dock:hide now takes for a group with >1 member) must not leave the tab strip pointing
    // at a destroyed member with nothing attached underneath it (the reported black-screen bug).
    const beforeClose = dockManager.store.groupFor('layout');
    assert.equal(beforeClose.order.length, 2, 'sanity: layout/dimensions are still combined before this check');
    const activeBeforeClose = beforeClose.active;
    const remainingKey = beforeClose.order.find(k => k !== activeBeforeClose);
    retireFeatureWindow(activeBeforeClose);
    const afterCloseGroupId = dockManager.groupIdForKey(remainingKey);
    assert.ok(afterCloseGroupId, 'the remaining member is still tracked by some group');
    assert.equal(dockManager.store.groupFor(remainingKey).active, remainingKey, 'active tab moved onto the surviving member');
    assert.equal(dockManager.isKeyShown(remainingKey), true, 'the surviving member is shown, not left black');
    assert.equal(dockManager.containers.get(afterCloseGroupId).isVisible(), true, 'the container is still visible after closing the active tab');
    console.log('PASS dock: closing a combined group\'s active tab promotes the remaining member instead of leaving a black screen');

    // E4: solo (non-combined) dock windows must keep independent open/close state — hiding
    // one must never affect the other. Regression guard for the E1/E2 changes above.
    for (const key of ['layout', 'dimensions']) if (featureWindows.has(key)) retireFeatureWindow(key);
    await createWindow({ panel: 'tools', tool: 'layout', windowKey: 'layout' }); await activateFeatureWindow('layout');
    await createWindow({ panel: 'tools', tool: 'dimensions', windowKey: 'dimensions' }); await activateFeatureWindow('dimensions');
    assert.notEqual(dockManager.groupIdForKey('layout'), dockManager.groupIdForKey('dimensions'), 'two freshly opened windows start solo, not combined');
    dockManager.hideKey('layout');
    assert.equal(dockManager.isKeyShown('dimensions'), true, 'hiding one solo window leaves the other untouched');
    assert.equal(featureWindows.get('dimensions').win.isVisible(), true, 'the untouched solo window is still OS-visible');
    assert.notEqual(featureWindows.get('layout').win.nativeWindow, featureWindows.get('dimensions').win.nativeWindow, 'solo windows never share a container');
    console.log('PASS dock: independent (solo) windows do not sync open/close state with each other');

    // 第五轮 Q1：拼合好的窗口关不掉——外面按成员循环调 hideKey() 时，两个成员会互相把
    // 对方拉起来（hideKey 隐藏当前标签会把 active 挪给剩下的成员并 showKey() 它），容器
    // 永远隐藏不掉。hideGroup() 必须一次把整组隐藏，不能循环调 hideKey()。
    const q1Merged = dockManager.mergeInto('layout', 'dimensions');
    assert.equal(q1Merged.order.length, 2, 'sanity: layout/dimensions combined for the Q1 check');
    dockManager.hideGroup('layout');
    assert.equal(dockManager.isKeyShown('layout'), false, 'Q1: hideGroup hides every member, not just one');
    assert.equal(dockManager.isKeyShown('dimensions'), false, 'Q1: hideGroup hides every member, not just one');
    assert.equal(dockManager.containers.get(q1Merged.id).isVisible(), false, 'Q1: the container itself ends up hidden, not left open');
    console.log('PASS dock: Q1 hideGroup hides an entire combined group in one call, unlike looping hideKey');
    dockManager.showKey('layout', { focus: true });
    assert.equal(dockManager.isKeyShown('layout'), true, 'Q1: a hidden group can still be reopened instantly (the toolbar-reopen contract)');
    console.log('PASS dock: Q1 a group hidden via hideGroup still reopens instantly via showKey');
    dockManager.splitOut('dimensions'); // leave both solo again for the tests below
    assert.notEqual(dockManager.groupIdForKey('layout'), dockManager.groupIdForKey('dimensions'), 'sanity: back to two solo windows');
    // Q3's rebindWindowHandle is fire-and-forget (see main.js) — let this split's own
    // in-flight re-registration settle before the Q3 block below starts counting calls,
    // otherwise its `rebinding` guard skips the next one as still-in-progress.
    await wait(150);

    // 第五轮 Q4：属窗真的 minimize() 之后 Windows 只能画一个没有标题/按钮的图标化窗口
    // （用户反馈里那圈橙色）。改成"收起成 26px 标签条"——toggleCollapse 收起后内容高度
    // 变成 26px，再收起一次（展开）恢复原高度；收起状态下 showKey() 必须自动展开。
    const q4Container = featureWindows.get('layout').win.nativeWindow;
    const q4HeightBefore = q4Container.getContentBounds().height;
    assert.ok(dockManager.toggleCollapse('layout'), 'Q4: toggleCollapse reports success');
    // 目标是 26px（CHROME_HEIGHT），但真机上 WS_THICKFRAME 窗口有一个 Windows 自己的最小
    // 可拖拽高度下限（实测约 39px），setMinimumSize 只能设在这条线以上，设不到 26。
    // 断言"明显收窄"而不是死抠 26 这个数字，真正要保证的契约是"能收起、能精确复原"。
    const q4CollapsedHeight = q4Container.getContentBounds().height;
    assert.ok(q4CollapsedHeight < q4HeightBefore && q4CollapsedHeight <= 50, `Q4: collapsing shrinks the container close to the tab-strip height, got ${q4CollapsedHeight} (was ${q4HeightBefore})`);
    assert.ok(dockManager.toggleCollapse('layout'), 'Q4: toggling again reports success');
    assert.equal(q4Container.getContentBounds().height, q4HeightBefore, 'Q4: toggling again restores the exact pre-collapse height');
    dockManager.toggleCollapse('layout');
    assert.equal(q4Container.getContentBounds().height, q4CollapsedHeight, 'sanity: collapsed again for the next check, to the same height as before');
    dockManager.showKey('layout', { focus: true });
    assert.equal(q4Container.getContentBounds().height, q4HeightBefore, 'Q4: showKey() on a collapsed group auto-expands it, not just brings the collapsed strip forward');
    console.log('PASS dock: Q4 toggleCollapse shrinks/restores the container, and showKey() auto-expands a collapsed one');

    // 第六轮 AA：收起不再是"原地把高度压掉"，而是吸附到左下角；再点一次要连位置一起
    // 还原（用户反馈："最小化应该收到只有标题吸附在左下角，再点最小化就恢复"）。
    // 这里没有真的 CDR，hostRect 拿不到，走的是 screen 工作区那条回退路径。
    const aaContainer = featureWindows.get('layout').win.nativeWindow;
    const aaBefore = aaContainer.getContentBounds();
    dockManager.toggleCollapse('layout');
    const aaCollapsed = aaContainer.getContentBounds();
    const workArea = require('electron').screen.getDisplayMatching(aaCollapsed).workArea;
    assert.ok(Math.abs(aaCollapsed.x - (workArea.x + 8)) <= 2, `AA2: 收起后要吸附在左边缘，x=${aaCollapsed.x}，工作区左边 ${workArea.x}`);
    assert.ok(aaCollapsed.y + aaCollapsed.height > workArea.y + workArea.height - 60, `AA2: 收起后要贴在底部，y=${aaCollapsed.y} 高 ${aaCollapsed.height}，工作区底 ${workArea.y + workArea.height}`);
    assert.ok(aaCollapsed.width >= 240 && aaCollapsed.width <= 420, `AA2: 标题条宽度要落在 [240,420]，实得 ${aaCollapsed.width}`);
    dockManager.toggleCollapse('layout');
    const aaRestored = aaContainer.getContentBounds();
    assert.deepEqual(
      { x: aaRestored.x, y: aaRestored.y, width: aaRestored.width, height: aaRestored.height },
      { x: aaBefore.x, y: aaBefore.y, width: aaBefore.width, height: aaBefore.height },
      'AA1: 再点一次要连位置和大小一起还原，不只是高度');
    console.log('PASS dock: AA 收起吸附到左下角，展开完整还原位置和大小');

    // AA3：两个一起收起时向上堆叠，不许重叠。
    dockManager.toggleCollapse('layout');
    dockManager.toggleCollapse('dimensions');
    const barA = featureWindows.get('layout').win.nativeWindow.getContentBounds();
    const barB = featureWindows.get('dimensions').win.nativeWindow.getContentBounds();
    assert.notEqual(barA.y, barB.y, 'AA3: 两个收起的标题条不能落在同一行');
    assert.ok(Math.abs(barA.y - barB.y) >= barA.height, `AA3: 两条之间要至少隔开一条的高度，实得 ${Math.abs(barA.y - barB.y)} / ${barA.height}`);
    assert.ok(barB.y < barA.y, 'AA3: 后收起的应该叠在先收起的上面（向上堆叠）');
    dockManager.toggleCollapse('layout');
    dockManager.toggleCollapse('dimensions');
    console.log('PASS dock: AA3 多个收起的标题条沿左下角向上堆叠、不重叠');

    // 第五轮 Q3：pluginWindow 是唯一会 SetOwner(hwnd, CDR主窗) 并写 Views[key].Handle 的
    // 命令，原来一辈子只发一次——合并后 CDR 握着一个已销毁的 HWND，拆分后 CDR 握着的旧
    // 容器还活着、装的却是别的功能。main.js 的 onContainerChanged -> rebindWindowHandle
    // 必须在容器变化时补发一次注册，且 handle 要等于新容器（不是旧的）。
    pluginWindowCalls.length = 0;
    const q3TargetHandle = handleOf(featureWindows.get('layout').win.nativeWindow);
    const q3Merged = dockManager.mergeInto('layout', 'dimensions');
    await wait(150); // rebindWindowHandle's host.request round-trip is fire-and-forget
    const q3MergeCall = pluginWindowCalls.find(c => c.key === 'dimensions');
    assert.ok(q3MergeCall, 'Q3: merging triggers a pluginWindow re-registration for the moved key');
    assert.equal(q3MergeCall.handle, q3TargetHandle, 'Q3: the re-registration carries the TARGET container\'s handle');
    pluginWindowCalls.length = 0;
    const q3OldHandle = q3MergeCall.handle;
    const q3Split = dockManager.splitOut('dimensions');
    await wait(150);
    const q3SplitCall = pluginWindowCalls.find(c => c.key === 'dimensions');
    assert.ok(q3SplitCall, 'Q3: splitting also triggers a pluginWindow re-registration for the moved key');
    assert.notEqual(q3SplitCall.handle, q3OldHandle, 'Q3: the re-registration after a split carries the NEW container\'s handle, not the old one');
    console.log('PASS dock: Q3 merging/splitting each trigger a fresh pluginWindow registration with the correct (new) handle');

    // H2: minimized containers are skipTaskbar:true — there is no taskbar entry to click
    // back, so showKey() (the CDR-toolbar-click path) MUST restore first or the window is
    // gone until CDR restarts. This is the one assertion in this whole suite that pins
    // that contract; do not remove it even if it looks redundant with isVisible checks
    // elsewhere — isVisible() alone does not catch a minimized-but-"visible" window.
    const dimsContainer = featureWindows.get('dimensions').win.nativeWindow;
    dimsContainer.minimize();
    assert.equal(dimsContainer.isMinimized(), true, 'sanity: the container is actually minimized');
    dockManager.showKey('dimensions', { focus: true });
    assert.equal(dimsContainer.isMinimized(), false, 'showKey() restores a minimized container, not just shows() it');
    assert.equal(dimsContainer.isVisible(), true, 'and the container ends up actually visible');
    console.log('PASS dock: showKey() restores a minimized container instead of leaving it minimized forever');

    // 第七轮 C4：后台标签的渲染进程原来只能等 CDR 侧 LRU（0x8002）来收，非常被动——
    // 台架场景 B 实测 12 个功能窗口 = 25 个进程 / 2.1GB，这是整个模块里最大的一块。
    // 真实 Electron 下验证这条主动回收：合并成一个容器后，后台那个成员空闲到期就被
    // retireFeatureWindow 收掉，前台那个不受影响，容器和它的内容都还在。
    dockManager.mergeInto('dimensions', 'layout');   // dimensions 的容器里现在有两个成员
    assert.equal(dockManager.groupIdForKey('layout'), dockManager.groupIdForKey('dimensions'));
    const background = ['layout', 'dimensions'].find(k => !dockManager.isKeyShown(k));
    const foreground = ['layout', 'dimensions'].find(k => dockManager.isKeyShown(k));
    assert.ok(background && foreground, 'tabs 模式下应当正好一个成员在前台');
    assert.equal(dockManager.sweepIdleMembers(60000).length, 0, '第一次扫描只记时刻，不回收');
    const retired = dockManager.sweepIdleMembers(0);
    // 这一趟会把本次 smoke 里所有已隐藏的成员一起收掉（比如更早打开的 group），
    // 那正是设计行为；这里只断言"后台的被收、前台的没被收"。
    assert.ok(retired.includes(background), '后台成员必须被回收，实际回收：' + retired.join(','));
    assert.ok(!retired.includes(foreground), '前台成员不能被回收');
    assert.equal(featureWindows.has(background), false, '后台成员的窗口条目已经回收');
    assert.equal(dockManager.isKeyShown(foreground), true, '前台成员不受影响');
    assert.equal(featureWindows.get(foreground).win.isDestroyed(), false, '前台成员的容器和内容都还在');
    console.log('PASS dock: C4 空闲的后台标签被主动回收，前台成员不受影响');
  } finally {
    for (const key of ['layout', 'dimensions']) if (featureWindows.has(key)) retireFeatureWindow(key);
    host.request = old;
  }
}
module.exports = { run };
