'use strict';
// Fast start: cache compiled JavaScript between launches (Node 22 in Electron 35), and only load the heavy parts
// (tweak engine, hardware scan, watchers) after the window has been created, so the window appears immediately.
try { require('node:module').enableCompileCache?.(); } catch { /* older runtime: just slower */ }
const { app, BrowserWindow, ipcMain, shell, nativeTheme } = require('electron');
const path = require('path');
const Store = require('./store');
const background = require('./background-task');
const lazy = (load) => { let m = null; return () => (m ||= load()); };
const ipc = lazy(() => require('./ipc'));
const upd = lazy(() => require('./updater'));
const exec = lazy(() => require('./core/exec'));
const isBusy = () => ipc().isBusy();

const BACKGROUND = process.argv.includes(background.FLAG);

// One copy of the app at a time: a second launch just focuses the window we already have.
if (!app.requestSingleInstanceLock()) {
  app.exit(0); // (a hidden background run exits here too when the app is already open: the app updates itself)
} else if (BACKGROUND) {
  // Hidden background updater: started with the device (and every 6 hours). No window, no tray; it checks for a new
  // version, installs it silently and exits. If the user opens Woof Tweaks meanwhile, hand over to the normal app.
  const store = new Store('woof-tweaks-config');
  app.on('second-instance', () => { app.relaunch({ args: process.argv.slice(1).filter((a) => a !== background.FLAG) }); app.exit(0); });
  app.on('window-all-closed', () => {});
  app.whenReady().then(() => {
    if (process.platform === 'darwin' && app.dock) app.dock.hide();
    background.ensureBackgroundTask(app).catch(() => {});
    upd().runHeadless(store);
  });
} else {
  const store = new Store('woof-tweaks-config');
  let win = null;
  let quitting = false; // set once we've decided to quit, so close/before-quit don't loop
  let finishing = false; // a change was running when the user quit; we're waiting for it

  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  function createWindow() {
    const bounds = store.get('windowBounds', {});
    win = new BrowserWindow({
      width: bounds.width || 1180,
      height: bounds.height || 760,
      x: bounds.x, y: bounds.y,
      minWidth: 820,
      minHeight: 560,
      title: 'Woof Tweaks',
      backgroundColor: '#f3f3f1', // same paper white as the app, so there is no flash while it paints
      titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    win.removeMenu();

    const rendererDir = app.isPackaged ? path.join(process.resourcesPath, 'renderer') : path.join(__dirname, 'renderer');
    win.loadFile(path.join(rendererDir, 'index.html'));
    win.once('ready-to-show', () => {
      win.show();
      if (!app.isPackaged) console.log(`[startup] window visible ${Math.round(process.uptime() * 1000)} ms after launch`);
    });

    // Links open in the real browser; the app window never navigates away.
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https:\/\//.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (e) => e.preventDefault());

    win.on('close', (e) => {
      try { if (!win.isMinimized() && !win.isMaximized()) store.set('windowBounds', win.getBounds()); } catch { /* ignore */ }
      // Clicking X quits the whole app on every platform. If a change is mid-way, finish it first.
      if (!quitting && isBusy()) {
        e.preventDefault();
        finishSafelyThenQuit();
      }
    });
    win.on('closed', () => { win = null; app.quit(); }); // also closes the overlay window, if open
  }

  function finishSafelyThenQuit() {
    if (finishing) return;
    finishing = true;
    try { if (isBusy() && win) win.webContents.send('app:finishing'); } catch { /* window may be gone */ }
    // Let a running change finish (never kill it half-way), then undo anything the Game Mode Watcher applied.
    ipc().waitIdle(120_000).then(() => ipc().beforeQuit()).finally(() => { quitting = true; app.quit(); });
  }

  app.whenReady().then(() => {
    nativeTheme.themeSource = 'light';
    // Window first (its renderer process starts loading straight away), then the main-process API. Both happen in
    // the same tick, so every IPC handler exists before the page can call it.
    createWindow();
    ipc().registerIPC(ipcMain, store, () => win);
    upd().initUpdater(() => win, store, { isBusy, gameActive: () => !!require('./core/watcher').status().active });
    setTimeout(() => background.ensureBackgroundTask(app).catch(() => {}), 4000); // the hidden updater; not on the startup path
  });

  // Closing the last window quits — on macOS too (no "stay alive in the Dock with no windows").
  app.on('window-all-closed', () => app.quit());

  app.on('before-quit', (e) => {
    if (quitting) return;
    e.preventDefault();
    finishSafelyThenQuit();
  });

  app.on('will-quit', () => {
    // Stop timers, watchers and every helper process we started, and flush settings to disk.
    try { ipc().shutdown(); } catch { /* best effort */ }
    try { upd().stopUpdater(); } catch { /* best effort */ }
    try { exec().killAll(); } catch { /* best effort */ }
    store.flush();
  });
}
