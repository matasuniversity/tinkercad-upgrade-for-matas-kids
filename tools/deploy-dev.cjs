'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const src = path.resolve(__dirname, '../extension');
const dest = path.resolve(process.argv[2] || '');
const manifest = require('../extension/manifest.json');
if (!process.argv[2] || dest === src || JSON.parse(fs.readFileSync(path.join(dest, 'manifest.json'))).name !== manifest.name) {
  throw new Error('Pass the directory of a separate unpacked Tinkercad Upgrade test copy.');
}
const revision = randomUUID();
const worker = `// ${revision}
importScripts('background.js');
async function checkBuild() {
  try {
    const file = await fetch(chrome.runtime.getURL('dev-worker.js'), {cache: 'no-store'});
    if (file.ok && (await file.text()).split('\\n')[0].trim() !== '// ${revision}') chrome.runtime.reload();
  } catch { /* Retry after the next deployment. */ }
}
chrome.alarms.onAlarm.addListener(({name}) => {
  if (name === 'bridge') checkBuild();
});
setInterval(checkBuild, 2500);
`;
function publish(file, data) {
  const target = path.join(dest, file);
  fs.writeFileSync(target + '.tmp', data);
  fs.renameSync(target + '.tmp', target);
}
for (const file of fs.readdirSync(src).filter(f => f.endsWith('.js') || f.endsWith('.png'))) {
  publish(file, fs.readFileSync(path.join(src, file)));
}
manifest.background.service_worker = 'dev-worker.js';
publish('manifest.json', JSON.stringify(manifest, null, 2));
publish('dev-worker.js', worker);
console.log(manifest.version, revision);
