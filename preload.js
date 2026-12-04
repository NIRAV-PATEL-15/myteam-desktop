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
  // Return nothing: a Set holding functions can't cross the context bridge.
  onClick: (fn) => { clickHandlers.add(fn); },
  onClose: (fn) => { closeHandlers.add(fn); },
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

// ---------- saved login: fill the form, capture what was submitted ----------
// The isolated world shares the DOM with the page, so we can read and fill
// inputs here; the page's own scripts never see the saved password object.
if (location.hostname === 'myteam.mytaxprepoffice.com') {
  const USER_SEL = 'input#Username, input[name="login-username"]';
  const PASS_SEL = 'input#password, input[name="login-password"]';
  let filledFor = null;

  function setValue(input, value) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new Event('blur', { bubbles: true }));
  }

  async function tryFill() {
    const user = document.querySelector(USER_SEL);
    const pass = document.querySelector(PASS_SEL);
    if (!user || !pass || filledFor === pass || user.value || pass.value) return;
    filledFor = pass;
    const creds = await ipcRenderer.invoke('myteam:login:get');
    if (!creds || user.value || pass.value) return;
    setValue(user, creds.username);
    setValue(pass, creds.password);
    // Put the cursor on the login button so Enter signs in.
    const form = pass.closest('form');
    const btn = form && form.querySelector('button[type="submit"], button:not([type])');
    if (btn) btn.focus();
  }

  function capture() {
    const user = document.querySelector(USER_SEL);
    const pass = document.querySelector(PASS_SEL);
    if (user && pass && user.value && pass.value) {
      ipcRenderer.send('myteam:login:submitted', user.value, pass.value);
    }
  }

  document.addEventListener('submit', capture, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target && e.target.matches && e.target.matches(`${USER_SEL}, ${PASS_SEL}`)) capture();
  }, true);
  document.addEventListener('click', (e) => {
    const btn = e.target && e.target.closest && e.target.closest('button, input[type="submit"]');
    if (btn && document.querySelector(PASS_SEL)) capture();
  }, true);

  const start = () => {
    tryFill();
    new MutationObserver(() => tryFill()).observe(document.documentElement, { childList: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
}
