const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {SharedBridge} = require('../mcp-server/shared.cjs');

test('two MCP clients share one extension connection and recover when first closes', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matas-test-'));
  const net = require('node:net');
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0,'127.0.0.1',resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const clients = [1,2].map(() => {
    const client = new SharedBridge({port});
    client.dir = dir;
    client.marker = path.join(dir, 'port.pipe');
    return client;
  });
  t.after(async () => {
    for (const client of clients) await client.close();
    fs.rmSync(dir, {recursive:true,force:true});
  });
  const [first, second] = clients;
  await first.start();
  await second.start();
  assert.equal(second.remote, first.pipe);
  first.local.isConnected = () => true;
  first.local.call = async (command, args) => ({command,args});
  assert.deepEqual(await second.invoke('circuits_get_blocks',{tabId:123}), {command:'get_blocks',args:{tabId:123}});
  await first.close();
  second.local.isConnected = () => true;
  second.local.call = async () => 'new owner';
  assert.equal(await second.invoke('circuits_status',{}),'new owner');
  assert.equal(second.remote,null);
});
