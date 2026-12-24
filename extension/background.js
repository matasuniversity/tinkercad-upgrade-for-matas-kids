function connectProfile(design) {
  'use strict';

  const WS_URL = design ? 'ws://127.0.0.1:47322/ws' : 'ws://127.0.0.1:47321/ws';
  const RECONNECT_MIN_MS = 1500;
  const RECONNECT_MAX_MS = 4000;
  const KEEPALIVE_MS = 20000;
  const TINKERCAD_PATTERNS = [
    'https://www.tinkercad.com/*',
    'https://editor.tinkercad.com/*',
    'https://tinkercad.com/*',
  ];

  let socket = null;
  let reconnectDelay = RECONNECT_MIN_MS;
  let reconnectTimer = null;
  let keepaliveTimer = null;

  function stopKeepalive() {
    if (keepaliveTimer) {
      clearInterval(keepaliveTimer);
      keepaliveTimer = null;
    }
  }

  function startKeepalive() {
    stopKeepalive();
    keepaliveTimer = setInterval(() => {
      if (socket && socket.readyState === WebSocket.OPEN) {
        sendJson({ type: 'ping' });
      }
    }, KEEPALIVE_MS);
  }

  async function forwardCommand(command, params = {}) {
    const list = command === (design ? 'design_list_projects' : 'list_projects');
    if (command.startsWith('design_') !== design) throw Error('Wrong MCP profile');
    if (design && !list && !Number.isInteger(params.tabId)) throw Error('3D tabId required');
    const tabs = await chrome.tabs.query({ url: TINKERCAD_PATTERNS });
    const candidates = tabs.filter(tab => params.tabId == null || tab.id === params.tabId)
      .sort((a, b) => Number(b.active) - Number(a.active));
    const ready = [];
    for (const tab of candidates) {
      const frames = await chrome.webNavigation.getAllFrames({tabId: tab.id}).catch(() => []);
      for (const frame of frames || []) {
        if (!TINKERCAD_PATTERNS.some(p => frame.url.startsWith(p.slice(0, -1)))) continue;
        const send = (command, params) => chrome.tabs.sendMessage(tab.id, {
          type: 'matas-circuits-mcp', command, params,
        }, {documentId: frame.documentId});
        const status = await send(command.startsWith('design_') ? 'design_status' : 'status', {}).catch(() => null);
        if (status?.ok && status.result?.ready) ready.push({tab, send, status});
      }
      if (!list && tab.active && ready.length) break;
    }
    if (list) {
      const projects = ready.map(({tab, status}) => ({
        tabId: tab.id, title: tab.title, url: tab.url?.split('?')[0], active: tab.active,
        ...(design ? {shapeCount:status.result.shapeCount,editable:status.result.editable} : {deviceCount: status.result.deviceCount, wireCount: status.result.wireCount,
        simulating: status.result.simulating, boards: status.result.boards}),
      }));
      return {extensionConnected: true, projects,
        reloadTabs: candidates.filter(t => (design ? /\/edit(?:[/?]|$)/ : /\/(editel|embed)(?:[/?]|$)/).test(t.url) &&
          !projects.some(p => p.tabId === t.id)).map(t => ({tabId: t.id, title: t.title}))};
    }
    if (design && ready.length !== 1) throw Error('Open a single ready 3D editor in the selected tab and reload it.');
    if (!ready.length) {
      if (command === 'status') return {extensionConnected: true, data: {ready: false},
        message: 'Open a Circuits editor and reload its tab after installing the extension.'};
      throw new Error('No ready Circuits editor. Reload the Circuits tab and retry.');
    }
    if (ready.length > 1) throw new Error('Multiple Circuits editors available. Select a single editor using tabId.');
    const {tab, send, status} = ready[0];
    const response = command === 'status' || command === 'design_status' ? status : await send(command, params);
    if (!response?.ok) throw new Error(response?.error || 'Bridge command failed');
    return {extensionConnected: true, tabId: tab.id, tabUrl: tab.url?.split('?')[0], tabTitle: tab.title, data: response.result};
  }

  function scheduleReconnect() {
    if (reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 1.5, RECONNECT_MAX_MS);
  }

  function sendJson(payload) {
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(payload));
    }
  }

  function connect() {
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
      return;
    }
    try {
      socket = new WebSocket(WS_URL);
    } catch {
      scheduleReconnect();
      return;
    }

    socket.addEventListener('open', () => {
      reconnectDelay = RECONNECT_MIN_MS;
      sendJson({ type: 'hello', client: 'tinkercad-upgrade-extension', version: chrome.runtime.getManifest().version });
      startKeepalive();
    });

    socket.addEventListener('message', async (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!msg || !msg.id || !msg.command) return;
      try {
        const result = await forwardCommand(msg.command, msg.params || {});
        sendJson({ id: msg.id, ok: true, result });
      } catch (err) {
        sendJson({ id: msg.id, ok: false, error: err?.message || String(err) });
      }
    });

    socket.addEventListener('close', () => {
      stopKeepalive();
      socket = null;
      scheduleReconnect();
    });

    socket.addEventListener('error', () => {
      try {
        socket?.close();
      } catch {
        // ignore
      }
    });
  }

  chrome.runtime.onStartup.addListener(connect);
  chrome.runtime.onInstalled.addListener(connect);
  chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
    if (changeInfo.status === 'complete' && tab?.url && /tinkercad\.com/.test(tab.url)) {
      connect();
    }
  });

  chrome.alarms.onAlarm.addListener(({name}) => {
    if (name === 'bridge') connect();
  });
  connect();
}
chrome.alarms.create('bridge', { periodInMinutes: 1 });
connectProfile(true);
connectProfile(false);
