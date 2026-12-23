(() => {
  'use strict';
  const uk = globalThis.__matasUkCatalog;
  delete globalThis.__matasUkCatalog;
  const hosts = new Set(['www.tinkercad.com', 'editor.tinkercad.com', 'tinkercad.com']);

  function catalog(url) {
    if (!url) return;
    const { protocol, hostname, pathname } = new URL(url);
    if (protocol !== 'https:' || !hosts.has(hostname)) return;
    if (/\/assets\/i18n\/[a-z-]+\.json$/i.test(pathname)) return uk.site;
    if (/\/locales\/[a-z-]+\/editor\.json$/i.test(pathname)) return uk.editor;
  }

  function merge(data, table) {
    if (!data || typeof data !== 'object') return data;
    for (const key of Object.keys(data)) {
      if (typeof data[key] === 'string' && Object.hasOwn(table, key)) data[key] = table[key];
    }
    return data;
  }

  function translate(raw, table) {
    if (typeof raw !== 'string') return merge(raw, table);
    // Angular also accepts JSON with an anti-XSSI prefix.
    const prefix = raw.match(/^\)\]\}',?\r?\n/)?.[0] || '';
    try {
      return prefix + JSON.stringify(merge(JSON.parse(raw.slice(prefix.length)), table));
    } catch {
      return raw;
    }
  }

  const xhr = XMLHttpRequest.prototype;
  const cache = new WeakMap();
  for (const key of ['response', 'responseText']) {
    const descriptor = Object.getOwnPropertyDescriptor(xhr, key);
    Object.defineProperty(xhr, key, {
      ...descriptor,
      get() {
        const raw = descriptor.get.call(this);
        if (this.readyState !== 4 || this.status !== 200) return raw;
        const table = catalog(this.responseURL);
        if (!table) return raw;
        const prior = cache.get(this);
        if (prior?.raw === raw && prior?.table === table) return prior.value;
        const value = translate(raw, table);
        cache.set(this, { raw, table, value });
        return value;
      }
    });
  }

  const fetch = window.fetch;
  window.fetch = async function (...args) {
    const response = await fetch.apply(this, args);
    const table = response.status === 200 && catalog(response.url);
    if (!table) return response;
    const headers = new Headers(response.headers);
    headers.delete('content-encoding');
    headers.delete('content-length');
    const localized = new Response(translate(await response.text(), table), {
      headers, status: response.status, statusText: response.statusText
    });
    for (const key of ['url', 'redirected', 'type']) {
      Object.defineProperty(localized, key, { value: response[key] });
    }
    return localized;
  };

  // Circuits ships its own callable dictionary. Both English defaults and
  // subsequent language packs are assigned as properties of this function.
  function watch(target, key, wrap) {
    if (Object.hasOwn(target, key)) return;
    Object.defineProperty(target, key, {
      configurable: true,
      get: () => undefined,
      set(value) {
        Object.defineProperty(target, key, {
          configurable: true, enumerable: true, writable: true, value: wrap(value)
        });
      }
    });
  }
  watch(window, 'Circuits', app => {
    if (app && typeof app === 'object') {
      watch(app, 'localText', fn => typeof fn !== 'function' ? fn : new Proxy(fn, {
        get(target, key, receiver) {
          const value = Reflect.get(target, key, receiver);
          if (typeof value === 'string' && Object.hasOwn(uk.circuits, key)) return uk.circuits[key];
          if (key === '_components' && value) {
            for (const [id, name] of Object.entries(uk.components)) {
              if (typeof value[id]?.name === 'string') value[id].name = name;
            }
          }
          return value;
        }
      }));
    }
    return app;
  });
})();
