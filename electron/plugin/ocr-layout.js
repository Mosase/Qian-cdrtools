'use strict';
function normalizeBlocks(blocks) {
 if (!Array.isArray(blocks) || !blocks.length) throw new Error('没有文本块');
 const finite=(value,fallback)=>Number.isFinite(Number(value))?Number(value):fallback;
 const items=blocks.slice(0,5000).map((b,i)=>({text:String(b.text || '').slice(0,10000),x:finite(b.x,0),y:finite(b.y,i*30),w:Math.max(1,finite(b.w,100)),h:Math.max(1,finite(b.h,20))})).filter(b=>b.text);
 const rows=[];
 for(const b of items.sort((a,b)=>a.y-b.y||a.x-b.x)){
  let row=rows.find(r=>Math.abs(b.y-r.y)<Math.min(b.h,r.h)*0.5);
  if(!row){row={y:b.y,h:b.h,items:[]};rows.push(row);}row.items.push(b);
 }
 return rows.flatMap((r,row)=>r.items.sort((a,b)=>a.x-b.x).map((b,column)=>({...b,row,column})));
}
module.exports={normalizeBlocks};
