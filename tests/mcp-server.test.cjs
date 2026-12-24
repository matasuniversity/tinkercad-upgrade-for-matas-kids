const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { ExtensionBridge } = require('../mcp-server/ws-bridge.cjs');
const { TOOLS } = require('../mcp-server/tools.cjs');

test('ExtensionBridge WebSocket roundtrip and /health endpoint', async () => {
  const bridge = new ExtensionBridge({ host: '127.0.0.1', port: 0 });
  const addr = await bridge.start();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const h1 = await (await fetch(`${baseUrl}/health`)).json();
    assert.equal(h1.ok, true);
    assert.equal(h1.extensionConnected, false);

    // Connect using Node.js 22+ built-in WebSocket client.
    const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws`, { headers: { Origin: 'chrome-extension://' + 'a'.repeat(32) } });
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    ws.send(JSON.stringify({ type: 'hello', client: 'test-ext', version: '0.3.0' }));
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.command === 'get_summary') {
        ws.send(JSON.stringify({
          id: msg.id,
          ok: true,
          result: { deviceCount: 1, padding: 'x'.repeat(12000) },
        }));
      }
    });

    await new Promise((r) => setTimeout(r, 25));
    const h2 = await (await fetch(`${baseUrl}/health`)).json();
    assert.equal(h2.extensionConnected, true);

    const res = await bridge.call('get_summary', {});
    assert.equal(res.deviceCount, 1);
    assert.equal(res.padding.length, 12000);

    ws.close();
  } finally {
    await bridge.close();
  }
});

test('MCP server stdio initialize, tools/list, and tools/call', async () => {
  const serverPath = path.resolve(__dirname, '../mcp-server/index.cjs');
  const child = spawn(process.execPath, [serverPath], {
    env: { ...process.env, TINKERCAD_MCP_PORT: '0', TINKERCAD_MCP_HOST: '127.0.0.1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d) => { stderr += d; });

  const responses = new Map();
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      const resolver = responses.get(msg.id);
      if (resolver) {
        responses.delete(msg.id);
        resolver(msg);
      }
    }
  });

  function rpc(id, method, params) {
    return new Promise((resolve) => {
      responses.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  try {
    const init = await rpc(1, 'initialize', { protocolVersion: '2024-11-05' });
    assert.equal(init.result.serverInfo.name, 'tinkercad-circuits-mcp');
    assert.ok(init.result.capabilities.tools);

    const list = await rpc(2, 'tools/list', {});
    assert.equal(list.result.tools.length, TOOLS.length);
    for (const tool of ['simulation', 'list_projects', 'get_blocks', 'edit_blocks', 'block_catalog',
      'route_wire', 'autoroute', 'organize_layout', 'validate_layout']) {
      assert.ok(list.result.tools.some(t => t.name === 'circuits_' + tool));
    }
    const autoroute = list.result.tools.find(t => t.name === 'circuits_autoroute');
    assert.equal(autoroute.inputSchema.properties.spacing.default, 5);
    assert.equal(autoroute.inputSchema.properties.preview.type, 'boolean');
    assert.ok(autoroute.inputSchema.properties.recolor);
    const addWire = list.result.tools.find(t => t.name === 'circuits_add_wire');
    assert.equal(addWire.inputSchema.properties.route.default, true);
    assert.match(addWire.inputSchema.properties.color.description, /pin role/);
    assert.match(init.result.instructions, /circuits_autoroute/);
    assert.match(init.result.instructions, /circuits_organize_layout.*only when/i);
    assert.match(init.result.instructions, /native Blockly/);
    assert.match(init.result.instructions, /plain Arduino C\+\+/);
    const editBlocks = list.result.tools.find(t => t.name === 'circuits_edit_blocks');
    assert.match(editBlocks.description, /native Blockly blocks/);
    assert.match(editBlocks.description, /even when the current program is text/);
    const updateComponent = list.result.tools.find(t => t.name === 'circuits_update_component');
    assert.match(updateComponent.inputSchema.properties.code.description, /Text mode/);
    assert.match(autoroute.description, /adapts pitch and repairs close parallels/);

    const status = await rpc(3, 'tools/call', { name: 'circuits_status', arguments: {} });
    assert.equal(status.result.isError, undefined);
    assert.equal(JSON.parse(status.result.content[0].text).extensionConnected, false);

    const sumErr = await rpc(4, 'tools/call', { name: 'circuits_get_summary', arguments: {} });
    assert.equal(sumErr.result.isError, true);
    assert.match(sumErr.result.content[0].text, /not connected/i);

    assert.match(stderr, /WebSocket bridge listening/);
  } finally {
    child.stdin.end();
    await new Promise((resolve) => child.once('exit', resolve));
  }
});
