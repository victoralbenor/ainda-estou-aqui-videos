'use strict';

const { app, BrowserWindow, Menu, shell, session, ipcMain, desktopCapturer, clipboard, dialog } = require('electron');
const { autoUpdater } = require('electron-updater');
const { spawn, execFile } = require('child_process');
const path = require('path');

const DEFAULT_URL = 'https://ainda-estou-aqui-videos.onrender.com';
const BASE_URL = (process.env.AEA_URL || DEFAULT_URL).replace(/\/+$/, '');
const BASE_ORIGIN = new URL(BASE_URL).origin;

// Remote audio from other participants must play without a prior click.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// Keep captured frames on the GPU. Downscaling them on the CPU held high-resolution screens far below 60 fps.
app.commandLine.appendSwitch('enable-features', 'WebRtcAllowWgcUsingTexture');

// ---------- room links ----------
// Accepts any http(s) URL shaped like /r/<id> and maps it onto the configured server.
function roomUrlFrom(text) {
  try {
    const u = new URL(String(text).trim());
    if (!/^https?:$/.test(u.protocol)) return null;
    const m = u.pathname.match(/^\/r\/([A-Za-z0-9_-]{16,64})\/?$/);
    return m ? `${BASE_URL}/r/${m[1]}` : null;
  } catch {
    return null;
  }
}
const roomUrlFromArgv = (argv) => argv.map(roomUrlFrom).find(Boolean) || null;

// ---------- helper process ----------
function helperPath() {
  if (process.env.AEA_HELPER) return process.env.AEA_HELPER;
  return app.isPackaged
    ? path.join(process.resourcesPath, 'audio-helper.exe')
    : path.join(__dirname, '..', 'bin', 'audio-helper.exe');
}

function runHelper(args) {
  return new Promise((resolve, reject) => {
    execFile(helperPath(), args, { windowsHide: true, timeout: 10000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) return reject(err);
      try { resolve(JSON.parse(stdout)); } catch (e) { reject(e); }
    });
  });
}

let capture = null; // { proc, sender }

function stopCapture() {
  if (!capture) return;
  const { proc } = capture;
  capture = null;
  try { proc.stdin.end(); } catch { /* already closed */ }
  setTimeout(() => { try { proc.kill(); } catch { /* gone */ } }, 500);
}

function startCapture(sender, pid) {
  stopCapture();
  const proc = spawn(helperPath(), ['capture', String(pid)], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const cap = { proc, sender };
  capture = cap;
  let err = '';
  proc.stderr.on('data', (d) => { err = (err + d).slice(-500); });
  proc.stdout.on('data', (chunk) => {
    if (capture === cap && !sender.isDestroyed()) sender.send('aea:pcm', chunk);
  });
  proc.stdin.on('error', () => {});
  proc.on('exit', (code) => {
    if (capture === cap) capture = null;
    if (!sender.isDestroyed()) sender.send('aea:audio-ended', { code, message: err.trim() });
  });
  return new Promise((resolve) => {
    // Resolve on the first PCM data, or fail if the helper dies first.
    let settled = false;
    const done = (r) => { if (!settled) { settled = true; resolve(r); } };
    proc.stdout.once('data', () => done({ ok: true }));
    proc.once('exit', (code) => done({ ok: false, message: err.trim() || `helper saiu com código ${code}` }));
    proc.once('error', (e) => done({ ok: false, message: e.message }));
    setTimeout(() => done({ ok: true }), 3000);
  });
}

// ---------- IPC ----------
function trusted(event) {
  try { return new URL(event.senderFrame.url).origin === BASE_ORIGIN; } catch { return false; }
}

let pendingSelection = null; // { sourceId, audio: 'loopback' | 'none' }

const toJpeg = (img) => (img && !img.isEmpty() ? 'data:image/jpeg;base64,' + img.toJPEG(75).toString('base64') : null);

ipcMain.on('aea:version', (event) => { event.returnValue = app.getVersion(); });

ipcMain.handle('aea:list-sources', async (event) => {
  if (!trusted(event)) return [];
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 400, height: 225 },
    fetchWindowIcons: true,
  });
  const hwnds = sources.map((s) => /^window:(\d+):/.exec(s.id)).filter(Boolean).map((m) => m[1]);
  let owners = {};
  if (hwnds.length) { try { owners = await runHelper(['owner', ...hwnds]); } catch { /* helper missing */ } }
  return sources.map((s) => {
    const m = /^window:(\d+):/.exec(s.id);
    return {
      id: s.id,
      name: s.name,
      type: s.id.startsWith('screen:') ? 'screen' : 'window',
      thumbnail: toJpeg(s.thumbnail),
      appIcon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
      pid: m && owners[m[1]] ? owners[m[1]].pid : null,
      exe: m && owners[m[1]] ? owners[m[1]].exe : null,
    };
  });
});

ipcMain.handle('aea:list-audio-apps', async (event) => {
  if (!trusted(event)) return { ok: false, apps: [] };
  try {
    const apps = await runHelper(['list']);
    await Promise.all(apps.map(async (a) => {
      a.icon = null;
      if (!a.exe) return;
      try { a.icon = (await app.getFileIcon(a.exe, { size: 'normal' })).toDataURL(); } catch { /* no icon */ }
    }));
    apps.sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
    return { ok: true, apps };
  } catch (e) {
    return { ok: false, apps: [], message: e.message };
  }
});

ipcMain.handle('aea:select', (event, sel) => {
  if (!trusted(event) || !sel || typeof sel.sourceId !== 'string') return false;
  pendingSelection = { sourceId: sel.sourceId, audio: sel.audio === 'loopback' ? 'loopback' : 'none' };
  return true;
});

ipcMain.handle('aea:audio-start', async (event, pid) => {
  if (!trusted(event) || !Number.isInteger(pid) || pid <= 0) return { ok: false, message: 'PID inválido' };
  return startCapture(event.sender, pid);
});

ipcMain.handle('aea:audio-stop', (event) => {
  if (trusted(event)) stopCapture();
});

// ---------- updates ----------
// New versions come from GitHub Releases. They download in the background and install when the app
// closes, or right away if the user accepts the notice in the page. A running stream is never interrupted.
const UPDATE_INTERVAL = 4 * 60 * 60 * 1000; // the app often stays open for days
let updateVersion = null; // set once an update is downloaded and ready to install

function startUpdates() {
  if (!app.isPackaged) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('error', (e) => console.warn('update failed:', e && e.message));
  autoUpdater.on('update-downloaded', (info) => {
    updateVersion = info.version;
    if (win) win.webContents.send('aea:update-ready', updateVersion);
  });
  const check = () => autoUpdater.checkForUpdates()
    .then((r) => r && r.downloadPromise)
    .catch(() => { /* reported by the error event */ });
  check();
  setInterval(check, UPDATE_INTERVAL);
}

ipcMain.handle('aea:update-version', (event) => (trusted(event) ? updateVersion : null));
ipcMain.handle('aea:update-install', (event) => {
  if (trusted(event) && updateVersion) autoUpdater.quitAndInstall(true, true); // silent, then reopen
});

// ---------- window ----------
let win = null;

function loadApp(url) {
  win.loadURL(url).catch(() => { /* handled by did-fail-load */ });
}

function createWindow(initialUrl) {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 480,
    minHeight: 360,
    backgroundColor: '#0e0f12',
    title: 'Ainda Estou Aqui Videos',
    icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: ['--aea-origin=' + BASE_ORIGIN],
      backgroundThrottling: false, // keep encoding/decoding at full speed while minimized behind a game
    },
  });

  const wc = win.webContents;
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => {
    let origin = null;
    try { origin = new URL(url).origin; } catch { /* invalid */ }
    if (origin === BASE_ORIGIN) return;
    e.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });
  wc.on('did-fail-load', (_e, code, _desc, failedUrl, isMainFrame) => {
    if (!isMainFrame || code === -3 /* aborted */) return;
    win.loadFile(path.join(__dirname, 'error.html'), { query: { url: /^https?:/.test(failedUrl) ? failedUrl : BASE_URL } });
  });
  win.on('closed', () => { win = null; stopCapture(); });

  loadApp(initialUrl);
}

function openUrl(url) {
  if (!win) return createWindow(url);
  if (win.isMinimized()) win.restore();
  win.focus();
  loadApp(url);
}

function buildMenu() {
  const openClipboard = () => {
    const url = roomUrlFrom(clipboard.readText());
    if (url) openUrl(url);
    else dialog.showMessageBox(win || undefined, {
      type: 'info',
      message: 'Nenhum link de sala na área de transferência.',
      detail: 'Copie um link como ' + BASE_URL + '/r/… e tente de novo.',
    });
  };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'Sala',
      submenu: [
        { label: 'Abrir link de sala da área de transferência', accelerator: 'CmdOrCtrl+Shift+V', click: openClipboard },
        { label: 'Início', accelerator: 'CmdOrCtrl+H', click: () => openUrl(BASE_URL) },
        { label: 'Recarregar', accelerator: 'CmdOrCtrl+R', click: () => win && win.webContents.reload() },
        { type: 'separator' },
        { label: 'Sair', role: 'quit' },
      ],
    },
    {
      label: 'Exibir',
      submenu: [
        { role: 'togglefullscreen', label: 'Tela cheia' },
        { role: 'toggleDevTools', label: 'Ferramentas do desenvolvedor' },
      ],
    },
  ]));
}

// ---------- lifecycle ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => openUrl(roomUrlFromArgv(argv) || (win ? win.webContents.getURL() : BASE_URL)));

  app.whenReady().then(() => {
    const ses = session.defaultSession;

    ses.setPermissionRequestHandler((wc, permission, cb) => {
      let ok = false;
      try { ok = new URL(wc.getURL()).origin === BASE_ORIGIN; } catch { /* ignore */ }
      cb(ok && ['media', 'display-capture', 'clipboard-sanitized-write', 'fullscreen'].includes(permission));
    });

    // getDisplayMedia() in the page: hand back the source the user picked in our own picker.
    ses.setDisplayMediaRequestHandler(async (request, callback) => {
      const sel = pendingSelection;
      pendingSelection = null;
      if (!sel) return callback({});
      try {
        const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
        const video = sources.find((s) => s.id === sel.sourceId);
        if (!video) return callback({});
        if (sel.audio === 'loopback') callback({ video, audio: 'loopback' });
        else callback({ video });
      } catch {
        callback({});
      }
    }, { useSystemPicker: false });

    buildMenu();
    createWindow(roomUrlFromArgv(process.argv) || BASE_URL);
    startUpdates();
  });

  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', stopCapture);
}
