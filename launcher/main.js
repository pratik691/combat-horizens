// Dead Strike: One Client (formerly Rift Strike: One Client and Combat Horizens Client): the window, the saved sign-in, and the bridge to core.js.
const { app, BrowserWindow, ipcMain, Menu, shell, safeStorage, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const core = require('./core');

// The self-test keeps its own data folder so it never touches a real player's sign-in or install.
if (process.env.CH_CLIENT_SELFTEST) app.setPath('userData', path.join(app.getPath('temp'), 'ch-client-selftest'));
// Before the rename this was the "Combat Horizens Client" folder: keep it, so the sign-in and the installed game stay.
else app.setPath('userData', path.join(app.getPath('appData'), 'Combat Horizens Client'));
if (!app.requestSingleInstanceLock()) app.quit();

const ROOT = () => app.getPath('userData');
const TOKEN_FILE = () => path.join(ROOT(), 'session.bin');
let win = null, busy = null, child = null, account = null;

/* ---------- the sign-in token is kept encrypted by the OS (Windows DPAPI, macOS Keychain, Linux Secret Service) ---------- */
function saveToken(t) {
  try {
    if (!t) { fs.rmSync(TOKEN_FILE(), { force: true }); return; }
    if (!safeStorage.isEncryptionAvailable()) return; // never write it in plain text: the player signs in again next time
    fs.writeFileSync(TOKEN_FILE(), safeStorage.encryptString(t));
  } catch (e) {}
}
function loadToken() {
  try { return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(fs.readFileSync(TOKEN_FILE())) : null; } catch (e) { return null; }
}

const send = (ch, data) => { if (win && !win.isDestroyed()) win.webContents.send(ch, data); };

function createWindow() {
  win = new BrowserWindow({
    width: 1100, height: 680, minWidth: 900, minHeight: 580,
    backgroundColor: '#0b0d10', title: 'Dead Strike: One', show: false,
    icon: path.join(__dirname, 'ui', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  // macOS keeps its usual app menu (and Cmd+C / Cmd+V in the text fields); Windows and Linux get a clean window.
  if (process.platform === 'darwin') Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
  else Menu.setApplicationMenu(null);
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(() => {
  createWindow();
  if (process.env.CH_CLIENT_SELFTEST) selftest();
});
app.on('window-all-closed', () => app.quit());

/* ---------- bridge ---------- */
const wrap = fn => async (_e, ...a) => { try { return { ok: true, data: await fn(...a) } } catch (e) { return { ok: false, error: String(e && e.message || e) }; } };

ipcMain.handle('session', wrap(async () => {
  const t = loadToken();
  if (!t) return null;
  try {
    const u = await core.whoAmI(t);
    if (!u) { saveToken(null); return null; }
    account = { token: t, username: u }; return { username: u };
  } catch (e) { account = { token: t, username: null }; return { username: null, offline: true }; }
}));
ipcMain.handle('login', wrap(async (u, p, stay) => { const r = await core.login(u, p); account = r; if (stay) saveToken(r.token); return { username: r.username }; }));
ipcMain.handle('register', wrap(async (u, p, stay) => { const r = await core.register(u, p); account = r; if (stay) saveToken(r.token); return { username: r.username, recovery: r.recovery }; }));
ipcMain.handle('reset', wrap(async (u, c, p, stay) => { const r = await core.resetPassword(u, c, p); account = r; if (stay) saveToken(r.token); return { username: r.username }; }));
/* Sign in with Google: the browser does the Google part, then a username is picked the first time */
let google = null; // { flow, access }
ipcMain.handle('google', wrap(async stay => {
  if (google && google.flow) google.flow.cancel();
  if (!(await core.googleAvailable())) throw new Error('Google sign-in is not switched on yet. Use a username and password for now.');
  const flow = core.googleBegin(url => shell.openExternal(url));
  google = { flow, access: null, stay };
  const access = await flow;
  google = { flow: null, access, stay };
  if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
  const r = await core.googleFinish(access);
  if (r.needUsername) return { needUsername: true, suggest: r.suggest };
  google = null; account = r; if (stay) saveToken(r.token); return { username: r.username };
}));
ipcMain.handle('google-username', wrap(async name => {
  if (!google || !google.access) throw new Error('Please sign in with Google again.');
  const r = await core.googleFinish(google.access, name);
  if (r.needUsername) throw new Error('Pick a username.');
  const stay = google.stay; google = null; account = r; if (stay) saveToken(r.token); return { username: r.username };
}));
ipcMain.handle('google-cancel', wrap(async () => { if (google && google.flow) google.flow.cancel(); google = null; return true; }));
ipcMain.handle('logout', wrap(async () => { const t = account && account.token; account = null; saveToken(null); if (t) await core.logout(t); return true; }));

ipcMain.handle('status', wrap(async () => {
  const st = await core.readState(ROOT());
  let latest = null, offline = false;
  try { latest = await core.latestBuild(); } catch (e) { offline = String(e.message || e); }
  return { installed: st, latest, offline, busy: !!busy, playing: !!child, platform: process.platform, arch: process.arch, dir: core.paths(ROOT()).game };
}));
ipcMain.handle('install', wrap(async () => {
  if (!account) throw new Error('Sign in first.');
  if (busy) throw new Error('Already downloading.');
  if (child) throw new Error('Close the game first, then update it.');
  const ac = new AbortController(); busy = ac;
  try {
    const b = await core.latestBuild();
    return await core.install(ROOT(), b, p => send('progress', p), ac.signal);
  } catch (e) { if (ac.signal.aborted) throw new Error('Download cancelled.'); throw e; }
  finally { busy = null; send('progress', { phase: 'idle' }); }
}));
ipcMain.handle('cancel', wrap(async () => { if (busy) busy.abort(); return true; }));
ipcMain.handle('play', wrap(async () => {
  if (!account) throw new Error('Sign in first.');
  if (child) throw new Error('The game is already running.');
  const st = await core.readState(ROOT());
  if (!st) throw new Error('Install the game first.');
  // sign the player into the game too (if the server cannot be reached, the game simply asks)
  let gameToken = null;
  try { gameToken = await core.gameSession(account.token); }
  catch (e) { if (String(e.message) === 'signed_out') { account = null; saveToken(null); throw new Error('Your sign-in expired. Please sign in again.'); } }
  child = core.launch(st, r => {
    child = null;
    if (win && !win.isDestroyed()) { win.restore(); win.show(); }
    const crashed = r.error || (r.code && r.code !== 0 && r.secs < 20);
    send('game-exit', { crashed: !!crashed, detail: r.error || (r.code != null ? 'exit code ' + r.code : r.sig || '') });
  }, gameToken);
  setTimeout(() => { if (child && win && !win.isDestroyed()) win.minimize(); }, 2500);
  return true;
}));
ipcMain.handle('uninstall', wrap(async () => {
  if (child) throw new Error('Close the game first.');
  const r = await dialog.showMessageBox(win, { type: 'question', buttons: ['Uninstall', 'Cancel'], defaultId: 1, cancelId: 1, message: 'Uninstall Dead Strike: One?', detail: 'Your progress is saved to your account, so you will keep it if you install again.' });
  if (r.response !== 0) return false;
  await core.uninstall(ROOT()); return true;
}));
ipcMain.handle('open-folder', wrap(async () => { const p = core.paths(ROOT()).game; if (fs.existsSync(p)) shell.openPath(p); return true; }));

/* ---------- self-test (CH_CLIENT_SELFTEST=1): sign in with a test account, install, start and stop the game, save screenshots ---------- */
async function selftest() {
  const out = process.env.CH_CLIENT_SELFTEST_OUT || path.join(ROOT(), 'selftest');
  fs.mkdirSync(out, { recursive: true });
  const log = []; const L = (k, v) => { log.push([k, v]); fs.writeFileSync(path.join(out, 'log.json'), JSON.stringify(log, null, 1)); };
  const shot = async n => { await new Promise(r => setTimeout(r, 900)); const im = await win.webContents.capturePage(); fs.writeFileSync(path.join(out, n + '.png'), im.toPNG()); };
  const js = c => win.webContents.executeJavaScript(c);
  try {
    await new Promise(r => win.webContents.once('did-finish-load', r));
    await shot('1-signin');
    const u = process.env.CH_TEST_USER, p = process.env.CH_TEST_PASS;
    await js(`document.querySelector('[data-tab=register]').click()`);
    await js(`(()=>{const f=document.getElementById('regForm');f.u.value=${JSON.stringify(u)};f.p.value=${JSON.stringify(p)};f.p2.value=${JSON.stringify(p)};f.requestSubmit();})()`);
    await new Promise(r => setTimeout(r, 4000));
    await shot('2-recovery');
    await js(`document.getElementById('recOk').checked=true;document.getElementById('recGo').disabled=false;document.getElementById('recGo').click()`);
    await new Promise(r => setTimeout(r, 4000));
    await shot('3-home');
    L('signedIn', !!account);
    const t0 = Date.now();
    await js(`document.getElementById('mainBtn').click()`);
    while (busy || Date.now() - t0 < 3000) { await new Promise(r => setTimeout(r, 1000)); if (Date.now() - t0 > 15 * 60e3) throw new Error('install timeout'); if (Date.now() - t0 > 6000 && Date.now() - t0 < 8000) await shot('4-downloading'); }
    const st = await core.readState(ROOT());
    L('installed', st); L('installSecs', (Date.now() - t0) / 1000);
    await new Promise(r => setTimeout(r, 1500)); await shot('5-ready');
    await js(`document.getElementById('mainBtn').click()`);
    await new Promise(r => setTimeout(r, 12000));
    L('gameRunning', !!child && child.exitCode == null);
    if (child) { const c = child; c.kill(); }
    await new Promise(r => setTimeout(r, 3000));
    await shot('6-after');
  } catch (e) { L('error', String(e && e.stack || e)); }
  L('done', true);
  app.quit();
}
