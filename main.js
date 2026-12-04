'use strict';

const {
  app, BrowserWindow, session, Tray, Menu, Notification, shell, ipcMain,
  nativeImage, desktopCapturer, powerMonitor, safeStorage, dialog,
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile, spawn } = require('child_process');

const START_URL = 'https://myteam.mytaxprepoffice.com/';
const APP_HOST = 'myteam.mytaxprepoffice.com';
const SITE_DOMAIN = 'mytaxprepoffice.com';
const PARTITION = 'persist:myteam';
const COOKIE_LIFETIME_DAYS = 30;

// Files read by external programs (python3, paplay) are unpacked from app.asar.
const unpacked = (...p) => path.join(__dirname, ...p).replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');

const ICON = path.join(__dirname, 'assets', 'icon.png');
const TRAY_ICON = path.join(__dirname, 'assets', 'tray.png');
const TRAY_ICON_UNREAD = path.join(__dirname, 'assets', 'tray-unread.png');
const AUTOSTART_FILE = path.join(os.homedir(), '.config', 'autostart', 'myteam.desktop');

app.setName('MyTeam');
// Optional separate profile (for testing without touching the real login).
if (process.env.MYTEAM_PROFILE) app.setPath('userData', process.env.MYTEAM_PROFILE);

let win = null;
let tray = null;
let quitting = false;
let titleUnread = 0;
let unseenNotifications = 0;
const liveNotifications = new Map(); // keeps Notification objects alive so click handlers fire

// ---------- single instance ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const t = argv.find((a) => a.startsWith('--test-notification'));
    const u = argv.find((a) => a.startsWith('--test-unread='));
    if (t) sendTestNotification(t.split('=')[1]);
    else if (u) { unseenNotifications = parseInt(u.split('=')[1], 10) || 0; updateUnread(); }
    if (!t && !u) showWindow();
  });
  app.whenReady().then(init);
}

// ---------- helpers ----------
function hostOf(url) {
  try { return new URL(url).hostname; } catch { return ''; }
}
function isSiteUrl(url) {
  const h = hostOf(url);
  return h === SITE_DOMAIN || h.endsWith('.' + SITE_DOMAIN);
}
function isAppOrigin(url) {
  return hostOf(url) === APP_HOST;
}

const statePath = () => path.join(app.getPath('userData'), 'window-state.json');
function loadState() {
  try { return JSON.parse(fs.readFileSync(statePath(), 'utf8')); } catch { return {}; }
}
function saveState() {
  if (!win || win.isDestroyed()) return;
  const s = { bounds: win.getNormalBounds(), maximized: win.isMaximized() };
  try { fs.writeFileSync(statePath(), JSON.stringify(s)); } catch { /* ignore */ }
}

const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');
function loadSettings() {
  try { return { sound: 'teams', ...JSON.parse(fs.readFileSync(settingsPath(), 'utf8')) }; } catch { return { sound: 'teams' }; }
}
function saveSettings(patch) {
  const next = { ...loadSettings(), ...patch };
  try { fs.writeFileSync(settingsPath(), JSON.stringify(next, null, 2)); } catch { /* ignore */ }
  return next;
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// Tray: on a new message, blink between the normal icon and a red-dot icon for
// a few seconds, then keep a steady red dot until the window is focused.
// Swapping the icon while the tray menu is open makes the panel close the
// menu, so blinking is short, and stops at once if the menu opens.
const BLINK_MS = 10 * 1000;
let blinkTimer = null;
let blinkStopTimer = null;
let trayAcknowledged = false;
function setTrayState(state) { // 'none' | 'blink' | 'steady'
  if (!tray) return;
  if (state !== 'blink' && blinkTimer) { clearInterval(blinkTimer); blinkTimer = null; }
  if (state === 'blink' && !blinkTimer) {
    clearTimeout(blinkStopTimer);
    blinkStopTimer = setTimeout(acknowledgeTray, BLINK_MS);
    let lit = false;
    blinkTimer = setInterval(() => {
      lit = !lit;
      tray.setImage(lit ? TRAY_ICON_UNREAD : TRAY_ICON);
    }, 700);
  } else if (state === 'steady') {
    tray.setImage(TRAY_ICON_UNREAD);
  } else if (state === 'none') {
    tray.setImage(TRAY_ICON);
  }
}
function acknowledgeTray() {
  if (trayAcknowledged) return;
  trayAcknowledged = true;
  updateUnread();
}

// Dock badge: Electron only does this on Unity, so drive Ubuntu Dock directly
// through a small long-lived helper (see badge.py).
let badgeHelper = null;
function startBadgeHelper() {
  try {
    badgeHelper = spawn('python3', [unpacked('badge.py'), 'myteam.desktop'], {
      stdio: ['pipe', 'ignore', 'inherit'],
    });
    badgeHelper.on('exit', () => { badgeHelper = null; });
    badgeHelper.on('error', (err) => { console.warn('badge helper unavailable', err.message); badgeHelper = null; });
    badgeHelper.stdin.on('error', () => {});
  } catch (err) {
    console.warn('badge helper failed', err.message);
  }
}
function setDockBadge(count) {
  if (badgeHelper && badgeHelper.stdin.writable) badgeHelper.stdin.write(`${count}\n`);
}

function updateUnread() {
  const count = Math.max(titleUnread, unseenNotifications);
  app.setBadgeCount(count);
  setDockBadge(count);
  if (tray) {
    tray.setToolTip(count ? `MyTeam — ${count} unread` : 'MyTeam');
    setTrayState(!count ? 'none' : trayAcknowledged ? 'steady' : 'blink');
  }
}

// ---------- session: cookies, permissions, user agent ----------
function setupSession() {
  const ses = session.fromPartition(PARTITION);

  // Look like regular Chrome so the site doesn't treat us differently.
  const ua = ses.getUserAgent().replace(/\s(Electron|MyTeam|myteam-desktop)\/\S+/gi, '');
  ses.setUserAgent(ua);
  app.userAgentFallback = ua;

  // Session-only cookies vanish when the app quits, which looks like a "logout".
  // Re-save any session cookie from the site as a persistent cookie.
  ses.cookies.on('changed', (_e, cookie, _cause, removed) => {
    if (removed || !cookie.session) return;
    const domain = (cookie.domain || '').replace(/^\./, '');
    if (!(domain === SITE_DOMAIN || domain.endsWith('.' + SITE_DOMAIN))) return;
    const url = `https://${domain}${cookie.path || '/'}`;
    ses.cookies.set({
      url,
      name: cookie.name,
      value: cookie.value,
      domain: cookie.hostOnly ? undefined : cookie.domain,
      path: cookie.path,
      secure: cookie.secure,
      httpOnly: cookie.httpOnly,
      sameSite: cookie.sameSite,
      expirationDate: Math.floor(Date.now() / 1000) + COOKIE_LIFETIME_DAYS * 86400,
    }).catch((err) => console.warn('cookie persist failed', cookie.name, err.message));
  });
  // Write cookies to disk regularly so a crash/power loss doesn't lose them.
  setInterval(() => ses.cookies.flushStore().catch(() => {}), 60 * 1000);

  const allowed = new Set([
    'notifications', 'media', 'display-capture', 'mediaKeySystem', 'fullscreen',
    'clipboard-read', 'clipboard-sanitized-write', 'speaker-selection',
  ]);
  ses.setPermissionRequestHandler((_wc, permission, callback, details) => {
    callback(allowed.has(permission) && isSiteUrl(details.requestingUrl || ''));
  });
  ses.setPermissionCheckHandler((_wc, permission, origin) => allowed.has(permission) && isSiteUrl(origin || ''));

  // Screen sharing for calls: let the user pick a screen or window.
  ses.setDisplayMediaRequestHandler(async (_req, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
      let chosen = false;
      const menu = Menu.buildFromTemplate([
        { label: 'Share which screen / window?', enabled: false },
        { type: 'separator' },
        ...sources.map((s) => ({
          label: s.name.length > 60 ? s.name.slice(0, 57) + '…' : s.name,
          click: () => { chosen = true; callback({ video: s }); },
        })),
      ]);
      menu.on('menu-will-close', () => setTimeout(() => { if (!chosen) callback({}); }, 200));
      menu.popup({ window: win });
    } catch (err) {
      console.warn('display media failed', err);
      callback({});
    }
  });

  return ses;
}

// ---------- native notifications ----------
// Linux notification daemons usually stay silent, so play the system's own
// notification sound (from the sound theme chosen in Settings → Sound).
function resolveSystemSound(event) {
  let theme = 'Yaru';
  try {
    const out = require('child_process')
      .execFileSync('gsettings', ['get', 'org.gnome.desktop.sound', 'theme-name'], { encoding: 'utf8' });
    theme = out.trim().replace(/^'|'$/g, '') || theme;
  } catch { /* not GNOME: keep default */ }
  const dirs = [
    path.join(os.homedir(), '.local/share/sounds/__custom'),
    path.join(os.homedir(), '.local/share/sounds', theme, 'stereo'),
    path.join('/usr/share/sounds', theme, 'stereo'),
    '/usr/share/sounds/Yaru/stereo',
    '/usr/share/sounds/freedesktop/stereo',
  ];
  for (const dir of dirs) {
    for (const ext of ['.oga', '.ogg', '.wav']) {
      const f = path.join(dir, event + ext);
      if (fs.existsSync(f)) return f;
    }
  }
  return null;
}

const SOUNDS = {
  system: { label: 'System default', file: () => resolveSystemSound('message-new-instant') },
  chime: { label: 'Chime', file: () => '/usr/share/sounds/freedesktop/stereo/complete.oga' },
  teams: { label: 'Teams', file: () => unpacked('assets', 'teams-message.wav') },
  'teams-alert': { label: 'Teams alert (louder)', file: () => unpacked('assets', 'teams-meeting.wav') },
  attention: { label: 'Window attention', file: () => '/usr/share/sounds/freedesktop/stereo/window-attention.oga' },
  bell: { label: 'Bell', file: () => '/usr/share/sounds/freedesktop/stereo/bell.oga' },
  ring: { label: 'Phone ring (long)', file: () => '/usr/share/sounds/freedesktop/stereo/phone-incoming-call.oga' },
  none: { label: 'None', file: () => null },
};

let lastSoundAt = 0;
function playNotificationSound(choice = loadSettings().sound) {
  const now = Date.now();
  if (now - lastSoundAt < 1500) return; // don't stack sounds on bursts
  lastSoundAt = now;
  const file = (SOUNDS[choice] || SOUNDS.system).file();
  if (!file) return;
  execFile('paplay', [file], (err) => {
    if (err) execFile('canberra-gtk-play', ['-f', file], () => {});
  });
}

async function loadNotificationIcon(ses, iconUrl) {
  if (!iconUrl) return ICON;
  try {
    if (iconUrl.startsWith('data:')) return nativeImage.createFromDataURL(iconUrl);
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2500);
    const res = await ses.fetch(iconUrl, { signal: ctrl.signal });
    clearTimeout(t);
    if (!res.ok) return ICON;
    const img = nativeImage.createFromBuffer(Buffer.from(await res.arrayBuffer()));
    return img.isEmpty() ? ICON : img;
  } catch {
    return ICON;
  }
}

function setupNotifications(ses) {
  ipcMain.on('myteam:notify', async (event, id, title, opts = {}) => {
    const sender = event.sender;
    const key = opts.tag ? `tag:${opts.tag}` : `id:${id}`;
    const prev = liveNotifications.get(key);
    if (prev) prev.n.close();

    const n = new Notification({
      title: String(title || 'MyTeam'),
      body: String(opts.body || ''),
      icon: await loadNotificationIcon(ses, opts.icon),
      silent: true, // sound is played by playNotificationSound()
      urgency: 'normal',
      timeoutType: 'default',
    });
    liveNotifications.set(key, { n, id });

    n.on('click', () => {
      showWindow();
      if (!sender.isDestroyed()) sender.send('myteam:notification-click', id);
    });
    n.on('close', () => {
      if (liveNotifications.get(key)?.n === n) liveNotifications.delete(key);
      if (!sender.isDestroyed()) sender.send('myteam:notification-close', id);
    });
    n.show();
    if (!opts.silent) playNotificationSound();

    if (win && !win.isFocused()) {
      unseenNotifications += 1;
      trayAcknowledged = false;
      updateUnread();
      win.flashFrame(true);
    }
  });

  ipcMain.on('myteam:notification-dismiss', (_e, id) => {
    for (const [key, v] of liveNotifications) {
      if (v.id === id) { v.n.close(); liveNotifications.delete(key); }
    }
  });
}

function sendTestNotification(choice) {
  const sound = SOUNDS[choice] ? choice : loadSettings().sound;
  const n = new Notification({ title: 'MyTeam test', body: `Sound: ${SOUNDS[sound].label} 🔔`, icon: ICON, silent: true });
  n.on('click', showWindow);
  liveNotifications.set('test', { n, id: -1 });
  n.show();
  lastSoundAt = 0;
  playNotificationSound(sound);
}

// ---------- saved login (encrypted with the OS keyring) ----------
const credsPath = () => path.join(app.getPath('userData'), 'credentials.bin');
let pendingLogin = null; // { username, password, at } captured on submit, saved only after login succeeds

function canEncrypt() {
  return safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend() !== 'basic_text';
}
function loadCreds() {
  try {
    if (!canEncrypt() || !fs.existsSync(credsPath())) return null;
    return JSON.parse(safeStorage.decryptString(fs.readFileSync(credsPath())));
  } catch (err) {
    console.warn('could not read saved login', err.message);
    return null;
  }
}
function saveCreds(username, password) {
  fs.writeFileSync(credsPath(), safeStorage.encryptString(JSON.stringify({ username, password })), { mode: 0o600 });
}
function forgetCreds() {
  if (fs.existsSync(credsPath())) fs.unlinkSync(credsPath());
}

function setupSavedLogin() {
  const fromApp = (e) => isAppOrigin(e.senderFrame ? e.senderFrame.url : e.sender.getURL());

  ipcMain.handle('myteam:login:get', (e) => {
    if (!fromApp(e) || loadSettings().neverSavePassword) return null;
    return loadCreds();
  });
  ipcMain.on('myteam:login:submitted', (e, username, password) => {
    if (!fromApp(e) || !username || !password) return;
    pendingLogin = { username: String(username), password: String(password), at: Date.now() };
  });
}

// Called when the page leaves /login: the submitted credentials worked.
async function maybeOfferToSaveLogin() {
  const p = pendingLogin;
  pendingLogin = null;
  if (!p || Date.now() - p.at > 10 * 60 * 1000) return;
  if (loadSettings().neverSavePassword || !canEncrypt()) return;
  const saved = loadCreds();
  if (saved && saved.username === p.username && saved.password === p.password) return;

  const isUpdate = saved && saved.username === p.username;
  const { response } = await dialog.showMessageBox(win, {
    type: 'question',
    title: 'MyTeam',
    message: isUpdate ? 'Update saved password?' : 'Save password for MyTeam?',
    detail: `${p.username}\n\nIt is stored encrypted in your system keyring and filled in automatically next time.`,
    buttons: [isUpdate ? 'Update' : 'Save', 'Not now', 'Never'],
    defaultId: 0,
    cancelId: 1,
    icon: ICON,
  });
  if (response === 0) saveCreds(p.username, p.password);
  else if (response === 2) saveSettings({ neverSavePassword: true });
  if (tray) tray.emit('menu-refresh');
}

// ---------- autostart ----------
function launchCommand() {
  if (process.env.APPIMAGE) return `"${process.env.APPIMAGE}"`;
  return app.isPackaged
    ? `"${process.execPath}"`
    : `"${process.execPath}" "${app.getAppPath()}"`;
}
function isAutostartEnabled() {
  return fs.existsSync(AUTOSTART_FILE);
}
function setAutostart(enabled) {
  if (enabled) {
    fs.mkdirSync(path.dirname(AUTOSTART_FILE), { recursive: true });
    fs.writeFileSync(AUTOSTART_FILE, [
      '[Desktop Entry]',
      'Type=Application',
      'Name=MyTeam',
      `Exec=${launchCommand()} --hidden`,
      `Icon=${app.isPackaged && !process.env.APPIMAGE ? 'myteam' : unpacked('assets', 'icon.png')}`,
      'X-GNOME-Autostart-enabled=true',
      'X-GNOME-Autostart-Delay=5',
      '',
    ].join('\n'));
  } else if (fs.existsSync(AUTOSTART_FILE)) {
    fs.unlinkSync(AUTOSTART_FILE);
  }
}

// ---------- tray & menu ----------
function buildTray() {
  tray = new Tray(TRAY_ICON);
  tray.setToolTip('MyTeam');
  const menu = () => Menu.buildFromTemplate([
    { label: 'Open MyTeam', click: showWindow },
    { label: 'Reload', click: () => win && win.webContents.reload() },
    { type: 'separator' },
    {
      label: 'Notification sound',
      submenu: Object.entries(SOUNDS).map(([key, def]) => ({
        label: def.label,
        type: 'radio',
        checked: loadSettings().sound === key,
        click: () => { saveSettings({ sound: key }); sendTestNotification(key); },
      })),
    },
    {
      label: 'Forget saved password',
      enabled: fs.existsSync(credsPath()),
      click: () => { forgetCreds(); saveSettings({ neverSavePassword: false }); tray.emit('menu-refresh'); },
    },
    {
      label: 'Start at login',
      type: 'checkbox',
      checked: isAutostartEnabled(),
      click: (item) => { setAutostart(item.checked); tray.emit('menu-refresh'); },
    },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]);
  const setMenu = () => {
    const m = menu();
    m.on('menu-will-show', acknowledgeTray);
    tray.setContextMenu(m);
  };
  setMenu();
  tray.on('menu-refresh', setMenu);
  tray.on('click', () => (win.isVisible() && win.isFocused() ? win.hide() : showWindow()));
}

function buildAppMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'App',
      submenu: [
        { label: 'Hide to tray', accelerator: 'CmdOrCtrl+W', click: () => win && win.hide() },
        { label: 'Quit', accelerator: 'CmdOrCtrl+Q', click: () => { quitting = true; app.quit(); } },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' }, { role: 'forceReload' }, { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' },
        { role: 'togglefullscreen' }, { role: 'toggleDevTools' },
      ],
    },
  ]));
}

// ---------- window ----------
function webPrefs() {
  return {
    partition: PARTITION,
    preload: path.join(__dirname, 'preload.js'),
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    backgroundThrottling: false, // keep sockets/timers alive while hidden in tray
    spellcheck: true,
  };
}

function wireNavigation(wc) {
  wc.setWindowOpenHandler(({ url }) => {
    if (isSiteUrl(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: { icon: ICON, autoHideMenuBar: true, webPreferences: webPrefs() },
      };
    }
    if (/^(https?|mailto|tel):/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => {
    if (!isSiteUrl(url)) {
      e.preventDefault();
      if (/^(https?|mailto|tel):/i.test(url)) shell.openExternal(url);
    }
  });
  wc.on('did-create-window', (child) => wireNavigation(child.webContents));
}

function createWindow(startHidden) {
  const state = loadState();
  win = new BrowserWindow({
    width: 1280,
    height: 850,
    ...(state.bounds || {}),
    minWidth: 600,
    minHeight: 400,
    title: 'MyTeam',
    icon: ICON,
    show: false,
    autoHideMenuBar: true,
    webPreferences: webPrefs(),
  });
  if (state.maximized) win.maximize();

  win.once('ready-to-show', () => { if (!startHidden) win.show(); });
  win.on('close', (e) => {
    saveState();
    if (!quitting) { e.preventDefault(); win.hide(); }
  });
  win.on('focus', () => {
    win.flashFrame(false);
    unseenNotifications = 0;
    updateUnread();
  });
  for (const ev of ['resize', 'move']) win.on(ev, () => { clearTimeout(win._st); win._st = setTimeout(saveState, 500); });

  const wc = win.webContents;

  // Login finished once the app moves off the /login page.
  const onNavigated = (_e, url) => {
    if (pendingLogin && isAppOrigin(url) && !/^\/login/.test(new URL(url).pathname)) maybeOfferToSaveLogin();
  };
  wc.on('did-navigate', onNavigated);
  wc.on('did-navigate-in-page', onNavigated);
  wireNavigation(wc);

  // Unread count from the page title, e.g. "(3) MyTeam".
  wc.on('page-title-updated', (e, title) => {
    e.preventDefault();
    win.setTitle(title || 'MyTeam');
    const m = /\((\d+)\)/.exec(title || '');
    titleUnread = m ? parseInt(m[1], 10) : 0;
    updateUnread();
  });

  // Self-healing: reload after crashes, network failures, and sleep.
  wc.on('render-process-gone', (_e, details) => {
    console.warn('renderer gone', details.reason);
    if (details.reason !== 'clean-exit') setTimeout(() => wc.reload(), 1000);
  });
  wc.on('unresponsive', () => setTimeout(() => { if (win && !win.isDestroyed()) wc.reload(); }, 15000));
  wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3 = aborted (normal on redirects)
    console.warn('load failed', code, desc, url);
    setTimeout(() => wc.loadURL(isSiteUrl(url) ? url : START_URL), 5000);
  });

  win.loadURL(START_URL);
}

// ---------- init ----------
function init() {
  const ses = setupSession();
  setupNotifications(ses);
  setupSavedLogin();
  buildAppMenu();
  startBadgeHelper();
  createWindow(process.argv.includes('--hidden'));
  buildTray();

  powerMonitor.on('resume', () => setTimeout(() => win && win.webContents.reload(), 3000));

  app.on('before-quit', () => {
    quitting = true;
    if (badgeHelper) badgeHelper.stdin.end();
    saveState();
    session.fromPartition(PARTITION).cookies.flushStore().catch(() => {});
  });
}

// Keep running in the tray when all windows are hidden/closed.
app.on('window-all-closed', (e) => { if (!quitting) e.preventDefault(); });
