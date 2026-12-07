'use strict';
const EPS = 1e-6;
// 第七轮 A1：跟随角度只跟随目标的**轴向**，朝上/朝下由内容自己决定。
//
// 用户反馈（2026-09-10）："入框和精准替换的跟随角度需要分为朝上和朝下，按照读取内容
// 计算，当前是所有都朝上计算的"。第六轮 AB 把 targetAngle 改成目标的绝对角之后，一个
// 本来倒着放的内容（比如旋转了 180° 的文字）入框时会被强行转正——两个候选角度里只用
// 了"朝上"那一个。
//
// 正确的做法是在 目标角 和 目标角+180° 两个候选里，取离内容当前角度近的那个：等价于
// "对齐轴向所需的旋转量不超过 90°"。内容朝上就落在朝上的那个角，内容朝下就落在朝下的
// 那个角，而两个候选在几何上都与目标框对齐。同一批对象连着跑两次仍然是幂等的。
function foldDegrees(value) {
  const v = ((Number(value) || 0) % 360 + 360) % 360;
  return v > 180 ? v - 360 : v;
}
function alignedAngle(sourceAngle, targetAngle) {
  const target = foldDegrees(targetAngle), flipped = foldDegrees(target + 180), current = foldDegrees(sourceAngle);
  // 严格小于：正好差 90° 时保持"朝上"的那个候选，结果才是确定的。
  return Math.abs(foldDegrees(flipped - current)) < Math.abs(foldDegrees(target - current)) ? flipped : target;
}
function number(v, name, min = 0, max = 100000) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${name}须在 ${min}–${max} 范围内`);
  return n;
}
function bounds(items) {
  if (!items.length) throw new Error('请先选择对象');
  const x = Math.min(...items.map(s => s.x)), y = Math.min(...items.map(s => s.y));
  return { x, y, w: Math.max(...items.map(s => s.x + s.w)) - x, h: Math.max(...items.map(s => s.y + s.h)) - y };
}
function readingOrder(items, tolerance = 1) {
  const rows = [];
  for (const s of [...items].sort((a, b) => (b.y + b.h) - (a.y + a.h) || a.x - b.x || String(a.id).localeCompare(String(b.id)))) {
    const top = s.y + s.h;
    let row = rows.find(r => Math.abs(r.top - top) <= tolerance + EPS);
    if (!row) { row = { top, items: [] }; rows.push(row); }
    row.items.push(s);
  }
  return rows.flatMap(r => r.items.sort((a, b) => a.x - b.x || String(a.id).localeCompare(String(b.id))));
}
function gap(a, b) {
  return { x: Math.max(0, b.x - a.x - a.w, a.x - b.x - b.w), y: Math.max(0, b.y - a.y - a.h, a.y - b.y - b.h) };
}
function smartGroup(items, opts) {
  if (!items.length) throw new Error('请先选择可编辑的对象');
  const list = readingOrder(items), parents = list.map((_, i) => i);
  function root(i) { while (parents[i] !== i) { parents[i] = parents[parents[i]]; i = parents[i]; } return i; }
  const uniform = number(opts.distance ?? 5, '间距');
  // 统一距离同时约束左右与上下；左右/上下可分别覆盖（旧配置的 left/up 仍被读取）。
  const lr = number(opts.lr ?? opts.left ?? uniform, '左右间距'), tb = number(opts.tb ?? opts.up ?? uniform, '上下间距');
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j];
    if (a.layer !== b.layer) continue;
    const g = gap(a, b);
    const connect = (g.y <= EPS && g.x <= lr + EPS) || (g.x <= EPS && g.y <= tb + EPS);
    if (connect) parents[root(j)] = root(i);
  }
  const groups = new Map();
  list.forEach((s, i) => { const key = root(i); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(s.id); });
  return { kind: 'group', groups: [...groups.values()], message: `共 ${groups.size} 组（单个对象保持独立）；净空在 左右 ${Math.round(lr * 100) / 100} / 上下 ${Math.round(tb * 100) / 100} mm 内的相邻对象合并` };
}
// 统一尺寸：宽高相同 / 高等比（按给定高缩放宽）/ 宽等比（按给定宽缩放高），中心保持不变。
function unify(items, opts) {
  if (!items.length) throw new Error('请先选择对象');
  const mode = ['both', 'width', 'height'].includes(opts.mode) ? opts.mode : 'both';
  const width = number(opts.width, '宽度', 0), height = number(opts.height, '高度', 0);
  if (mode !== 'height' && !(width > 0)) throw new Error('请先填写宽度 mm');
  if (mode === 'both' && !(height > 0)) throw new Error('宽高相同模式需要同时填写高度 mm');
  if (mode === 'height' && !(height > 0)) throw new Error('高等比模式需要先填写高度 mm');
  const round = v => Math.round(v * 100) / 100;
  const moves = items.map(s => {
    let w = width, h = height;
    if (mode === 'width') h = s.h * (width / s.w);
    else if (mode === 'height') w = s.w * (height / s.h);
    if (!(w > EPS) || !(h > EPS)) throw new Error('存在宽高为零的对象，无法统一尺寸');
    return { id: s.id, x: s.x + (s.w - w) / 2, y: s.y + (s.h - h) / 2, w, h };
  });
  const label = { both: `宽 ${round(width)} × 高 ${round(height)}`, width: `宽 ${round(width)}（高等比）`, height: `高 ${round(height)}（宽等比）` }[mode];
  return { kind: 'move', moves, message: `统一尺寸 ${label}，共 ${moves.length} 个对象；中心位置不变` };
}
function layout(items, opts) {
  let columns = number(opts.columns ?? 4, '列数', 1, 100), rows = number(opts.rows ?? 3, '行数', 1, 100);
  if (!Number.isInteger(columns) || !Number.isInteger(rows) || columns * rows > 2000) throw new Error('行列须为整数，最多 2000 个位置');
  let gx = number(opts.gapX ?? 5, '水平间距'), gy = number(opts.gapY ?? 5, '垂直间距');
  const box = bounds(items), moves = [];
  const round = v => Math.round(v * 100) / 100;
  // 目标宽/高：排得下时按比例放大该方向间距排满到目标；排不下时不再报错，
  // 保持设定间距、自动减少该方向的数量（能排多少排多少）。
  const applyFit = (fit, axis, cell, count) => {
    if (!(fit > 0)) return '';
    const setGap = axis === 'w' ? gx : gy;
    const fits = Math.max(1, Math.floor((fit + setGap + EPS) / (cell + setGap)));
    if (fits < count) {
      if (axis === 'w') columns = fits; else rows = fits;
      return `${axis === 'w' ? '宽' : '高'} ${round(fit)} 内按间距 ${round(setGap)} 自动排 ${fits} ${axis === 'w' ? '列' : '行'}`;
    }
    if (count < 2) return '';
    const gap = (fit - count * cell) / (count - 1);
    if (gap <= -EPS) return '';
    if (axis === 'w') gx = gap; else gy = gap;
    return '';
  };
  if (opts.mode === 'arrange') {
    if (items.length > columns * rows) throw new Error('格数小于对象数量，请增加行列');
    const cw = Math.max(...items.map(s => s.w)), ch = Math.max(...items.map(s => s.h));
    const clamped = [applyFit(number(opts.fitW ?? 0, '目标宽度', 0), 'w', cw, columns), applyFit(number(opts.fitH ?? 0, '目标高度', 0), 'h', ch, rows)].filter(Boolean).join('；');
    if (items.length > columns * rows) throw new Error(`目标尺寸内只能排 ${columns} 列 × ${rows} 行，小于对象数量，请增大目标或减少对象`);
    readingOrder(items).forEach((s, i) => moves.push({ id: s.id, x: box.x + i % columns * (cw + gx), y: box.y + box.h - Math.floor(i / columns) * (ch + gy) - s.h, w: s.w, h: s.h }));
    const fitted = [opts.fitW > 0 ? `宽 ${round(columns * cw + (columns - 1) * gx)}` : '', opts.fitH > 0 ? `高 ${round(rows * ch + (rows - 1) * gy)}` : ''].filter(Boolean).join('、');
    return { kind: 'move', moves, message: `整理 ${items.length} 个对象 / ${columns * rows} 个位置；按最大宽高单元格排列${fitted ? '，已排至目标 ' + fitted : ''}${clamped ? '；' + clamped : ''}` };
  }
  if (opts.mode === 'pack') {
    // 按目标宽度排满：目标宽度内容纳多少份就排多少份（间距仍用设定值），如 30 宽 + 10 间距在 200 内排 5 份。
    const fit = number(opts.fitW ?? 0, '目标宽度', 0);
    if (!(fit > 0)) throw new Error('按目标宽度排满需要先填写“目标宽度 mm”');
    const count = Math.max(1, Math.min(100, Math.floor((fit + gx + EPS) / (box.w + gx))));
    applyFit(number(opts.fitH ?? 0, '目标高度', 0), 'h', box.h, rows);
    if (items.length * count * rows > 5000) throw new Error('复制后对象超过 5000 个，请减少数量');
    for (let r = 0; r < rows; r++) for (let c = 0; c < count; c++) if (r || c) moves.push({ dx: c * (box.w + gx), dy: -r * (box.h + gy) });
    const used = count * box.w + (count - 1) * gx;
    return { kind: 'duplicate', ids: items.map(s => s.id), offsets: moves, message: `目标宽 ${round(fit)} 内每行排满 ${count} 份（${count}×${round(box.w)} + ${count - 1}×${round(gx)} = ${round(used)}）${opts.fitH > 0 ? '，高度已排至目标' : ''}` };
  }
  if (items.length * columns * rows > 5000) throw new Error('复制后对象超过 5000 个，请减少数量');
  const clamped = [applyFit(number(opts.fitW ?? 0, '目标宽度', 0), 'w', box.w, columns), applyFit(number(opts.fitH ?? 0, '目标高度', 0), 'h', box.h, rows)].filter(Boolean).join('；');
  for (let r = 0; r < rows; r++) for (let c = 0; c < columns; c++) if (r || c) moves.push({ dx: c * (box.w + gx), dy: -r * (box.h + gy) });
  const fitted = [opts.fitW > 0 ? `宽 ${round((columns - 1) * (box.w + gx) + box.w)}` : '', opts.fitH > 0 ? `高 ${round((rows - 1) * (box.h + gy) + box.h)}` : ''].filter(Boolean).join('、');
  return { kind: 'duplicate', ids: items.map(s => s.id), offsets: moves, message: `${columns} 列 × ${rows} 行，共 ${columns * rows} 份（含原件）${fitted ? '，已排至目标 ' + fitted : ''}${clamped ? '；' + clamped : ''}` };
}
function fit(source, target, mode) {
  if (source.w <= EPS || source.h <= EPS) throw new Error('源对象宽高必须大于零');
  let w = source.w, h = source.h;
  if (mode === 'stretch') { w = target.w; h = target.h; }
  else if (mode !== 'source') { const ratio = Math.min(target.w / w, target.h / h); w *= ratio; h *= ratio; }
  if (w <= EPS || h <= EPS) throw new Error('目标对象宽高必须大于零');
  return { x: target.x + (target.w - w) / 2, y: target.y + (target.h - h) / 2, w, h };
}
function replace(source, targets, opts) {
  if (!source || !targets.length) throw new Error('先记录一个源元素，再选择目标');
  const filtered = targets.filter(t => t.id !== source.id);
  if (!filtered.length) throw new Error('目标不能只有源对象自身');
  const mode = opts.styleOnly ? 'style' : 'replace';
  // 第六轮 AB（2026-09-10 反馈）：这里发的是目标的**绝对**角度，不是相对旋转量。
  // 原来两个工具的约定还不一样：replace 发绝对角、center 发差值，而 native 两边都当成
  // 相对量交给 Shape.Rotate() ——replace 只有在源对象本身是 0° 时才碰巧正确，源是斜的
  // 就会在它自己的角度上再转一次。改成统一发绝对角，由 native 在执行的那一刻读一次
  // 对象的实时角度算差值（见 Bridge.cs 的 RotateTo）：既修掉这个不一致，也让"记录时
  // 的角度已经过期"这一类问题彻底不成立——那正是"入框有时候对有时候不对"的来源。
  // 目标是 0° 时也要发：源对象是斜的、框是正的，就该把它摆正。
  // 第七轮 A1：朝上/朝下按源元素自己现在的角度定（alignedAngle），不再一律转到"朝上"。
  const moves = filtered.map(t => ({ id: t.id, ...fit(source, t, opts.sizeMode || 'fit'), ...(opts.followAngle ? { targetAngle: alignedAngle(source.angle, t.angle) } : {}) }));
  return { kind: mode, sourceId: source.id, moves, message: `${opts.styleOnly ? '复制填充与轮廓样式至' : '替换'} ${filtered.length} 个目标；保留目标中心${opts.followAngle ? '，跟随目标倾斜角度（保留内容朝上/朝下）' : ''}` };
}
function center(contents, frames, opts) {
  if (!contents.length || contents.length !== frames.length) throw new Error(`元素 ${contents.length} 个，框 ${frames.length} 个，数量必须一致`);
  if (contents.some(s => frames.some(f => f.id === s.id))) throw new Error('内容与目标框不能重叠选择');
  let src = readingOrder(contents, number(opts.rowTolerance ?? 1, '排序行容差'));
  let dst = readingOrder(frames, number(opts.rowTolerance ?? 1, '排序行容差'));
  if (opts.reverse) dst = dst.reverse();
  // 第六轮 AB：发目标框的绝对角度，差值由 native 在执行时按对象的实时角度算。
  // 原来这里算的是"框角 − 记录时的源角"：源对象的角度只要在记录之后变过（用户自己转过、
  // 或者上一次入框就是这个操作转的），这个差值就是错的，而且错得没有规律——用户看到的
  // 就是"有时候正确，有时候又失败"。
  // 第七轮 A1：朝上/朝下按内容自己现在的角度定（alignedAngle），不再一律转到"朝上"。
  const moves = src.map((s, i) => ({ id: s.id, frameId: dst[i].id, ...fit(s, dst[i], opts.resize ? 'fit' : 'source'), ...(opts.followAngle ? { targetAngle: alignedAngle(s.angle, dst[i].angle) } : {}) }));
  return { kind: 'center', moves, powerClip: Boolean(opts.powerClip), copy: Boolean(opts.copy), message: `${src.length} → ${dst.length}，从左到右、从上到下；${opts.copy ? '复制' : '移动'}${opts.powerClip ? '并置入容器' : '仅居中'}${opts.followAngle ? '，跟随目标框倾斜角度（保留内容朝上/朝下）' : ''}` };
}
function selectSame(sample, items, opts) {
  if (!sample) throw new Error('请先在 CDR 选择一个对象作为对比基准');
  const fields = Array.isArray(opts.fields) ? opts.fields : ['type'];
  const allowed = ['type', 'fill', 'outline', 'outlineWidth', 'w', 'h', 'font', 'fontSize'];
  if (!fields.length || fields.some(f => !allowed.includes(f))) throw new Error('请选择有效的比较属性');
  if (fields.some(f => sample[f] == null)) throw new Error('基准对象包含不支持或混合的属性，请取消对应条件');
  const tol = number(opts.tolerance ?? 0.01, '容差');
  const legacy = ['greater', 'less'].includes(opts.sizeCompare) ? opts.sizeCompare : 'same';
  const modeOf = f => (f === 'w' ? opts.wCompare : f === 'h' ? opts.hCompare : 'same') || legacy;
  const numeric = f => typeof sample[f] === 'number';
  const match = (item, f) => {
    if (item[f] == null) return false;
    if (!numeric(f)) return item[f] === sample[f];
    const mode = modeOf(f);
    if (mode === 'greater') return item[f] > sample[f] + tol + EPS;
    if (mode === 'less') return item[f] < sample[f] - tol - EPS;
    return Math.abs(item[f] - sample[f]) <= tol + EPS;
  };
  const ids = items.filter(s => fields.every(f => match(s, f))).map(s => s.id);
  const modeLabel = { same: '相同', greater: '大于', less: '小于' };
  const sizeFields = fields.filter(f => ['w', 'h'].includes(f));
  const detail = sizeFields.map(f => (f === 'w' ? '宽' : '高') + modeLabel[modeOf(f)]).join('、');
  return { kind: 'select', ids, message: `匹配 ${ids.length} 个对象（${detail ? detail + ' · ' : ''}多条件同时满足）` };
}
function dimensions(items, opts) {
  const extent=bounds(items),scale=Math.max(1,Math.min(extent.w,extent.h));
  const fontSize = opts.autoFont?Math.max(6,Math.min(24,scale*.3)):number(opts.fontSize ?? 9, '标注字号', 1, 200);
  const offset = opts.autoOffset?Math.max(fontSize*25.4/72*1.8,Math.min(30,scale*.20)):number(opts.offset ?? 5, '标注偏移');
  const decimals = number(opts.decimals ?? 2, '小数位', 0, 4);
  if (!Number.isInteger(decimals)) throw new Error('小数位须为整数');
  const unit=opts.unit==='none'?'mm':(opts.unit||'mm'),factor={mm:1,cm:10,m:1000,in:25.4,pt:25.4/72}[unit];if(!factor)throw Error('无效标注单位');
  const color=opts.color||'#ed2435';if(!/^#[a-f0-9]{6}$/i.test(color))throw Error('无效标注颜色');
  const position=opts.position||'top-right',left=position.endsWith('left'),bottom=position.startsWith('bottom');
  const segments = [], labels = [], dims = [];
  const textOf = value => Number((value/factor).toFixed(decimals))+(opts.unit==='none'||opts.showUnit===false?'':' '+unit);
  // Label extent along the line (fontSize is in pt: 1 pt = 25.4/72 mm). 0.4mm slack so the
  // preview matches the native rendering, where line ends hug the number with no standoff.
  const textGap = text => Math.max(2, String(text).length*fontSize*25.4/72*0.62+0.4);
  const pushLine = (dim,x1,y1,x2,y2)=>{ if(Math.hypot(x2-x1,y2-y1)>EPS) segments.push({dim,x1,y1,x2,y2}); };
  function dimension(axis, mx1, my1, mx2, my2, linePos, value, witnesses) {
    // (mx1,my1)-(mx2,my2) lie ON the measured object (used by native dimensions);
    // linePos is where the drawn dimension line sits: y for horizontal, x for vertical.
    const text=textOf(value), dim=dims.length;
    dims.push({axis,x1:mx1,y1:my1,x2:mx2,y2:my2,textX:axis===0?(mx1+mx2)/2:linePos,textY:axis===0?linePos:(my1+my2)/2,distance:offset,text});
    for (const w of witnesses) pushLine(dim, w[0], w[1], w[2], w[3]);
    const horizontal = axis===0;
    const from = horizontal ? Math.min(mx1,mx2) : Math.min(my1,my2);
    const to = horizontal ? Math.max(mx1,mx2) : Math.max(my1,my2);
    const lineLen = to-from, textSpan = textGap(text);
    const lx = horizontal ? (from+to)/2 : linePos;
    const ly = horizontal ? linePos : (from+to)/2;
    if (lineLen >= textSpan + 1) {
      if (horizontal) { pushLine(dim,from,ly,lx-textSpan/2,ly); pushLine(dim,lx+textSpan/2,ly,to,ly); }
      else { pushLine(dim,lx,from,lx,ly-textSpan/2); pushLine(dim,lx,ly+textSpan/2,lx,to); }
      labels.push({dim, x:lx+(horizontal?0:(left?-.8:.8)), y:ly+(horizontal?(bottom?-.8:.8):0), rotation:horizontal?0:90, text});
    } else {
      pushLine(dim, horizontal?from:lx, horizontal?ly:from, horizontal?to:lx, horizontal?ly:to);
      const away=textSpan/2+1;
      labels.push({dim, x:horizontal?lx:lx+(left?-away:away), y:horizontal?ly+(bottom?-away:away):ly, rotation:horizontal?0:90, text});
    }
  }
  const includeTotal=opts.totalSize===undefined?!!opts.overall:opts.totalSize===true;
  const ordered = readingOrder(items);
  const measured=items.map(s=>({...s,dimensionOffset:offset}));
  if(includeTotal && items.length>1) measured.push(Object.assign(bounds(items),{
    leftY:items.reduce((a,b)=>a.x<b.x?a:b).leftY,
    rightY:items.reduce((a,b)=>a.x+a.w>b.x+b.w?a:b).rightY,
    topX:items.reduce((a,b)=>a.y+a.h>b.y+b.h?a:b).topX,
    bottomX:items.reduce((a,b)=>a.y<b.y?a:b).bottomX,
    dimensionOffset:offset+Math.max(offset, fontSize*25.4/72*1.8, 3)
  }));
  if (opts.width !== false || opts.height !== false) for (const s of measured) {
    const top=s.y+s.h, base=bottom?s.y:top, sign=bottom?-1:1, yLine=base+sign*s.dimensionOffset;
    if (opts.width !== false) dimension(0, s.x, s.leftY??base, s.x+s.w, s.rightY??base, yLine, s.w, [
      [s.x, s.leftY??base, s.x, yLine], [s.x+s.w, s.rightY??base, s.x+s.w, yLine]]);
    const right=s.x+s.w, edge=left?s.x:right, side=left?-1:1, xLine=edge+side*s.dimensionOffset;
    if (opts.height !== false) dimension(1, s.bottomX??edge, s.y, s.topX??edge, s.y+s.h, xLine, s.h, [
      [s.bottomX??edge, s.y, xLine, s.y], [s.topX??edge, s.y+s.h, xLine, s.y+s.h]]);
  }
  if (opts.gaps) for (const a of ordered) {
    const right = ordered.filter(b => b.id !== a.id && b.x >= a.x + a.w - EPS && gap(a, b).y <= EPS).sort((b, c) => b.x - c.x)[0];
    const below = ordered.filter(b => b.id !== a.id && b.y + b.h <= a.y + EPS && gap(a, b).x <= EPS).sort((b, c) => c.y + c.h - b.y - b.h)[0];
    if (right) {
      const base=Math.max(a.y+a.h,right.y+right.h), yLine=base+offset;
      dimension(0, a.x+a.w, base, right.x, base, yLine, Math.max(0, right.x-a.x-a.w), [
        [a.x+a.w, base, a.x+a.w, yLine], [right.x, base, right.x, yLine]]);
    }
    if (below) {
      const base=Math.max(a.x+a.w,below.x+below.w), xLine=base+offset;
      dimension(1, base, below.y+below.h, base, a.y, xLine, Math.max(0, a.y-below.y-below.h), [
        [base, below.y+below.h, xLine, below.y+below.h], [base, a.y, xLine, a.y]]);
    }
  }
  if (!labels.length) throw new Error('没有可以标注的尺寸或相邻间距');
  // markerKey 把标注配置一并纳入：同一对象换方位/轴向/间距重标是另一组标注，共存不互相覆盖；
  // 只有完全相同的标注重复执行才同 key 替换更新（防止越标越密）。
  const markerKey=[items.map(s=>String(s.id)).sort().join(','),opts.width!==false,opts.height!==false,position,includeTotal,!!opts.gaps].join('|');
  return { kind: 'dimensions', segments, labels, dims, fontSize, color, decimals, unit, showUnit:opts.unit!=='none'&&opts.showUnit!==false, font: String(opts.font || 'Arial').slice(0, 100), sourceIds: items.map(s => s.id), markerKey, message: `已规划 ${labels.length} 个标注` };
}
module.exports = { bounds, readingOrder, gap, smartGroup, layout, fit, replace, center, selectSame, dimensions, unify, foldDegrees, alignedAngle };
