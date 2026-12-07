'use strict';
function imageOptions(model,size='1K'){
 const id=String(model).replace(/^models\//,'').toLowerCase();
 const flash=/gemini-3\.1-flash-image/.test(id),pro=/gemini-3-pro-image|nano-banana-pro/.test(id);
 const sizes=flash?['512','1K','2K','4K']:pro?['1K','2K','4K']:['1K'];
 if(!sizes.includes(size))throw Error('当前模型不支持所选分辨率');
 return {sizes,size,config:flash||pro?{imageConfig:{imageSize:size}}:{},outputUsd:flash?({'512':.045,'1K':.067,'2K':.101,'4K':.151}[size]):pro?({'1K':.134,'2K':.134,'4K':.24}[size]):null};
}
module.exports={imageOptions};
