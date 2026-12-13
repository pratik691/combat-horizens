// Combat Horizens desktop shell: opens the game in its own window.
const { app, BrowserWindow, shell, session, Menu } = require('electron');
const path = require('path');

// Smoother rendering on most PCs.
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
// Let music start without a click, like the Android build.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 720,
    minWidth: 960,
    minHeight: 540,
    backgroundColor: '#05080f',
    title: 'Combat Horizens',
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

  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, 'app', 'index.html'));
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
