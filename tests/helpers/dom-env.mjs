import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '../..');

class FakeClassList {
  constructor(el) {
    this.el = el;
  }

  _tokens() {
    return (this.el.className || '').split(/\s+/).filter(Boolean);
  }

  _set(tokens) {
    this.el.className = Array.from(new Set(tokens)).join(' ');
  }

  add(...names) {
    this._set([...this._tokens(), ...names]);
  }

  remove(...names) {
    const rm = new Set(names);
    this._set(this._tokens().filter((t) => !rm.has(t)));
  }

  toggle(name, force) {
    const has = this.contains(name);
    const shouldAdd = force === undefined ? !has : Boolean(force);
    if (shouldAdd) this.add(name);
    else this.remove(name);
    return shouldAdd;
  }

  contains(name) {
    return this._tokens().includes(name);
  }
}

class FakeElement {
  constructor(tagName, attrs = {}) {
    this.tagName = tagName.toUpperCase();
    this.id = attrs.id || '';
    this.className = attrs.className || '';
    this.classList = new FakeClassList(this);
    this.dataset = { ...(attrs.dataset || {}) };
    this.attributes = new Map();
    this.style = {};
    this.hidden = Boolean(attrs.hidden);
    this.disabled = Boolean(attrs.disabled);
    this.value = attrs.value || '';
    this.type = attrs.type || '';
    this.title = '';
    this.tabIndex = 0;
    this.textContent = attrs.textContent || '';
    this.children = [];
    this.parentElement = null;
    this._listeners = new Map();
    this._innerHTML = '';

    for (const [k, v] of Object.entries(attrs.attributes || {})) {
      this.attributes.set(k, String(v));
    }
  }

  set innerHTML(html) {
    this._innerHTML = String(html);
    this.children = [];
    if (!this._innerHTML.trim()) return;

    // Minimal parser sufficient for card/modal templates used in app.js
    const classMatches = [...this._innerHTML.matchAll(/<(\w+)([^>]*)>/g)];
    for (const m of classMatches) {
      const tag = m[1];
      const attrStr = m[2] || '';
      const clsMatch = /class="([^"]*)"/.exec(attrStr);
      const hidden = /\bhidden\b/.test(attrStr);
      const child = new FakeElement(tag, {
        className: clsMatch ? clsMatch[1] : '',
        hidden,
      });
      this.appendChild(child);
    }
  }

  get innerHTML() {
    return this._innerHTML;
  }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  remove() {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
    if (name.startsWith('data-')) {
      const camel = name
        .slice(5)
        .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[camel] = String(value);
    }
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  focus() {}

  addEventListener(type, listener) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(listener);
  }

  removeEventListener(type, listener) {
    const list = this._listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(listener);
    if (idx >= 0) list.splice(idx, 1);
  }

  dispatchEvent(event) {
    const evt = {
      type: event.type,
      target: event.target || this,
      key: event.key,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      },
    };
    const listeners = [...(this._listeners.get(event.type) || [])];
    for (const fn of listeners) {
      fn.call(this, evt);
    }
    return !evt.defaultPrevented;
  }

  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click', target: this });
  }

  closest(selector) {
    let cur = this;
    while (cur) {
      if (matchesSelector(cur, selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector) {
    const found = [];
    const visit = (node) => {
      for (const child of node.children) {
        if (matchesSelector(child, selector)) found.push(child);
        visit(child);
      }
    };
    visit(this);
    return found;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

function matchesSelector(el, selector) {
  if (selector.startsWith('#')) {
    return el.id === selector.slice(1);
  }
  if (selector.startsWith('.')) {
    return el.classList.contains(selector.slice(1));
  }
  const attrEq = /^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/.exec(selector);
  if (attrEq) {
    const [, attrName, expected] = attrEq;
    if (attrName.startsWith('data-')) {
      const camel = attrName
        .slice(5)
        .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      return el.dataset[camel] === expected;
    }
    return el.getAttribute(attrName) === expected;
  }
  const attrHas = /^\[([a-zA-Z0-9_-]+)\]$/.exec(selector);
  if (attrHas) {
    const attrName = attrHas[1];
    if (attrName.startsWith('data-')) {
      const camel = attrName
        .slice(5)
        .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      return el.dataset[camel] !== undefined;
    }
    return el.getAttribute(attrName) !== null;
  }
  return el.tagName === selector.toUpperCase();
}

function createFakeDocument(htmlText) {
  const root = new FakeElement('div', { id: '__root__' });
  const byId = new Map();

  const register = (el) => {
    if (el.id) byId.set(el.id, el);
    return el;
  };

  const add = (parent, tag, attrs = {}) => {
    const el = register(new FakeElement(tag, attrs));
    parent.appendChild(el);
    return el;
  };

  add(root, 'span', { id: 'reservationCount' });
  add(root, 'span', { id: 'overlapBadge', hidden: true });
  add(root, 'div', { id: 'timeAxis' });

  for (const roomId of ['A', 'B', 'C']) {
    const col = add(root, 'div', { dataset: { room: roomId } });
    add(col, 'div', { dataset: { slotsFor: roomId } });
    add(col, 'div', { dataset: { eventsFor: roomId } });
  }

  const form = add(root, 'form', { id: 'bookingForm' });
  for (const roomId of ['A', 'B', 'C']) {
    add(form, 'button', {
      type: 'button',
      className: roomId === 'A' ? 'room-btn is-selected' : 'room-btn',
      dataset: { roomSelect: roomId },
    });
  }

  add(form, 'select', { id: 'titleSelect', value: '기획 회의' });
  add(form, 'input', { id: 'titleCustomInput', hidden: true });
  add(form, 'select', { id: 'startTimeSelect' });
  add(form, 'select', { id: 'endTimeSelect' });
  add(form, 'select', { id: 'bookerSelect', value: '이영희' });
  add(form, 'input', { id: 'bookerCustomInput', hidden: true });
  add(form, 'div', { id: 'formNotice', hidden: true });
  add(form, 'button', { id: 'submitBtn', type: 'submit' });
  add(root, 'button', { id: 'resetBtn', type: 'button' });

  const backdrop = add(root, 'div', { id: 'detailModalBackdrop', hidden: true });
  add(backdrop, 'div', { id: 'modalRoomPill' });
  add(backdrop, 'h3', { id: 'modalTitle' });
  add(backdrop, 'dd', { id: 'modalTime' });
  add(backdrop, 'dd', { id: 'modalBooker' });
  add(backdrop, 'div', { id: 'modalOverlapRow', hidden: true });
  add(backdrop, 'dd', { id: 'modalOverlapInfo' });
  add(backdrop, 'button', { id: 'modalCloseBtn', type: 'button' });
  if (htmlText.includes('id="modalDuplicateBtn"')) {
    add(backdrop, 'button', { id: 'modalDuplicateBtn', type: 'button' });
  }
  add(backdrop, 'button', { id: 'modalDeleteBtn', type: 'button' });
  add(root, 'div', { id: 'toast', hidden: true });

  const docListeners = new Map();

  return {
    root,
    getElementById(id) {
      return byId.get(id) || null;
    },
    querySelector(selector) {
      return root.querySelector(selector);
    },
    querySelectorAll(selector) {
      return root.querySelectorAll(selector);
    },
    createElement(tag) {
      return new FakeElement(tag);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatchEvent(evt) {
      for (const fn of docListeners.get(evt.type) || []) {
        fn(evt);
      }
    },
  };
}

export function createBrowserOrigin({ deliverStorageEvents = true, lockDelayMs = 0 } = {}) {
  const store = new Map();
  const tabs = new Set();
  const lockQueues = new Map();
  let autoDeliverStorage = deliverStorageEvents;
  let storageWriteError = null;

  const htmlText = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const layoutSource = fs.readFileSync(path.join(ROOT_DIR, 'layout.js'), 'utf8');
  const appSource = fs.readFileSync(path.join(ROOT_DIR, 'app.js'), 'utf8');

  function dispatchStorageToOthers(sourceTab, event) {
    if (!autoDeliverStorage) return;
    for (const tab of tabs) {
      if (tab === sourceTab) continue;
      tab._emitWindowEvent('storage', event);
    }
  }

  function requestLock(name, optionsOrCb, maybeCb) {
    const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
    const prev = lockQueues.get(name) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });
    lockQueues.set(name, prev.then(() => current));

    return prev.then(async () => {
      try {
        if (lockDelayMs > 0) {
          await new Promise((r) => setTimeout(r, lockDelayMs));
        }
        return await cb({ name, mode: 'exclusive' });
      } finally {
        release();
      }
    });
  }

  async function waitForLocks() {
    // Allow synchronous event handlers to enqueue lock requests
    await Promise.resolve();
    let drained = false;
    while (!drained) {
      const pending = Array.from(lockQueues.values());
      if (pending.length === 0) break;
      await Promise.all(pending);
      await Promise.resolve();
      const after = Array.from(lockQueues.values());
      drained =
        after.length === pending.length &&
        after.every((p, idx) => p === pending[idx]);
    }
    await new Promise((r) => setTimeout(r, 0));
  }

  function openTab({ useWebLocks = true } = {}) {
    const document = createFakeDocument(htmlText);
    const windowListeners = new Map();
    const timers = new Set();

    const tab = {
      document,
      _emitWindowEvent(type, event) {
        for (const fn of windowListeners.get(type) || []) {
          fn(event);
        }
      },
      selectRoom(roomId) {
        const btn = document.querySelector(`[data-room-select="${roomId}"]`);
        btn.click();
      },
      fillForm({ roomId, title, startTime, endTime, booker }) {
        if (roomId) this.selectRoom(roomId);
        if (title !== undefined) {
          const sel = document.getElementById('titleSelect');
          const input = document.getElementById('titleCustomInput');
          sel.value = '__custom__';
          sel.dispatchEvent({ type: 'change' });
          input.value = title;
        }
        if (startTime !== undefined) {
          const sel = document.getElementById('startTimeSelect');
          sel.value = startTime;
          sel.dispatchEvent({ type: 'change' });
        }
        if (endTime !== undefined) {
          const sel = document.getElementById('endTimeSelect');
          sel.value = endTime;
          sel.dispatchEvent({ type: 'change' });
        }
        if (booker !== undefined) {
          const sel = document.getElementById('bookerSelect');
          const input = document.getElementById('bookerCustomInput');
          sel.value = '__custom__';
          sel.dispatchEvent({ type: 'change' });
          input.value = booker;
        }
      },
      async submitBooking(params) {
        if (params) this.fillForm(params);
        const form = document.getElementById('bookingForm');
        form.dispatchEvent({ type: 'submit', target: form });
        await waitForLocks();
      },
      async deleteById(id) {
        const card = document.querySelector(`[data-id="${id}"]`);
        if (!card) throw new Error(`Card not found for id=${id}`);
        const deleteBtn = card.querySelector('.event-delete-btn');
        deleteBtn.click();
        await waitForLocks();
      },
      async reset() {
        document.getElementById('resetBtn').click();
        await waitForLocks();
      },
      getNotice() {
        const el = document.getElementById('formNotice');
        return { hidden: el.hidden, text: el.textContent, className: el.className };
      },
      getToast() {
        const el = document.getElementById('toast');
        return { hidden: el.hidden, text: el.textContent };
      },
      getRenderedIds(roomId) {
        const layer = document.querySelector(`[data-events-for="${roomId}"]`);
        return layer.children.map((c) => c.dataset.id);
      },
      cleanup() {
        for (const id of timers) clearTimeout(id);
        timers.clear();
        tabs.delete(tab);
      },
    };

    const localStorage = {
      getItem(key) {
        return store.has(key) ? store.get(key) : null;
      },
      setItem(key, value) {
        if (storageWriteError) throw storageWriteError;
        const oldValue = store.has(key) ? store.get(key) : null;
        const newValue = String(value);
        store.set(key, newValue);
        dispatchStorageToOthers(tab, { key, oldValue, newValue });
      },
      removeItem(key) {
        const existed = store.has(key);
        const oldValue = existed ? store.get(key) : null;
        store.delete(key);
        if (existed) {
          dispatchStorageToOthers(tab, { key, oldValue, newValue: null });
        }
      },
      clear() {
        store.clear();
        dispatchStorageToOthers(tab, { key: null, oldValue: null, newValue: null });
      },
    };

    const windowObj = {
      addEventListener(type, fn) {
        if (!windowListeners.has(type)) windowListeners.set(type, []);
        windowListeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = windowListeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
    };

    const sandbox = {
      window: windowObj,
      document,
      localStorage,
      navigator: useWebLocks ? { locks: { request: requestLock } } : {},
      CSS: { escape: (s) => String(s) },
      crypto: globalThis.crypto,
      Date,
      Math,
      JSON,
      Array,
      Set,
      Map,
      Promise,
      Number,
      String,
      Boolean,
      Error,
      console,
      setTimeout(fn, ms) {
        const id = setTimeout(() => {
          timers.delete(id);
          fn();
        }, ms);
        timers.add(id);
        return id;
      },
      clearTimeout(id) {
        timers.delete(id);
        clearTimeout(id);
      },
    };
    sandbox.globalThis = sandbox;
    sandbox.self = sandbox;
    windowObj.localStorage = localStorage;

    const ctx = vm.createContext(sandbox);
    vm.runInContext(layoutSource, ctx, { filename: 'layout.js' });
    windowObj.RoomLaneLayout = sandbox.RoomLaneLayout || windowObj.RoomLaneLayout;
    vm.runInContext(appSource, ctx, { filename: 'app.js' });

    tab.window = windowObj;
    tabs.add(tab);
    return tab;
  }

  return {
    openTab,
    waitForLocks,
    setDeliverStorageEvents(enabled) {
      autoDeliverStorage = enabled;
    },
    setStorageWriteError(err) {
      storageWriteError = err;
    },
    getRawStorage(key = 'roomlane_reservations_v1') {
      return store.has(key) ? store.get(key) : null;
    },
    setRawStorage(value, key = 'roomlane_reservations_v1') {
      store.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    },
    getStoredReservations(key = 'roomlane_reservations_v1') {
      const raw = store.get(key);
      return raw ? JSON.parse(raw) : null;
    },
    cleanup() {
      for (const tab of [...tabs]) tab.cleanup();
    },
  };
}
