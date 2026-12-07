const {test}=require('node:test'),assert=require('node:assert/strict');
const {paddleResult}=require('../electron/plugin/paddle-result');
const {dimensions}=require('../electron/plugin/geometry');
const {ocrTimeoutMs}=require('../electron/plugin/vision-api');
test('Paddle job budget is independent of the legacy hidden ten-second timeout',()=>{
 assert.equal(ocrTimeoutMs({timeoutSeconds:10},'paddle'),300000);
 assert.equal(ocrTimeoutMs({timeoutSeconds:10},'openai'),10000);
 assert.equal(ocrTimeoutMs({paddleTimeoutSeconds:180},'paddle'),180000);
 assert.equal(ocrTimeoutMs({paddleTimeoutSeconds:10},'paddle'),120000);
});
test('explicit total-size checkbox overrides the old saved overall mode',()=>{
 const items=[{id:'a',x:0,y:0,w:10,h:20},{id:'b',x:15,y:0,w:30,h:40}];
 assert.equal(dimensions(items,{overall:true,totalSize:false}).dims.length,4);
 assert.equal(dimensions(items,{overall:false,totalSize:true}).dims.length,6);
 const {cleanToolOptions}=require('../electron/plugin/store');
 assert.equal(cleanToolOptions('dimensions',{totalSize:true}).totalSize,true);
});
test('VL structured blocks are read with coordinates without duplicating markdown',()=>{
 const r=paddleResult([{layoutParsingResults:[{prunedResult:{parsing_res_list:[{block_content:'型号 A123',block_bbox:[10,20,110,50]},{block_content:'宽度 200',block_bbox:[10,60,110,80]}]},markdown:{text:'型号 A123\n宽度 200'},images:{a:'https://example.test/image'}}]}]);
 assert.equal(r.text,'型号 A123\n宽度 200');assert.deepEqual(r.blocks[0],{text:'型号 A123',x:10,y:20,w:100,h:30});assert.equal(r.blocks.length,2);
});
test('PP-OCRv6 arrays and VL markdown-only results both remain supported',()=>{
 assert.equal(paddleResult({ocrResults:[{prunedResult:{rec_texts:['中文'],rec_polys:[[[1,2],[5,2],[5,8],[1,8]]]}}]}).blocks[0].h,6);
 assert.equal(paddleResult({layoutParsingResults:[{markdown:{text:'备用文字'}}]}).text,'备用文字');
 assert.equal(paddleResult({layoutParsingResults:[{prunedResult:{parsing_res_list:[]},markdown:'可用文字'}]}).text,'可用文字');
});
test('total dimensions add outside the individual dimensions and keep gaps',()=>{
 const items=[{id:'a',x:0,y:0,w:10,h:20},{id:'b',x:15,y:0,w:30,h:40}];
 for(const position of ['top-left','top-right','bottom-left','bottom-right']){
  const r=dimensions(items,{overall:true,gaps:true,offset:5,position});
  assert.equal(r.dims.length,7);assert.deepEqual(r.dims.map(d=>d.text),['10 mm','20 mm','30 mm','40 mm','45 mm','40 mm','5 mm']);
  assert.ok(position.startsWith('top')?r.dims[4].textY>r.dims[2].textY:r.dims[4].textY<r.dims[2].textY);
 }
 assert.equal(dimensions(items,{overall:true,height:false}).dims.length,3);
 assert.equal(dimensions([items[0]],{overall:true}).dims.length,2);
});
