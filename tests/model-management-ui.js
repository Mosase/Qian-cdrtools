'use strict';
const assert=require('node:assert/strict');
async function run(win){const js=s=>win.webContents.executeJavaScript(s);
 await js(`activateTab('settings');activateSettingsPage('engineSettings');document.querySelector('#hubAdd').click();document.querySelector('#hubProviderName').value='Visibility test';storeHubProvider();hubDraft.providers.find(p=>p.id===hubProviderId).models=[{id:'visible-a'},{id:'hidden-b'}];renderHubProvider();window.visibilityProvider=hubProviderId;`);
 await js(`document.querySelector('#hubModels').options[1].selected=true;document.querySelector('#hubHideModels').click();persistHubProviders()`);
 assert.equal(await js(`Array.from(document.querySelector('#hub-model-ocr').options).some(o=>o.textContent==='hidden-b')`),false);
 assert.equal(await js(`Array.from(document.querySelector('#hub-model-ocr').options).some(o=>o.textContent==='visible-a')`),true);
 await js(`document.querySelector('#hubShowAllModels').click();persistHubProviders()`);
 assert.equal(await js(`Array.from(document.querySelector('#hub-model-ocr').options).some(o=>o.textContent==='hidden-b')`),true);
 await js(`document.querySelector('#hubDelete').onclick()`);
 assert.equal(await js(`bridgeSettings.modelHub.providers.some(p=>p.id===window.visibilityProvider)`),false);
 assert.equal(await js(`Array.from(document.querySelector('#hub-model-ocr').options).some(o=>o.textContent==='visible-a')`),false);
 console.log('PASS model management UI: selectively hide, restore and delete custom interface');
}
module.exports={run};
