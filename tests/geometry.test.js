const test = require('node:test');
const assert = require('node:assert/strict');
const g = require('../electron/plugin/geometry');
const shape=(id,x,y,w=10,h=10,layer='1')=>({id,x,y,w,h,layer,type:1});
test('3 mm gap groups at 5 mm, 8 mm remains separate',()=>assert.deepEqual(g.smartGroup([shape('a',0,0),shape('b',13,0),shape('c',31,0)],{distance:5}).groups,[['a','b'],['c']]));
test('group threshold inclusive and chain connectivity',()=>assert.deepEqual(g.smartGroup([shape('a',0,0),shape('b',15,0),shape('c',30,0)],{distance:5}).groups,[['a','b','c']]));
test('never group across layers',()=>assert.equal(g.smartGroup([shape('a',0,0),shape('b',0,0,10,10,'2')],{distance:5}).groups.length,2));
test('four-direction thresholds use one side, not sum',()=>assert.equal(g.smartGroup([shape('a',0,0),shape('b',16,0)],{directional:true,right:5,left:5}).groups.length,2));
test('diagonal not connected in directional mode',()=>assert.equal(g.smartGroup([shape('a',0,0),shape('b',11,11)],{directional:true,distance:5}).groups.length,2));
test('zero gap handles touching edges',()=>assert.equal(g.smartGroup([shape('a',0,0),shape('b',10,0)],{distance:0}).groups.length,1));
test('left/right and up/down overrides read legacy options',()=>{
 // 左右=6：水平净空 6 合并；上下=3：垂直净空 4 不合并。
 assert.equal(g.smartGroup([shape('a',0,0),shape('b',16,0)],{distance:1,lr:6}).groups.length,1);
 assert.equal(g.smartGroup([shape('a',0,0),shape('b',16,0)],{distance:1,lr:5}).groups.length,2);
 assert.equal(g.smartGroup([shape('a',0,0),shape('b',0,14)],{distance:1,tb:3}).groups.length,2);
 assert.equal(g.smartGroup([shape('a',0,0),shape('b',0,14)],{distance:1,tb:4}).groups.length,1);
 // 旧配置的 left/up 键仍然生效。
 assert.equal(g.smartGroup([shape('a',0,0),shape('b',16,0)],{distance:1,left:6}).groups.length,1);
});
test('unify sets both dimensions and keeps centers',()=>{
 const r=g.unify([shape('a',0,0,20,10),shape('b',50,50,30,30)],{mode:'both',width:40,height:20});
 assert.equal(r.kind,'move');
 assert.deepEqual(r.moves[0],{id:'a',x:-10,y:-5,w:40,h:20});
 assert.deepEqual(r.moves[1],{id:'b',x:45,y:55,w:40,h:20});
});
test('unify proportional modes scale the other axis per object',()=>{
 const r=g.unify([shape('a',0,0,20,10),shape('b',0,0,30,6)],{mode:'width',width:60,height:0});
 assert.deepEqual(r.moves.map(m=>[Math.round(m.w),Math.round(m.h)]),[[60,30],[60,12]]);
 const h=g.unify([shape('a',0,0,20,10)],{mode:'height',width:60,height:5});
 assert.deepEqual([Math.round(h.moves[0].w*100)/100,h.moves[0].h],[10,5]);
});
test('unify validates required fields per mode',()=>{
 assert.throws(()=>g.unify([shape('a',0,0)],{mode:'both',width:0,height:10}),/宽度/);
 assert.throws(()=>g.unify([shape('a',0,0)],{mode:'both',width:10,height:0}),/高度/);
 assert.throws(()=>g.unify([shape('a',0,0)],{mode:'height',width:0,height:0}),/高度/);
});
test('4 by 3 includes original',()=>{const r=g.layout([shape('a',0,0)],{columns:4,rows:3,gapX:5,gapY:5});assert.equal(r.offsets.length,11);assert.deepEqual(r.offsets.at(-1),{dx:45,dy:-30});});
test('target width stretches column gap to fill exactly',()=>{
 const r=g.layout([shape('a',0,0,50,20)],{columns:4,rows:1,gapX:5,gapY:5,fitW:230});
 assert.equal(r.offsets.length,3);
 assert.deepEqual(r.offsets.map(o=>o.dx),[60,120,180]); // pitch 60 = width 50 + gap 10 → total 230
});
test('target height applies to rows only when set (lock one side)',()=>{
 const r=g.layout([shape('a',0,0,50,20)],{columns:2,rows:3,gapX:5,gapY:5,fitH:140});
 assert.deepEqual(r.offsets.map(o=>Math.round(o.dy*100)/100+0),[0,-60,-60,-120,-120]);
 assert.equal(r.offsets.find(o=>o.dy===0).dx,55); // column pitch untouched (still gapX=5)
});
test('target too small clamps to the count that fits at the set gap instead of erroring',()=>{
 // 50-wide content + 5 gap: 100 fits only 1 column → clamp to 1, keep gap 5.
 const r=g.layout([shape('a',0,0,50,20)],{columns:4,rows:1,gapX:5,gapY:5,fitW:100});
 assert.equal(r.offsets.length,0);
 assert.match(r.message,/自动排 1 列/);
 // 190 with 60-wide content and gap 10: floor(200/70)=2 columns.
 const r2=g.layout([shape('a',0,0,60,20)],{columns:4,rows:1,gapX:10,gapY:5,fitW:190});
 assert.deepEqual(r2.offsets.map(o=>o.dx),[70]);
 assert.match(r2.message,/自动排 2 列/);
});
test('arrange mode honours target width',()=>{
 const items=[shape('a',0,0,30,10),shape('b',40,0,30,10)];
 const r=g.layout(items,{mode:'arrange',columns:2,rows:1,gapX:5,gapY:5,fitW:210});
 assert.equal(Math.round(r.moves[1].x-r.moves[0].x),180);
});
test('pack mode fits as many copies as the target width allows',()=>{
 // 30 wide + 10 gap: 5 copies = 190 ≤ 200, 6 copies = 230 > 200 → 5 per row.
 const r=g.layout([shape('a',0,0,30,20)],{mode:'pack',rows:1,gapX:10,gapY:5,fitW:200});
 assert.equal(r.offsets.length,4);
 assert.deepEqual(r.offsets.map(o=>o.dx),[40,80,120,160]);
 assert.match(r.message,/每行排满 5 份/);
});
test('pack mode rejects missing target width',()=>{
 assert.throws(()=>g.layout([shape('a',0,0,30,20)],{mode:'pack',rows:1,gapX:10}),/目标宽度/);
});
test('invalid values rejected',()=>{assert.throws(()=>g.layout([shape('a',0,0)],{columns:1.5}));assert.throws(()=>g.smartGroup([],{distance:-1}));assert.throws(()=>g.layout([shape('a',0,0)],{columns:100,rows:100}));});
test('replacement three exact size modes',()=>{const s=shape('s',0,0,20,10),t=shape('t',0,0,30,30);assert.deepEqual(g.fit(s,t,'source'),{x:5,y:10,w:20,h:10});assert.deepEqual(g.fit(s,t,'fit'),{x:0,y:7.5,w:30,h:15});assert.deepEqual(g.fit(s,t,'stretch'),{x:0,y:0,w:30,h:30});});
test('source excluded from replacements',()=>{const s=shape('s',0,0);assert.equal(g.replace(s,[s,shape('t',30,0)],{}).moves.length,1);});
test('deterministic 4 into 4 reading order',()=>{const src=[shape('b',20,10),shape('d',20,-10),shape('a',0,10),shape('c',0,-10)];const dst=[shape('4',120,-10),shape('3',100,-10),shape('2',120,10),shape('1',100,10)];assert.deepEqual(g.center(src,dst,{}).moves.map(m=>[m.id,m.frameId]),[['a','1'],['b','2'],['c','3'],['d','4']]);});
test('mismatched or overlapping selections cannot enter frames',()=>{assert.throws(()=>g.center([shape('a',0,0)],[],{}));assert.throws(()=>g.center([shape('a',0,0)],[shape('a',20,0)],{}));});
test('same property matching handles unsupported data',()=>{const sample={...shape('a',0,0),fill:'red'};assert.deepEqual(g.selectSame(sample,[sample,{...shape('b',20,0),fill:'blue'}],{fields:['fill']}).ids,['a']);assert.throws(()=>g.selectSame(sample,[],{fields:['font']}));});
test('size compare modes filter greater and less against the baseline',()=>{
 const sample=shape('a',0,0,10,10),big={...shape('b',0,0,20,5)},small={...shape('c',0,0,5,15)};
 assert.deepEqual(g.selectSame(sample,[sample,big,small],{fields:['w']}).ids,['a']);
 assert.deepEqual(g.selectSame(sample,[sample,big,small],{fields:['w'],sizeCompare:'greater'}).ids,['b']);
 assert.deepEqual(g.selectSame(sample,[sample,big,small],{fields:['w'],sizeCompare:'less'}).ids,['c']);
 assert.deepEqual(g.selectSame(sample,[sample,big,small],{fields:['w','h'],sizeCompare:'greater'}).ids,[]);
});
test('size compare modes still require equal non-size properties',()=>{
 const sample={...shape('a',0,0,10,10),fill:'red'},match={...shape('b',0,0,20,20),fill:'red'},other={...shape('c',0,0,20,20),fill:'blue'};
 assert.deepEqual(g.selectSame(sample,[match,other],{fields:['fill','w'],sizeCompare:'greater'}).ids,['b']);
});
test('per-dimension compare modes apply to width and height independently',()=>{
 const sample=shape('a',0,0,10,10),big={...shape('b',0,0,20,5)},small={...shape('c',0,0,5,15)};
 assert.deepEqual(g.selectSame(sample,[sample,big,small],{fields:['w'],wCompare:'same'}).ids,['a']);
 assert.deepEqual(g.selectSame(sample,[sample,big,small],{fields:['w'],wCompare:'greater'}).ids,['b']);
 assert.deepEqual(g.selectSame(sample,[sample,big,small],{fields:['h'],hCompare:'less'}).ids,['b']);
 assert.deepEqual(g.selectSame(sample,[sample,big,small],{fields:['w','h'],wCompare:'greater',hCompare:'less'}).ids,['b']);
});
test('follow angle carries the target tilt into moves',()=>{
 // 第六轮 AB：发的是目标的**绝对**角度（targetAngle），不再是相对旋转量。差值由 native
 // 在执行的那一刻按对象的实时角度算（Bridge.cs 的 RotateTo）——记录时的源角度会过期，
 // 拿它算差值正是"入框有时候正确、有时候又失败"的来源。
 const s=shape('s',0,0,20,10),tilted={...shape('t',0,0,30,30),angle:15},flat=shape('u',0,0,30,30);
 assert.equal(g.replace(s,[tilted],{followAngle:true}).moves[0].targetAngle,15);
 assert.equal(g.replace(s,[tilted],{}).moves[0].targetAngle,undefined);
 // 目标是 0° 也要发：源对象是斜的、框是正的，就该把它摆正（原来这里是 undefined，
 // 也就是"不转"，斜的源替换进正的目标之后还是斜的）。
 assert.equal(g.replace(s,[flat],{followAngle:true}).moves[0].targetAngle,0);
 assert.equal(g.center([shape('c',0,0)],[{...shape('f',0,0,30,30),angle:-7.5}],{followAngle:true}).moves[0].targetAngle,-7.5);
 assert.equal(g.center([shape('c',0,0)],[shape('f',0,0,30,30)],{followAngle:true}).moves[0].targetAngle,0);
 // 源对象自己的角度不再参与计算：同一个框，源是 0° 还是 20°，发出去的都是框的角度。
 assert.equal(g.center([{...s,angle:20}],[tilted],{followAngle:true}).moves[0].targetAngle,15);
 assert.equal(g.center([{...s,angle:20}],[flat],{followAngle:true}).moves[0].targetAngle,0);
 assert.equal(g.center([{...s,angle:20}],[tilted],{}).moves[0].targetAngle,undefined);
});
test('follow angle keeps the content facing the way it already faces',()=>{
 // 第七轮 A1（2026-09-10 反馈"跟随角度需要分为朝上和朝下，按照读取内容计算，当前是
 // 所有都朝上计算的"）：候选角是 框角 和 框角+180，取离内容当前角度近的那个，
 // 也就是"对齐轴向所需的旋转量不超过 90°"。
 const upright=shape('up',0,0,20,10),frame=shape('f',0,0,30,30);
 const flipped={...shape('down',0,0,20,10),angle:180};
 // 朝上的内容进正框：还是朝上。
 assert.equal(g.center([upright],[frame],{followAngle:true}).moves[0].targetAngle,0);
 // 朝下的内容进正框：保持朝下（原来会被强行转正到 0）。
 assert.equal(g.center([flipped],[frame],{followAngle:true}).moves[0].targetAngle,180);
 // 朝下的内容进斜框：落在 15+180 = -165，而不是 15。
 assert.equal(g.center([flipped],[{...frame,angle:15}],{followAngle:true}).moves[0].targetAngle,-165);
 // 框自己是倒着记录的（180）而内容朝上：内容不该被翻过去。
 assert.equal(g.center([upright],[{...frame,angle:180}],{followAngle:true}).moves[0].targetAngle,0);
 // 精确替换同理，按源元素的朝向定。
 assert.equal(g.replace(upright,[{...frame,angle:180}],{followAngle:true}).moves[0].targetAngle,0);
 assert.equal(g.replace({...upright,angle:180},[frame],{followAngle:true}).moves[0].targetAngle,180);
 // 幂等：把上一轮算出来的角度当成内容的当前角度再跑一次，结果不变。
 const once=g.center([flipped],[{...frame,angle:15}],{followAngle:true}).moves[0].targetAngle;
 assert.equal(g.center([{...flipped,angle:once}],[{...frame,angle:15}],{followAngle:true}).moves[0].targetAngle,once);
 // 正好差 90° 时保持"朝上"的候选，结果是确定的（不因浮点抖动来回翻）。
 assert.equal(g.center([{...upright,angle:90}],[frame],{followAngle:true}).moves[0].targetAngle,0);
 assert.equal(g.center([{...upright,angle:-90}],[frame],{followAngle:true}).moves[0].targetAngle,0);
 // 角度归一化：370 折成 10；-190 折成 170，内容已经在 180 附近，170 就是近的那个候选。
 assert.equal(g.alignedAngle(0,370),10);
 assert.equal(g.alignedAngle(180,-190),170);
 assert.equal(g.alignedAngle(0,-190),-10);
});
test('dimension line breaks under the label and witnesses hug edge and line',()=>{
 const r=g.dimensions([shape('a',0,0,40,25)],{offset:5,fontSize:9});
 assert.equal(r.dims.length,2);
 const width=r.dims[0];
 assert.deepEqual({axis:width.axis,x1:width.x1,y1:width.y1,x2:width.x2,y2:width.y2,distance:width.distance,text:width.text},{axis:0,x1:0,y1:25,x2:40,y2:25,distance:5,text:'40 mm'});
 const seg=r.segments.filter(s=>s.dim===0);
 const witnesses=seg.filter(s=>Math.abs(s.x2-s.x1)<1e-9);
 assert.deepEqual(witnesses.map(w=>[w.y1,w.y2]),[[25,30],[25,30]]); // exact: object edge to dimension line, no 1 mm overshoot
 const line=seg.filter(s=>Math.abs(s.y1-s.y2)<1e-9&&Math.abs(s.x2-s.x1)>1e-9);
 assert.equal(line.length,2); // split around the label
 assert.ok(line.every(l=>Math.abs(l.y1-30)<1e-9));
 assert.ok(line[0].x2<20&&line[1].x1>20); // no segment under the label midpoint
 const label=r.labels.find(l=>l.dim===0);
 assert.equal(label.text,'40 mm');assert.ok(Math.abs(label.x-20)<1e-9);
});
test('short dimension keeps the label clear of the line',()=>{
 const r=g.dimensions([shape('a',0,0,4,25)],{offset:5,fontSize:9});
 const seg=r.segments.filter(s=>s.dim===0&&Math.abs(s.y1-s.y2)<1e-9);
 assert.equal(seg.length,1); // line too short to split, stays whole
 const label=r.labels.find(l=>l.dim===0);
 assert.ok(label.y>30+1); // label pushed off the line instead
});
test('width height gap independent of offset and font',()=>{const r=g.dimensions([shape('a',0,0,40,25),shape('b',43,0,10,25)],{offset:5,fontSize:9,gaps:true});assert.ok(r.labels.some(l=>l.text==='40 mm'));assert.ok(r.labels.some(l=>l.text==='25 mm'));assert.ok(r.labels.some(l=>l.text==='3 mm'));assert.equal(r.fontSize,9);const gapLabel=r.labels.find(l=>l.text==='3 mm');const gapSeg=r.segments.filter(s=>s.dim===gapLabel.dim&&Math.abs(s.y1-s.y2)<1e-9&&Math.abs(s.x2-s.x1)>1e-9);assert.equal(gapSeg.length,1);assert.ok(Math.abs(gapSeg[0].y1-30)<1e-9);});
test('dimension zero offset accepted and zero font rejected',()=>{assert.equal(g.dimensions([shape('a',0,0)],{offset:0}).segments[0].y1,10);assert.throws(()=>g.dimensions([shape('a',0,0)],{fontSize:0}));});
test('dimensions convert units, place all four corners and preserve axis choices',()=>{
 for(const position of ['top-left','top-right','bottom-left','bottom-right']){
  const r=g.dimensions([shape('a',10,20,25.4,50.8)],{unit:'in',showUnit:false,decimals:1,position,offset:3,color:'#123abc'});
  assert.deepEqual(r.labels.map(l=>l.text),['1','2']);assert.equal(r.color,'#123abc');assert.equal(r.labels[1].rotation,90);
  const widthSeg=r.segments.filter(s=>s.dim===0&&Math.abs(s.y1-s.y2)<1e-9&&Math.abs(s.x2-s.x1)>1e-9);
  const heightSeg=r.segments.filter(s=>s.dim===1&&Math.abs(s.x1-s.x2)<1e-9&&Math.abs(s.y2-s.y1)>1e-9);
  assert.ok(widthSeg.every(s=>Math.abs(s.y1-(position.startsWith('bottom')?17:73.8))<1e-9));
  assert.ok(heightSeg.every(s=>Math.abs(s.x1-(position.endsWith('left')?7:38.4))<1e-9));
 }
 assert.equal(g.dimensions([shape('a',0,0)],{width:false,height:true}).labels.length,1);
});
test('automatic dimensions are bounded and obsolete content-only setting is ignored',()=>{
 const r=g.dimensions([shape('a',0,0,1000,1000),{...shape('blank',0,0),fill:'none',outline:'none'}],{autoOffset:true,autoFont:true,contentOnly:true});
 assert.deepEqual(r.sourceIds,['a','blank']);assert.equal(r.fontSize,24);
 assert.ok(Math.abs(r.dims[0].y1-1000)<1e-9);assert.ok(Math.abs(r.dims[0].distance-30)<1e-9);
 const witnesses=r.segments.filter(s=>s.dim===0&&Math.abs(s.x2-s.x1)<1e-9);
 assert.deepEqual(witnesses.map(w=>[w.y1,w.y2]),[[1000,1030],[1000,1030]]);
 const line=r.segments.filter(s=>s.dim===0&&Math.abs(s.y1-s.y2)<1e-9);
 assert.ok(line.every(s=>Math.abs(s.y1-1030)<1e-9));
 assert.throws(()=>g.dimensions([shape('a',0,0)],{unit:'unknown'}));assert.throws(()=>g.dimensions([shape('a',0,0)],{color:'invalid'}));
});
