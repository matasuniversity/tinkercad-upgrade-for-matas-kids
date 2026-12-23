/* Compare an English editor.json from Tinkercad against our local catalog.
 * The original file is used only for the audit and is never bundled. */
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const source = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(require.resolve('../extension/uk.js'), 'utf8'), context);
const { editor } = context.__matasUkCatalog;
const markers = text => text.match(/<shortcut>.*?<\/shortcut>|<\/?[a-z0-9][^>]*>|\{[^}]+\}+|%\d+|\*\*/gi) || [];
const missing = [];
for (const [key, original] of Object.entries(source)) {
  if (key.startsWith('@@') || typeof original !== 'string') continue;
  if (!Object.hasOwn(editor, key)) {
    missing.push(original);
    continue;
  }
  assert.ok(editor[key].trim(), key);
  assert.deepEqual(markers(editor[key]), markers(original), key);
}
const stale = Object.keys(editor).filter(key => !Object.hasOwn(source, key));
console.log('Translated:', Object.keys(editor).length - stale.length);
console.log('Original labels:', missing.length, missing.join(' | '));
console.log('Obsolete keys:', stale.length, stale.join(' | '));
