(() => {
  'use strict';

  const REQ_SOURCE = 'matas-circuits-mcp-relay';
  const RES_SOURCE = 'matas-circuits-mcp-page';
  // Autorouting runs on Tinkercad's main thread; leave room for larger circuits.
  const TIMEOUT_MS = 60000;

  let seq = 0;
  const pending = new Map();

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg.source !== RES_SOURCE || !msg.id) return;
    const entry = pending.get(msg.id);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(msg.id);
    entry.resolve(msg);
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.type !== 'matas-circuits-mcp') return false;
    const id = `mcp-${Date.now()}-${++seq}`;
    const timer = setTimeout(() => {
      pending.delete(id);
      sendResponse({ ok: false, error: 'Timed out waiting for Tinkercad bridge in page' });
    }, TIMEOUT_MS);
    pending.set(id, {
      timer,
      resolve(res) {
        sendResponse({ ok: Boolean(res.ok), result: res.result, error: res.error });
      },
    });
    window.postMessage({
      source: REQ_SOURCE,
      id,
      command: message.command,
      params: message.params || {},
    }, '*');
    return true;
  });
})();
