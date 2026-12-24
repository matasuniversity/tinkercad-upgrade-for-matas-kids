#!/usr/bin/env node
'use strict';

const readline = require('node:readline');
const { SharedBridge } = require('./shared.cjs');
const { TOOLS, callTool } = require('./tools.cjs');

const SERVER_INFO = {
  name: 'tinkercad-circuits-mcp',
  version: require('../package.json').version,
};
const DEFAULT_PROTOCOL = '2024-11-05';

function writeMessage(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function writeResult(id, result) {
  writeMessage({ jsonrpc: '2.0', id, result });
}

function writeError(id, code, message) {
  writeMessage({ jsonrpc: '2.0', id, error: { code, message } });
}

function createDispatcher(bridge) {
  return async function dispatch(msg) {
    if (!msg || typeof msg !== 'object') return;
    const { id, method, params } = msg;

    // Notifications have no id.
    if (id === undefined || id === null) return;

    try {
      if (method === 'initialize') {
        writeResult(id, {
          protocolVersion: params?.protocolVersion || DEFAULT_PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
          instructions: 'Start with circuits_list_projects. Use the chosen tabId for every call and the board ID as device. Stop simulation before editing. Programs can be created either as native Blockly blocks (circuits_get_blocks for revision and mode, then circuits_edit_blocks with full xml or operations, then verify by reading again) or as plain Arduino C++ (circuits_update_component code, saved in Text mode). circuits_add_wire routes wires with right angles and colors them by pin role by default (red 5V, black GND, orange 3.3V, green signals, yellow analog, blue buses). After building or changing a circuit, call circuits_autoroute (preview first when unsure) and circuits_validate_layout; autoroute adapts pitch and repairs close parallel wires automatically. Use circuits_route_wire for a single wire and circuits_organize_layout (recolors by pin role by default) only when the user asks to rearrange components.',
        });
        return;
      }
      if (method === 'ping') {
        writeResult(id, {});
        return;
      }
      if (method === 'tools/list') {
        writeResult(id, { tools: TOOLS });
        return;
      }
      if (method === 'tools/call') {
        const name = params?.name;
        const args = params?.arguments || {};
        try {
          const data = bridge.invoke ? await bridge.invoke(name, args) : await callTool(bridge, name, args);
          writeResult(id, {
            content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
          });
        } catch (err) {
          writeResult(id, {
            isError: true,
            content: [{ type: 'text', text: err?.message || String(err) }],
          });
        }
        return;
      }
      writeError(id, -32601, `Method not found: ${method}`);
    } catch (err) {
      writeError(id, -32603, err?.message || String(err));
    }
  };
}

async function main() {
  const port = Number(process.env.TINKERCAD_MCP_PORT || 47321);
  const host = process.env.TINKERCAD_MCP_HOST || '127.0.0.1';
  const bridge = new SharedBridge({ host, port });

  try {
    await bridge.start();
    if (bridge.remote) process.stderr.write("Connected to shared Tinkercad bridge\n");
    else process.stderr.write(`[tinkercad-circuits-mcp] WebSocket bridge listening on ws://${host}:${port}/ws\n`);
  } catch (err) {
    process.stderr.write(`[tinkercad-circuits-mcp] Failed to start bridge on ${host}:${port}: ${err.message}\n`);
    process.exit(1);
  }

  const dispatch = createDispatcher(bridge);
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      writeError(null, -32700, 'Parse error');
      return;
    }
    dispatch(msg);
  });

  const shutdown = async () => {
    rl.close();
    await bridge.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  rl.on('close', shutdown);
}

if (require.main === module) {
  main();
}

module.exports = { createDispatcher, SERVER_INFO };
