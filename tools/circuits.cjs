#!/usr/bin/env node
'use strict';
// One-shot stdio MCP client for agents without a registered tool connection.
const {spawn} = require('node:child_process');
const {createInterface} = require('node:readline');
const {readFileSync} = require('node:fs');
const name = process.argv[2] || 'circuits_list_projects';
const args = JSON.parse(process.argv[3] === '-' ? readFileSync(0, 'utf8').replace(/^\uFEFF/, '') : process.argv[3] || '{}');
const design = name.startsWith('design_');
const list = design ? 'design_list_projects' : 'circuits_list_projects';
const server = spawn(process.execPath, [require.resolve(design ? '../mcp-server/design.cjs' : '../mcp-server/index.cjs')], {
  stdio: ['pipe','pipe','inherit'], windowsHide: true,
});
const lines = createInterface({input: server.stdout});
const send = (id, method, params) => server.stdin.write(JSON.stringify({jsonrpc:'2.0', id, method, params}) + '\n');
const timeout = setTimeout(() => {
  console.error('No response from MCP server.');
  process.exitCode = 1;
  server.kill();
}, 30000);
server.on('exit', code => {
  clearTimeout(timeout);
  if (code) process.exitCode = code;
});
lines.on('line', line => {
  const {id, result, error} = JSON.parse(line);
  if (error || result?.isError) {
    console.error(error?.message || result.content[0].text);
    process.exitCode = 1;
  } else if (id === 1) {
    send(undefined, 'notifications/initialized', {});
    send(2, 'tools/call', {name: list});
    return;
  } else if (id === 2 && name !== list && JSON.parse(result.content[0].text).extensionConnected) {
    send(3, 'tools/call', {name, arguments: args});
    return;
  } else {
    console.log(result.content[0].text);
    if (JSON.parse(result.content[0].text).extensionConnected === false) process.exitCode = 1;
  }
  server.stdin.end();
});
send(1, 'initialize', {protocolVersion:'2024-11-05', capabilities:{}, clientInfo:{name:'circuits-cli', version:'1'}});
