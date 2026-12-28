// Dead Strike: One desktop shell (formerly Rift Strike: One and Combat Horizens): opens the game in its own window.
const { app, BrowserWindow, shell, session, Menu, dialog } = require('electron');
const path = require('path');
// Saves are in the data folder of the old name, "Combat Horizens". Keep using it so nobody loses progress after the rename.
app.setPath('userData', path.join(app.getPath('appData'), 'Combat Horizens'));
let autoUpdater = null;
// The Dead Strike: One Client passes a sign-in for this game session. Read it once and keep it out of child processes.
const LAUNCH_TOKEN = /^[0-9a-f]{64}$/.test(process.env.CH_LAUNCH_TOKEN || '') ? process.env.CH_LAUNCH_TOKEN : null;
delete process.env.CH_LAUNCH_TOKEN;
try { ({ autoUpdater } = require('electron-updater')); } catch (e) { autoUpdater = null; }

const DOWNLOAD_PAGE = 'https://combat-horizens-download.vercel.app/#download';

// The installed Windows game and the Linux AppImage can update themselves.
// The Portable exe, the Linux .deb and the Mac app (not Apple-signed yet) only get told a new version is out.
function canSelfInstall() {
  if (process.platform === 'win32') return !process.env.PORTABLE_EXECUTABLE_DIR;
  if (process.platform === 'linux') return !!process.env.APPIMAGE;
  return false;
}

function setupUpdates(win) {
  // Started by the Dead Strike: One Client: the client installs updates, not the game.
  if (!autoUpdater || !app.isPackaged || process.env.CH_LAUNCHER) return;
  const self = canSelfInstall();
  autoUpdater.autoDownload = self;          // download in the background, only the changed parts
  autoUpdater.autoInstallOnAppQuit = self;  // "Later" still installs it when you close the game
  autoUpdater.logger = null;
  let told = '';

  autoUpdater.on('update-available', info => {
    if (self || told === info.version) return;
    told = info.version;
    dialog.showMessageBox(win, {
      type: 'info', title: 'Update available',
      message: `Dead Strike: One ${info.version} is out`,
      detail: 'Download the new version to get the latest features and fixes. Your progress stays saved.',
      buttons: ['Download', 'Later'], defaultId: 0, cancelId: 1
    }).then(r => { if (r.response === 0) shell.openExternal(DOWNLOAD_PAGE); }).catch(() => {});
  });

  autoUpdater.on('update-downloaded', info => {
    if (told === info.version) return;
    told = info.version;
    dialog.showMessageBox(win, {
      type: 'info', title: 'Update ready',
      message: `Dead Strike: One ${info.version} is ready to install`,
      detail: 'Restart now to update, or keep playing and it will install when you close the game.',
      buttons: ['Restart now', 'Later'], defaultId: 0, cancelId: 1
    }).then(r => { if (r.response === 0) setImmediate(() => autoUpdater.quitAndInstall(true, true)); }).catch(() => {});
  });

  // No internet or GitHub down: just try again later, never bother the player.
  autoUpdater.on('error', () => {});
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  setTimeout(check, 8000);
  setInterval(check, 4 * 60 * 60 * 1000);
}

// Smoother rendering on most PCs.
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
// If the PC runs out of memory and the GPU process crashes, Chromium blocks WebGL for the page until the app restarts,
// so the game stays white. Let the game get its graphics back instead (it also drops to lighter settings by itself).
app.disableDomainBlockingFor3DAPIs();
// Let music start without a click, like the Android build.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 720,
    minWidth: 960,
    minHeight: 540,
    backgroundColor: '#08090b',
    title: 'Dead Strike: One',
    icon: path.join(__dirname, 'app', 'icon.png'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  Menu.setApplicationMenu(null);

  // Camera (profile photo) and microphone (squad voice) only for the game itself.
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => {
    cb(['media', 'pointerLock', 'fullscreen', 'clipboard-sanitized-write'].includes(permission));
  });

  // Links to websites open in the normal browser, not inside the game window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file:')) { e.preventDefault(); shell.openExternal(url); }
  });

  // F11 toggles fullscreen.
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') { win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
  });

  win.once('ready-to-show', () => { win.show(); setupUpdates(win); });
  // A one-time sign-in from the Dead Strike: One Client goes to the game page in the address (never on the command line).
  win.loadFile(path.join(__dirname, 'app', 'index.html'), LAUNCH_TOKEN ? { hash: 'ch_launch=' + LAUNCH_TOKEN } : undefined);
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
