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
    this._value = attrs.value || '';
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

  get value() {
    return this._value;
  }

  set value(next) {
    const str = String(next ?? '');
    if (this.tagName === 'SELECT') {
      const options = this.children.filter((c) => c.tagName === 'OPTION');
      if (options.length > 0) {
        const matched = options.some((opt) => opt.value === str);
        this._value = matched ? str : '';
        return;
      }
    }
    this._value = str;
  }

  set innerHTML(html) {
    this._innerHTML = String(html);
    this.children = [];
    if (!this._innerHTML.trim()) return;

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
    if (this.tagName === 'SELECT' && child.tagName === 'OPTION' && this._value === '') {
      this._value = child.value;
    }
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

  removeAttribute(name) {
    this.attributes.delete(name);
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

function parseSelectOptions(htmlText, selectId) {
  const re = new RegExp(`<select[^>]*id="${selectId}"[^>]*>([\\s\\S]*?)<\\/select>`);
  const match = re.exec(htmlText);
  if (!match) return [];
  const opts = [];
  for (const m of match[1].matchAll(/<option[^>]*value="([^"]*)"[^>]*>([^<]*)<\/option>/g)) {
    opts.push({ value: m[1], label: m[2] });
  }
  return opts;
}

function parseElementText(htmlText, id) {
  const re = new RegExp(`id="${id}"[^>]*>([^<]*)<`);
  const match = re.exec(htmlText);
  return match ? match[1] : '';
}

function createFakeDocument(htmlText) {
  const root = new FakeElement('div', { id: '__root__' });
  const body = new FakeElement('body');
  root.appendChild(body);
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

  add(body, 'span', { id: 'reservationCount', textContent: parseElementText(htmlText, 'reservationCount') });
  add(body, 'span', { id: 'overlapBadge', hidden: true });
  if (htmlText.includes('id="readOnlyBadge"')) {
    add(body, 'span', { id: 'readOnlyBadge', textContent: parseElementText(htmlText, 'readOnlyBadge'), hidden: true });
  }
  add(body, 'div', { id: 'timeAxis' });

  for (const roomId of ['A', 'B', 'C']) {
    const col = add(body, 'div', { dataset: { room: roomId } });
    add(col, 'div', { dataset: { slotsFor: roomId } });
    add(col, 'div', { dataset: { eventsFor: roomId } });
  }

  const form = add(body, 'form', { id: 'bookingForm' });
  for (const roomId of ['A', 'B', 'C']) {
    add(form, 'button', {
      type: 'button',
      className: roomId === 'A' ? 'room-btn is-selected' : 'room-btn',
      dataset: { roomSelect: roomId },
    });
  }

  const titleSelect = add(form, 'select', { id: 'titleSelect' });
  for (const opt of parseSelectOptions(htmlText, 'titleSelect')) {
    add(titleSelect, 'option', { value: opt.value, textContent: opt.label });
  }
  titleSelect.value = '기획 회의';

  add(form, 'input', { id: 'titleCustomInput', hidden: true });
  add(form, 'select', { id: 'startTimeSelect' });
  add(form, 'select', { id: 'endTimeSelect' });

  const bookerSelect = add(form, 'select', { id: 'bookerSelect' });
  for (const opt of parseSelectOptions(htmlText, 'bookerSelect')) {
    add(bookerSelect, 'option', { value: opt.value, textContent: opt.label });
  }
  bookerSelect.value = '이영희';

  add(form, 'input', { id: 'bookerCustomInput', hidden: true });
  add(form, 'div', { id: 'formNotice', hidden: true });
  if (htmlText.includes('id="storageBlockActions"')) {
    const actions = add(form, 'div', { id: 'storageBlockActions', hidden: true });
    if (htmlText.includes('id="backupDataBtn"')) {
      add(actions, 'button', { id: 'backupDataBtn', type: 'button', textContent: parseElementText(htmlText, 'backupDataBtn') });
    }
  }
  add(form, 'button', { id: 'submitBtn', type: 'submit' });
  add(body, 'button', { id: 'resetBtn', type: 'button' });

  const backdrop = add(body, 'div', { id: 'detailModalBackdrop', hidden: true });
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
  add(body, 'div', { id: 'toast', hidden: true });

  const docListeners = new Map();

  return {
    root,
    body,
    visibilityState: 'visible',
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

function cloneValue(val) {
  if (val === undefined) return undefined;
  return structuredClone(val);
}

export function createBrowserOrigin({
  deliverStorageEvents = true,
  deliverBroadcastEvents = true,
  lockDelayMs = 0,
  idbTxDelayMs = 0,
  idbReadDelayMs = 0,
} = {}) {
  const store = new Map();
  const idbDatabases = new Map();
  const tabs = new Set();
  const broadcastChannels = new Map();
  const lockQueues = new Map();
  const pendingOps = new Set();
  const blockedLateHandles = [];

  let autoDeliverStorage = deliverStorageEvents;
  let autoDeliverBroadcast = deliverBroadcastEvents;
  let storageWriteError = null;
  let storageRemoveError = null;
  let storageReadError = null;
  let idbOpenError = null;
  let idbWriteError = null;
  let idbReadError = null;
  let nextReadDelayMs = idbReadDelayMs;

  const htmlText = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  const layoutSource = fs.readFileSync(path.join(ROOT_DIR, 'layout.js'), 'utf8');
  const appSource = fs.readFileSync(path.join(ROOT_DIR, 'app.js'), 'utf8');

  function trackOp(promise) {
    pendingOps.add(promise);
    const cleanup = () => pendingOps.delete(promise);
    promise.then(cleanup, cleanup);
    return promise;
  }

  function getOrCreateDbState(dbName) {
    if (!idbDatabases.has(dbName)) {
      idbDatabases.set(dbName, {
        name: dbName,
        version: 0,
        stores: new Map(),
        openHandles: new Set(),
        txQueue: Promise.resolve(),
      });
    }
    return idbDatabases.get(dbName);
  }

  function deleteIdbDatabaseState(dbName) {
    const existing = idbDatabases.get(dbName);
    if (existing) {
      for (const handle of [...existing.openHandles]) {
        if (typeof handle.onversionchange === 'function') {
          try {
            handle.onversionchange({ oldVersion: existing.version, newVersion: null, target: handle });
          } catch {
            // Ignore handler errors
          }
        }
      }
      for (const handle of [...existing.openHandles]) {
        handle._deleted = true;
      }
      idbDatabases.delete(dbName);
    }
  }

  function createFakeIndexedDB({ mode = 'normal', openError = null } = {}) {
    if (mode === 'unavailable') return undefined;

    return {
      deleteDatabase(dbName) {
        const req = {
          result: undefined,
          error: null,
          onsuccess: null,
          onerror: null,
          onblocked: null,
        };
        const op = new Promise((resolve) => {
          setTimeout(() => {
            deleteIdbDatabaseState(dbName);
            if (typeof req.onsuccess === 'function') {
              req.onsuccess({ target: req });
            }
            resolve();
          }, 0);
        });
        trackOp(op);
        return req;
      },

      open(dbName, version = 1) {
        if (mode === 'throw') {
          const err = openError || new Error('SecurityError: IndexedDB access denied');
          err.name = err.name || 'SecurityError';
          throw err;
        }

        const req = {
          result: null,
          error: null,
          onsuccess: null,
          onerror: null,
          onupgradeneeded: null,
          onblocked: null,
        };

        const op = new Promise((resolve) => {
          setTimeout(() => {
            const effectiveErr = mode === 'error' ? openError || new Error('IndexedDB open failed') : idbOpenError;
            if (effectiveErr) {
              req.error = effectiveErr;
              if (typeof req.onerror === 'function') {
                req.onerror({ target: req });
              }
              resolve();
              return;
            }

            const dbState = getOrCreateDbState(dbName);
            const dbHandle = {
              name: dbName,
              _closed: false,
              _deleted: false,
              _closeCount: 0,
              get version() {
                return dbState.version;
              },
              objectStoreNames: {
                contains(name) {
                  return dbState.stores.has(name);
                },
              },
              onversionchange: null,
              onclose: null,
              createObjectStore(name) {
                if (!dbState.stores.has(name)) {
                  dbState.stores.set(name, new Map());
                }
                return {};
              },
              close() {
                this._closed = true;
                this._closeCount += 1;
                dbState.openHandles.delete(this);
              },
              transaction(storeNames, txMode = 'readonly') {
                if (this._closed || this._deleted) {
                  throw Object.assign(
                    new Error('InvalidStateError: The database connection is closing.'),
                    { name: 'InvalidStateError' }
                  );
                }
                const names = Array.isArray(storeNames) ? storeNames : [storeNames];
                for (const name of names) {
                  if (!dbState.stores.has(name)) {
                    throw new Error(`Object store not found: ${name}`);
                  }
                }

                const assertActive = (tx) => {
                  if (!tx._active) {
                    throw Object.assign(
                      new Error('TransactionInactiveError: The transaction has finished or is no longer active.'),
                      { name: 'TransactionInactiveError' }
                    );
                  }
                };

                const tx = {
                  mode: txMode,
                  error: null,
                  oncomplete: null,
                  onerror: null,
                  onabort: null,
                  _aborted: false,
                  _active: true,
                  _ops: [],
                  _started: false,
                  abort() {
                    this._aborted = true;
                    this._active = false;
                  },
                  objectStore(storeName) {
                    if (!names.includes(storeName)) {
                      throw new Error(`Store ${storeName} not in transaction scope`);
                    }
                    return {
                      get(key) {
                        assertActive(tx);
                        const r = { result: undefined, error: null, onsuccess: null, onerror: null };
                        tx._ops.push({ type: 'get', storeName, key, req: r });
                        return r;
                      },
                      put(value, key) {
                        assertActive(tx);
                        if (txMode !== 'readwrite') {
                          throw new Error('ReadOnlyError');
                        }
                        const r = { result: undefined, error: null, onsuccess: null, onerror: null };
                        tx._ops.push({ type: 'put', storeName, key, value: cloneValue(value), req: r });
                        return r;
                      },
                      delete(key) {
                        assertActive(tx);
                        if (txMode !== 'readwrite') {
                          throw new Error('ReadOnlyError');
                        }
                        const r = { result: undefined, error: null, onsuccess: null, onerror: null };
                        tx._ops.push({ type: 'delete', storeName, key, req: r });
                        return r;
                      },
                    };
                  },
                };

                // End synchronous creation turn just like real IndexedDB auto-commit
                queueMicrotask(() => {
                  tx._active = false;
                });

                const readDelayForThisTx = txMode === 'readonly' ? nextReadDelayMs : 0;

                // Serialize readwrite transactions strictly across all tabs (atomic per origin)
                const runTx = async () => {
                  // Snapshot staging maps BEFORE optional readonly delivery delay so boot-vs-mutation races
                  // can faithfully simulate a stale read resolving after a newer local mutation commits.
                  const staged = new Map();
                  for (const name of names) {
                    const orig = dbState.stores.get(name);
                    const copy = new Map();
                    for (const [k, v] of orig.entries()) {
                      copy.set(k, cloneValue(v));
                    }
                    staged.set(name, copy);
                  }

                  if (readDelayForThisTx > 0) {
                    await new Promise((r) => setTimeout(r, readDelayForThisTx));
                  }
                  if (idbTxDelayMs > 0) {
                    await new Promise((r) => setTimeout(r, idbTxDelayMs));
                  }

                  try {
                    let idx = 0;
                    while (idx < tx._ops.length) {
                      if (tx._aborted) break;
                      const step = tx._ops[idx++];
                      const map = staged.get(step.storeName);

                      if (step.type === 'get') {
                        if (idbReadError) {
                          step.req.error = idbReadError;
                          tx.error = idbReadError;
                          tx._aborted = true;
                          if (typeof step.req.onerror === 'function') {
                            step.req.onerror({ target: step.req });
                          }
                          break;
                        }
                        step.req.result = map.has(step.key) ? cloneValue(map.get(step.key)) : undefined;
                        if (typeof step.req.onsuccess === 'function') {
                          tx._active = true;
                          try {
                            step.req.onsuccess({ target: step.req });
                          } finally {
                            tx._active = false;
                          }
                        }
                      } else if (step.type === 'put') {
                        if (idbWriteError) {
                          step.req.error = idbWriteError;
                          tx.error = idbWriteError;
                          tx._aborted = true;
                          if (typeof step.req.onerror === 'function') {
                            step.req.onerror({ target: step.req });
                          }
                          break;
                        }
                        map.set(step.key, cloneValue(step.value));
                        step.req.result = step.key;
                        if (typeof step.req.onsuccess === 'function') {
                          tx._active = true;
                          try {
                            step.req.onsuccess({ target: step.req });
                          } finally {
                            tx._active = false;
                          }
                        }
                      } else if (step.type === 'delete') {
                        if (idbWriteError) {
                          step.req.error = idbWriteError;
                          tx.error = idbWriteError;
                          tx._aborted = true;
                          if (typeof step.req.onerror === 'function') {
                            step.req.onerror({ target: step.req });
                          }
                          break;
                        }
                        map.delete(step.key);
                        step.req.result = undefined;
                        if (typeof step.req.onsuccess === 'function') {
                          tx._active = true;
                          try {
                            step.req.onsuccess({ target: step.req });
                          } finally {
                            tx._active = false;
                          }
                        }
                      }
                    }

                    tx._active = false;

                    if (tx._aborted) {
                      if (tx.error && typeof tx.onerror === 'function') {
                        tx.onerror({ target: tx });
                      }
                      if (typeof tx.onabort === 'function') {
                        tx.onabort({ target: tx });
                      }
                      return;
                    }

                    // Commit staged changes atomically
                    if (txMode === 'readwrite') {
                      for (const name of names) {
                        dbState.stores.set(name, staged.get(name));
                      }
                    }

                    if (typeof tx.oncomplete === 'function') {
                      tx.oncomplete({ target: tx });
                    }
                  } catch (err) {
                    tx._active = false;
                    tx.error = err;
                    tx._aborted = true;
                    if (typeof tx.onerror === 'function') {
                      tx.onerror({ target: tx });
                    }
                    if (typeof tx.onabort === 'function') {
                      tx.onabort({ target: tx });
                    }
                  }
                };

                if (txMode === 'readonly' && readDelayForThisTx > 0) {
                  // Allow readonly delayed reads to run concurrently so boot-vs-mutation races can be tested
                  const scheduled = new Promise((r) => setTimeout(r, 0)).then(runTx);
                  trackOp(scheduled);
                } else {
                  const scheduled = dbState.txQueue.then(
                    () => new Promise((r) => setTimeout(r, 0)).then(runTx),
                    () => new Promise((r) => setTimeout(r, 0)).then(runTx)
                  );
                  dbState.txQueue = scheduled.then(
                    () => undefined,
                    () => undefined
                  );
                  trackOp(scheduled);
                }

                return tx;
              },
            };

            if (mode === 'blocked-then-success') {
              blockedLateHandles.push(dbHandle);
              if (typeof req.onblocked === 'function') {
                req.onblocked({ target: req });
              }
              setTimeout(() => {
                dbState.openHandles.add(dbHandle);
                req.result = dbHandle;
                if (version > dbState.version) {
                  dbState.version = version;
                  if (typeof req.onupgradeneeded === 'function') {
                    req.onupgradeneeded({ target: req });
                  }
                }
                if (typeof req.onsuccess === 'function') {
                  req.onsuccess({ target: req });
                }
                resolve();
              }, 10);
              return;
            }

            dbState.openHandles.add(dbHandle);
            req.result = dbHandle;
            if (version > dbState.version) {
              dbState.version = version;
              if (typeof req.onupgradeneeded === 'function') {
                req.onupgradeneeded({ target: req });
              }
            }
            if (typeof req.onsuccess === 'function') {
              req.onsuccess({ target: req });
            }
            resolve();
          }, 0);
        });

        trackOp(op);
        return req;
      },
    };
  }

  function createBroadcastChannelClass() {
    return class FakeBroadcastChannel {
      constructor(name) {
        this.name = name;
        this.onmessage = null;
        this._listeners = new Set();
        this._closed = false;
        if (!broadcastChannels.has(name)) {
          broadcastChannels.set(name, new Set());
        }
        broadcastChannels.get(name).add(this);
      }

      addEventListener(type, fn) {
        if (type === 'message') this._listeners.add(fn);
      }

      removeEventListener(type, fn) {
        if (type === 'message') this._listeners.delete(fn);
      }

      postMessage(data) {
        if (this._closed || !autoDeliverBroadcast) return;
        const peers = broadcastChannels.get(this.name);
        if (!peers) return;
        const cloned = cloneValue(data);
        for (const peer of [...peers]) {
          if (peer === this || peer._closed) continue;
          const p = new Promise((resolve) => {
            setTimeout(() => {
              if (!peer._closed) {
                const evt = { data: cloneValue(cloned) };
                if (typeof peer.onmessage === 'function') peer.onmessage(evt);
                for (const fn of peer._listeners) fn(evt);
              }
              resolve();
            }, 0);
          });
          trackOp(p);
        }
      }

      close() {
        this._closed = true;
        const peers = broadcastChannels.get(this.name);
        if (peers) peers.delete(this);
      }
    };
  }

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

    const p = prev.then(async () => {
      try {
        if (lockDelayMs > 0) {
          await new Promise((r) => setTimeout(r, lockDelayMs));
        }
        return await cb({ name, mode: 'exclusive' });
      } finally {
        release();
      }
    });
    trackOp(p);
    return p;
  }

  async function waitForLocks() {
    await Promise.resolve();
    for (let round = 0; round < 50; round += 1) {
      const pendingLocks = Array.from(lockQueues.values());
      const activeOps = Array.from(pendingOps);
      if (pendingLocks.length === 0 && activeOps.length === 0) {
        await new Promise((r) => setImmediate(r));
        if (pendingOps.size === 0 && lockQueues.size === 0) break;
      } else {
        await Promise.allSettled([...pendingLocks, ...activeOps]);
        await new Promise((r) => setImmediate(r));
      }
    }
  }

  function openTab({
    useWebLocks = true,
    locksRejectError = null,
    indexedDBMode = 'normal',
    indexedDBOpenError = null,
    disableBroadcastChannel = false,
  } = {}) {
    const document = createFakeDocument(htmlText);
    const windowListeners = new Map();
    const timers = new Set();
    const createdChannels = [];
    const blobStore = new Map();
    const exportedFiles = [];
    let blobSeq = 0;

    const origCreateElement = document.createElement.bind(document);
    document.createElement = (tag) => {
      const el = origCreateElement(tag);
      if (String(tag).toLowerCase() === 'a') {
        const origClick = el.click.bind(el);
        el.click = () => {
          if (el.href && blobStore.has(el.href)) {
            exportedFiles.push({
              filename: el.download || '',
              content: blobStore.get(el.href),
            });
          }
          origClick();
        };
      }
      return el;
    };

    const FakeBlob = class FakeBlob {
      constructor(parts = [], options = {}) {
        this._content = parts.map((p) => String(p)).join('');
        this.type = options.type || '';
      }
    };

    const FakeURL = {
      createObjectURL(blob) {
        const url = `blob:roomlane-${++blobSeq}`;
        blobStore.set(url, blob && typeof blob._content === 'string' ? blob._content : String(blob ?? ''));
        return url;
      },
      revokeObjectURL(url) {
        blobStore.delete(url);
      },
    };

    const BaseBC = disableBroadcastChannel ? undefined : createBroadcastChannelClass();
    const WrappedBC = BaseBC
      ? class extends BaseBC {
          constructor(name) {
            super(name);
            createdChannels.push(this);
          }
        }
      : undefined;

    const tab = {
      document,
      _emitWindowEvent(type, event) {
        for (const fn of windowListeners.get(type) || []) {
          fn(event);
        }
      },
      async waitForReady() {
        await waitForLocks();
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
      triggerSubmitOnly(params) {
        if (params) this.fillForm(params);
        const form = document.getElementById('bookingForm');
        form.dispatchEvent({ type: 'submit', target: form });
      },
      async submitBooking(params) {
        this.triggerSubmitOnly(params);
        await waitForLocks();
      },
      async deleteById(id) {
        const card = document.querySelector(`[data-id="${id}"]`);
        if (!card) throw new Error(`Card not found for id=${id}`);
        const deleteBtn = card.querySelector('.event-delete-btn');
        deleteBtn.click();
        await waitForLocks();
      },
      async deleteViaModal(id) {
        const card = document.querySelector(`[data-id="${id}"]`);
        if (!card) throw new Error(`Card not found for id=${id}`);
        card.click();
        document.getElementById('modalDeleteBtn').click();
        await waitForLocks();
      },
      async reset() {
        document.getElementById('resetBtn').click();
        await waitForLocks();
      },
      async setVisibility(state) {
        document.visibilityState = state;
        document.dispatchEvent({ type: 'visibilitychange' });
        await waitForLocks();
      },
      getExports() {
        return exportedFiles.map((e) => ({ ...e }));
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
        for (const ch of createdChannels) ch.close();
        createdChannels.length = 0;
        tabs.delete(tab);
      },
    };

    const localStorage = {
      getItem(key) {
        if (storageReadError) throw storageReadError;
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
        if (storageRemoveError) throw storageRemoveError;
        const existed = store.has(key);
        const oldValue = existed ? store.get(key) : null;
        store.delete(key);
        if (existed) {
          dispatchStorageToOthers(tab, { key, oldValue, newValue: null });
        }
      },
      clear() {
        if (storageRemoveError) throw storageRemoveError;
        store.clear();
        dispatchStorageToOthers(tab, { key: null, oldValue: null, newValue: null });
      },
    };

    const fakeIndexedDB = createFakeIndexedDB({
      mode: indexedDBMode,
      openError: indexedDBOpenError,
    });

    const navigatorObj = locksRejectError
      ? {
          locks: {
            request() {
              return Promise.reject(locksRejectError);
            },
          },
        }
      : useWebLocks
        ? { locks: { request: requestLock } }
        : {};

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
      indexedDB: fakeIndexedDB,
      BroadcastChannel: WrappedBC,
    };

    const sandbox = {
      window: windowObj,
      document,
      localStorage,
      indexedDB: fakeIndexedDB,
      BroadcastChannel: WrappedBC,
      navigator: navigatorObj,
      CSS: { escape: (s) => String(s) },
      Blob: FakeBlob,
      URL: FakeURL,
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
      TypeError,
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
    setDeliverBroadcastEvents(enabled) {
      autoDeliverBroadcast = enabled;
    },
    setStorageWriteError(err) {
      storageWriteError = err;
    },
    setStorageRemoveError(err) {
      storageRemoveError = err;
    },
    setStorageReadError(err) {
      storageReadError = err;
    },
    setIndexedDBOpenError(err) {
      idbOpenError = err;
    },
    setIndexedDBWriteError(err) {
      idbWriteError = err;
    },
    setIndexedDBReadError(err) {
      idbReadError = err;
    },
    setIndexedDBReadDelay(ms) {
      nextReadDelayMs = ms;
    },
    async deleteIdbDatabase(dbName = 'roomlane_db_v1') {
      deleteIdbDatabaseState(dbName);
      await waitForLocks();
    },
    getBlockedLateHandles() {
      return [...blockedLateHandles];
    },
    async triggerExternalStorageChange(key, newValue) {
      const oldValue = store.has(key) ? store.get(key) : null;
      if (newValue === null || newValue === undefined) {
        store.delete(key);
        for (const tab of tabs) {
          tab._emitWindowEvent('storage', { key, oldValue, newValue: null });
        }
      } else {
        const str = typeof newValue === 'string' ? newValue : JSON.stringify(newValue);
        store.set(key, str);
        for (const tab of tabs) {
          tab._emitWindowEvent('storage', { key, oldValue, newValue: str });
        }
      }
      await waitForLocks();
    },
    getRawStorage(key = 'roomlane_reservations_v1') {
      return store.has(key) ? store.get(key) : null;
    },
    setRawStorage(value, key = 'roomlane_reservations_v1') {
      store.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    },
    getIdbRecord(dbName = 'roomlane_db_v1', storeName = 'reservations_state', key = 'current') {
      const db = idbDatabases.get(dbName);
      if (!db || !db.stores.has(storeName)) return undefined;
      const val = db.stores.get(storeName).get(key);
      return val === undefined ? undefined : cloneValue(val);
    },
    setIdbRecord(record, dbName = 'roomlane_db_v1', storeName = 'reservations_state', key = 'current') {
      const db = getOrCreateDbState(dbName);
      if (db.version < 1) db.version = 1;
      if (!db.stores.has(storeName)) db.stores.set(storeName, new Map());
      db.stores.get(storeName).set(key, cloneValue(record));
    },
    getStoredReservations(key = 'roomlane_reservations_v1') {
      const idbRec = this.getIdbRecord();
      if (idbRec && Array.isArray(idbRec.items)) {
        return idbRec.items;
      }
      const raw = store.get(key);
      return raw ? JSON.parse(raw) : null;
    },
    cleanup() {
      for (const tab of [...tabs]) tab.cleanup();
    },
  };
}
