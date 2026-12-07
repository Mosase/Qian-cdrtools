const {test}=require('node:test'),assert=require('node:assert/strict');const {dimensions}=require('../electron/plugin/geometry');
test('no dimension unit keeps millimetre measurement while hiding suffix',()=>{
 const objects=[{id:'a',x:0,y:0,w:42.21,h:46.67}];const result=dimensions(objects,{unit:'none',decimals:2});
 assert.equal(result.unit,'mm');assert.equal(result.showUnit,false);assert.ok(result.labels.every(l=>!l.text.includes('mm')));
 assert.deepEqual(result.labels.map(l=>l.text),['42.21','46.67']);
});
