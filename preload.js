'use strict';

// Bridges the page's Web Notification API to native OS notifications
// handled by the main process (reliable display, click-to-focus, tray badge).

const { contextBridge, ipcRenderer } = require('electron');

const clickHandlers = new Set();
const closeHandlers = new Set();
ipcRenderer.on('myteam:notification-click', (_e, id) => clickHandlers.forEach((fn) => fn(id)));
ipcRenderer.on('myteam:notification-close', (_e, id) => closeHandlers.forEach((fn) => fn(id)));

contextBridge.exposeInMainWorld('__myteamNative', {
  notify: (id, title, opts) => ipcRenderer.send('myteam:notify', id, title, opts),
  dismiss: (id) => ipcRenderer.send('myteam:notification-dismiss', id),
  onClick: (fn) => clickHandlers.add(fn),
  onClose: (fn) => closeHandlers.add(fn),
});

function installShim() {
  const bridge = window.__myteamNative;
  if (!bridge || window.__myteamShimInstalled) return;
  window.__myteamShimInstalled = true;

  const live = new Map();
  let seq = 0;

  function absolute(url) {
    if (!url) return '';
    try { return new URL(url, location.href).href; } catch { return ''; }
  }

  class NativeNotification extends EventTarget {
    constructor(title, options = {}) {
      super();
      this.title = String(title);
      this.body = options.body || '';
      this.tag = options.tag || '';
      this.icon = options.icon || '';
      this.data = options.data === undefined ? null : options.data;
      this.silent = !!options.silent;
      this.requireInteraction = !!options.requireInteraction;
      this.onclick = null;
      this.onshow = null;
      this.onclose = null;
      this.onerror = null;
      this._id = ++seq;
      live.set(this._id, this);
      bridge.notify(this._id, this.title, {
        body: String(this.body),
        tag: String(this.tag),
        icon: absolute(this.icon),
        silent: this.silent,
      });
      setTimeout(() => this._fire('show'), 0);
    }

    close() {
      bridge.dismiss(this._id);
    }

    _fire(type) {
      const ev = new Event(type, { cancelable: true });
      const handler = this['on' + type];
      try { if (typeof handler === 'function') handler.call(this, ev); } catch (err) { console.error(err); }
      this.dispatchEvent(ev);
      return ev;
    }

    static get permission() { return 'granted'; }
    static requestPermission(cb) {
      if (typeof cb === 'function') cb('granted');
      return Promise.resolve('granted');
    }
    static get maxActions() { return 0; }
  }

  bridge.onClick((id) => {
    const n = live.get(id);
    if (n) { window.focus(); n._fire('click'); }
  });
  bridge.onClose((id) => {
    const n = live.get(id);
    if (n) { live.delete(id); n._fire('close'); }
  });

  Object.defineProperty(window, 'Notification', {
    value: NativeNotification, writable: true, configurable: true,
  });

  // Notifications shown through a service worker registration.
  if (window.ServiceWorkerRegistration) {
    ServiceWorkerRegistration.prototype.showNotification = function (title, options) {
      new NativeNotification(title, options || {});
      return Promise.resolve();
    };
  }

  // Report notification permission as granted.
  if (navigator.permissions && navigator.permissions.query) {
    const query = navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query = (desc) => {
      if (desc && desc.name === 'notifications') {
        const status = new EventTarget();
        status.state = 'granted';
        status.name = 'notifications';
        status.onchange = null;
        return Promise.resolve(status);
      }
      return query(desc);
    };
  }
}

contextBridge.executeInMainWorld({ func: installShim });
