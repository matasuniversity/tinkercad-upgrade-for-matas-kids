'use strict';
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {ExtensionBridge} = require('./ws-bridge.cjs');


// One browser socket per port. Other stdio processes use a per-user local pipe.
class SharedBridge {
  constructor(options, tools = require('./tools.cjs')) {
    this.tools = tools;
    this.local = new ExtensionBridge(options);
    this.dir = path.join(os.homedir(), '.matas-tinkercad');
    this.marker = path.join(this.dir, this.local.port + '.pipe');
  }

  async start() {
    if (!this.starting) this.starting = this.listen().finally(() => { this.starting = null; });
    return this.starting;
  }

  async listen() {
    if (this.local.server) return;
    try {
      await this.local.start();
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
      // The other client may still be publishing the pipe.
      for (let attempt = 0; attempt < 20; attempt++) {
        try {
          this.remote = fs.readFileSync(this.marker, 'utf8');
          if (await this.request(null) === 'matas-circuits-v1') return;
        } catch { /* retry discovery, never replay a tool call */ }
        await new Promise(resolve => setTimeout(resolve, 75));
      }
      throw new Error('Port in use. Restart older Tinkercad MCP clients after updating the shared installation.');
    }
    this.remote = null;
    if (!this.local.port) return;
    fs.mkdirSync(this.dir, {recursive: true, mode: 0o700});
    const id = 'matas-' + randomUUID();
    this.pipe = process.platform === 'win32' ? '\\\\.\\pipe\\' + id : path.join(this.dir, id);
    this.ipc = http.createServer(async (req, res) => {
      try {
        if (req.method !== 'POST' || req.headers.origin) throw new Error('Invalid local request');
        let body = '';
        req.setEncoding('utf8');
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 2000000) throw new Error('Request too large');
        }
        const input = JSON.parse(body);
        const data = input ? await this.tools.callTool(this.local, input.name, input.args) : 'matas-circuits-v1';
        res.end(JSON.stringify({data}));
      } catch (error) {
        res.end(JSON.stringify({error: error.message}));
      }
    });
    await new Promise((resolve, reject) => this.ipc.once('error', reject).listen(this.pipe, resolve));
    fs.writeFileSync(this.marker, this.pipe, {mode: 0o600});
  }

  request(input) {
    return new Promise((resolve, reject) => {
      const req = http.request({socketPath: this.remote, method: 'POST', agent: false}, res => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { raw += chunk; });
        res.on('error', reject);
        res.on('end', () => {
          try {
            const result = JSON.parse(raw);
            if (result.error) throw new Error(result.error);
            resolve(result.data);
          } catch (error) { reject(error); }
        });
      });
      req.on('error', reject);
      req.setTimeout(input ? 95000 : 500, () => req.destroy(new Error('Local MCP timeout')));
      req.end(JSON.stringify(input));
    });
  }

  async invoke(name, args) {
    if (this.remote) {
      try { await this.request(null); }
      catch { await this.start(); }
    }
    if (this.remote) return this.request({name, args});
    if (name.startsWith('circuits_') && name !== 'circuits_list_projects' && this.local.port && !this.local.isConnected()) {
      await this.tools.callTool(this.local, 'circuits_list_projects');
    }
    return this.tools.callTool(this.local, name, args);
  }

  async close() {
    if (this.ipc) {
      this.ipc.close();
      if (fs.existsSync(this.marker) && fs.readFileSync(this.marker, 'utf8') === this.pipe) fs.unlinkSync(this.marker);
    }
    await this.local.close();
  }
}
module.exports = {SharedBridge};
