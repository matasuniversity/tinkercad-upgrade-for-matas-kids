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
  // The keys in property lists and terminal maps are also used by the
  // simulator. Translate only the labels returned to the editor.
  function label(key) {
    if (typeof key !== 'string') return key;
    if (Object.hasOwn(uk.labels, key)) return uk.labels[key];
    const match = key.match(/^(.+?)( (?:\d+[a-zA-Z]?|[A-D]|[+-]|\d+ & \d+))$/);
    return match && Object.hasOwn(uk.labels, match[1]) ? uk.labels[match[1]] + match[2] : key;
  }

  function translateList(list) {
    if (!list || typeof list !== 'object') return;
    for (const key of Object.keys(list)) {
      const text = label(key);
      if (text !== key && typeof list[key] === 'string') list[key] = text;
    }
  }

  function translateComponents(components) {
    for (const [id, item] of Object.entries(components)) {
      if (!item || typeof item !== 'object') continue;
      if (typeof item.name === 'string' && Object.hasOwn(uk.components, id)) {
        item.name = uk.components[id];
      }
      if (typeof item.description === 'string' && Object.hasOwn(uk.descriptions, id)) {
        item.description = uk.descriptions[id];
      }
      translateList(item.terminals);
      for (const [key, prop] of Object.entries(item.properties || {})) {
        if (!prop || typeof prop !== 'object') continue;
        const name = label(key);
        if (typeof prop.name === 'string') prop.name = name !== key ? name : label(prop.name);
        translateList(prop.list);
      }
    }
  }

  function wrapDictionary(fn) {
    if (typeof fn !== 'function') return fn;
    let localized = new WeakSet();
    let messages;
    function translateBlockly() {
      const current = window.Blockly?.Msg;
      if (current && current !== messages) {
        messages = merge(current, uk.blockly);
      }
    }
    return new Proxy(fn, {
      set(target, key, value) {
        if (key === 'loadLanguage' && typeof value === 'function') {
          // Tinkercad synchronously merges another language pack into
          // the existing dictionary, including its nested objects.
          target[key] = function (...args) {
            const result = value.apply(this, args);
            localized = new WeakSet();
            messages = undefined;
            translateBlockly();
            return result;
          };
          return true;
        }
        return Reflect.set(target, key, value);
      },
      get(target, key, receiver) {
        translateBlockly();
        const value = Reflect.get(target, key, receiver);
        if (typeof value === 'string' && Object.hasOwn(uk.circuits, key)) return uk.circuits[key];
        if (value && typeof value === 'object' && !localized.has(value)) {
          if (key === '_components') translateComponents(value);
          else if (key === '_terminals' || key === '_yesNo') translateList(value);
          else return value;
          localized.add(value);
        }
        return value;
      }
    });
  }

  watch(window, 'Circuits', app => {
    if (app && typeof app === 'object') watch(app, 'localText', wrapDictionary);
    return app;
  });
})();
