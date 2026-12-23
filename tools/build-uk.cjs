/* Create a translation-only build without the optional Circuits MCP bridge. */
const fs = require('node:fs');
const path = require('node:path');
const dir = path.resolve(__dirname, '../extension');
const {manifest_version, name, version, content_scripts} = require('../extension/manifest.json');
const script = content_scripts.find(entry => entry.js.includes('uk.js'));
const out = path.resolve(__dirname, '../scratch/uk-' + version);
fs.mkdirSync(out, {recursive: true});
for (const file of script.js) fs.copyFileSync(path.join(dir, file), path.join(out, file));
fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify({
  manifest_version, name, version,
  description: 'Українська локалізація Tinkercad, Circuits і 3D Design для MATAS Kids.',
  content_scripts: [script]
}, null, 2) + '\n');
