'use strict';

const http = require('node:http');
const crypto = require('node:crypto');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeFrame(opcode, payloadBuffer) {
  const payload = Buffer.isBuffer(payloadBuffer) ? payloadBuffer : Buffer.from(payloadBuffer);
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function parseFrames(buffer, onFrame) {
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const first = buffer[offset];
    const second = buffer[offset + 1];
    const fin = (first & 0x80) !== 0;
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let payloadLen = second & 0x7f;
    let cursor = offset + 2;

    if (payloadLen === 126) {
      if (cursor + 2 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (payloadLen === 127) {
      if (cursor + 8 > buffer.length) break;
      const bigLen = buffer.readBigUInt64BE(cursor);
      if (bigLen > BigInt(16 * 1024 * 1024)) {
        throw new Error('WebSocket payload too large');
      }
      payloadLen = Number(bigLen);
      cursor += 8;
    }

    const maskLen = masked ? 4 : 0;
    if (cursor + maskLen + payloadLen > buffer.length) break;

    let maskKey = null;
    if (masked) {
      maskKey = buffer.subarray(cursor, cursor + 4);
      cursor += 4;
    }
    const payload = Buffer.from(buffer.subarray(cursor, cursor + payloadLen));
    if (masked) {
      for (let i = 0; i < payload.length; i++) {
        payload[i] ^= maskKey[i & 3];
      }
    }
    onFrame({ fin, opcode, payload });
    offset = cursor + payloadLen;
  }
  return buffer.subarray(offset);
}

class ExtensionBridge {
  constructor({ host = '127.0.0.1', port = 47321, timeoutMs = 25000 } = {}) {
    this.host = host;
    this.port = port;
    this.timeoutMs = timeoutMs;
    this.server = null;
    this.client = null;
    this.clientMeta = null;
    this.pending = new Map();
    this.seq = 0;
  }

  isConnected() {
    return Boolean(this.client && !this.client.destroyed && this.client.writable);
  }

  sendRaw(opcode, payload) {
    if (!this.isConnected()) return false;
    this.client.write(encodeFrame(opcode, payload));
    return true;
  }

  rejectAllPending(reason) {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      this.pending.delete(id);
    }
  }

  handleClientMessage(text) {
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (msg.type === 'hello') {
      this.clientMeta = { client: msg.client, version: msg.version, connectedAt: new Date().toISOString() };
      return;
    }
    if (msg.type === 'ping') {
      this.sendRaw(0x1, JSON.stringify({ type: 'pong' }));
      return;
    }
    if (!msg.id) return;
    const entry = this.pending.get(msg.id);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(msg.id);
    if (msg.ok) entry.resolve(msg.result);
    else entry.reject(new Error(msg.error || 'Extension bridge error'));
  }

  call(command, params = {}) {
    if (!this.isConnected()) {
      return Promise.reject(
        new Error('Chrome extension is not connected. Open Tinkercad Circuits in Chrome with the extension enabled.'),
      );
    }
    const id = `srv-${Date.now()}-${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for extension response to "${command}"`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      const ok = this.sendRaw(0x1, JSON.stringify({ id, command, params }));
      if (!ok) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error('Failed to send command to Chrome extension'));
      }
    });
  }

  start() {
    if (this.server) return Promise.resolve(this.address());
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        if (req.url === '/health') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({
            ok: true,
            extensionConnected: this.isConnected(),
            client: this.clientMeta,
          }));
          return;
        }
        res.writeHead(426, { 'content-type': 'text/plain' });
        res.end('Upgrade Required');
      });

      server.on('upgrade', (req, socket) => {
        if (req.url !== '/ws' || !/^chrome-extension:\/\/[a-p]{32}$/.test(req.headers.origin || '')) {
          socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
          socket.destroy();
          return;
        }
        const key = req.headers['sec-websocket-key'];
        if (!key) {
          socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
          socket.destroy();
          return;
        }
        const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
        socket.write([
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
          '',
          '',
        ].join('\r\n'));

        if (this.client && this.client !== socket) {
          try {
            this.client.destroy();
          } catch {
            // ignore
          }
          this.rejectAllPending('Extension connection replaced by a new socket');
        }

        this.client = socket;
        this.clientMeta = null;
        let buffer = Buffer.alloc(0);
        let fragments = [];

        socket.on('data', (chunk) => {
          buffer = Buffer.concat([buffer, chunk]);
          try {
            buffer = parseFrames(buffer, ({ fin, opcode, payload }) => {
              if (opcode === 0x8) {
                socket.end(encodeFrame(0x8, Buffer.alloc(0)));
                return;
              }
              if (opcode === 0x9) {
                socket.write(encodeFrame(0xa, payload));
                return;
              }
              if (opcode === 0xa) return;
              if (opcode === 0x1 || opcode === 0x0) {
                fragments.push(payload);
                if (fin) {
                  const full = Buffer.concat(fragments).toString('utf8');
                  fragments = [];
                  this.handleClientMessage(full);
                }
              }
            });
          } catch {
            socket.destroy();
          }
        });

        const cleanup = () => {
          if (this.client === socket) {
            this.client = null;
            this.clientMeta = null;
            this.rejectAllPending('Chrome extension disconnected');
          }
        };
        socket.on('close', cleanup);
        socket.on('error', cleanup);
      });

      server.on('error', reject);
      server.listen(this.port, this.host, () => {
        this.server = server;
        resolve(this.address());
      });
    });
  }

  address() {
    return this.server ? this.server.address() : null;
  }

  close() {
    this.rejectAllPending('MCP server shutting down');
    if (this.client) {
      try {
        this.client.destroy();
      } catch {
        // ignore
      }
      this.client = null;
    }
    if (!this.server) return Promise.resolve();
    return new Promise((resolve) => {
      const s = this.server;
      this.server = null;
      s.close(() => resolve());
    });
  }
}

module.exports = {
  ExtensionBridge,
  encodeFrame,
  parseFrames,
};
