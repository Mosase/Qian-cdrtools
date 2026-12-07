'use strict';
// PP-OCR returns rec_texts/rec_boxes; VL returns parsing_res_list/block_content.
// Prefer structured text over markdown to avoid duplicate text and image URLs.
function paddleResult(data) {
 const blocks=[],texts=[];
 function add(text,box){
  if(typeof text!=='string'||!text.trim())return;
  texts.push(text);
  if(!Array.isArray(box))return;
  const xs=Array.isArray(box[0])?box.map(p=>p[0]):[box[0],box[2]];
  const ys=Array.isArray(box[0])?box.map(p=>p[1]):[box[1],box[3]];
  if(![...xs,...ys].every(Number.isFinite))return;
  blocks.push({text,x:Math.min(...xs),y:Math.min(...ys),w:Math.max(...xs)-Math.min(...xs),h:Math.max(...ys)-Math.min(...ys)});
 }
 function walk(value){
  if(Array.isArray(value)){value.forEach(walk);return;}
  if(!value||typeof value!=='object')return;
  if(Array.isArray(value.parsing_res_list)&&value.parsing_res_list.length){value.parsing_res_list.forEach(walk);return;}
  if(typeof value.block_content==='string'){add(value.block_content,value.block_bbox);return;}
  if(Array.isArray(value.rec_texts)&&value.rec_texts.length){const boxes=value.rec_boxes||value.rec_polys||value.dt_polys||[];value.rec_texts.forEach((t,i)=>add(t,boxes[i]));return;}
  if(value.prunedResult){const before=texts.length;walk(value.prunedResult);if(texts.length>before)return;}
  const markdown=typeof value.markdown==='string'?value.markdown:value.markdown?.text;
  if(typeof markdown==='string'&&markdown.trim()){add(markdown);return;}
  if(typeof value.text==='string'){add(value.text);return;}
  if(typeof value.words==='string'){add(value.words);return;}
  for(const [key,child] of Object.entries(value))if(!['prunedResult','images','inputImage','outputImages'].includes(key))walk(child);
 }
 walk(data);return {text:texts.join('\n').trim(),blocks};
}
module.exports={paddleResult};
