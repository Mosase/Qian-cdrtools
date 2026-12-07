const test=require('node:test'),assert=require('node:assert/strict');
const {normalizeBlocks}=require('../electron/plugin/ocr-layout');
test('OCR row order and zero coordinate survive',()=>{
const r=normalizeBlocks([{text:'B002',x:100,y:40,h:20},{text:'A002',x:100,y:0,h:20},{text:'B001',x:0,y:40,h:20},{text:'A001',x:0,y:0,h:20}]);
assert.deepEqual(r.map(x=>x.text),['A001','A002','B001','B002']);assert.deepEqual(r.map(x=>[x.row,x.column]),[[0,0],[0,1],[1,0],[1,1]]);assert.equal(r[1].y,0);
});
