// Combat Horizens Client: accounts, finding the right game build, installing, updating and launching.
// No Electron UI code here, so it can also be tested with plain Node.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn, execFile } = require('child_process');

const SUPABASE = 'https://ameewbjiggnvaczjahav.supabase.co';
const SUPA_KEY = 'sb_publishable_uo9i1Ol-JPGI2v7ZbfGBLQ_HwNWh9KZ';
const REPO = 'pratik691/combat-horizens';
const UA = 'CombatHorizensClient';

/* ---------- accounts (same accounts as the game's cloud save) ---------- */
async function rpc(fn, args) {
  const r = await fetch(`${SUPABASE}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: SUPA_KEY },
    body: JSON.stringify(args || {})
  });
  if (!r.ok) throw new Error('The account server did not answer (HTTP ' + r.status + ').');
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}
const AUTH_ERR = {
  bad_username: 'Usernames are 3 to 14 letters, numbers, spaces, dots, dashes or underscores.',
  bad_password: 'Passwords need at least 6 characters.',
  name_taken: 'That username is taken. Try another one.',
  wrong: 'Wrong username or password.',
  locked: 'Too many wrong tries. Wait 15 minutes and try again.',
  signed_out: 'Your sign-in expired. Please sign in again.'
};
function authError(res) { return (res && AUTH_ERR[res.error]) || 'Something went wrong. Please try again.'; }

// A recovery code lets the player reset a forgotten password (also from inside the game).
function newRecoveryCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', b = require('crypto').randomBytes(12);
  let s = ''; for (let i = 0; i < 12; i++) s += A[b[i] % A.length];
  return s.slice(0, 4) + '-' + s.slice(4, 8) + '-' + s.slice(8);
}
async function register(username, password) {
  const recovery = newRecoveryCode();
  const res = await rpc('ch_register', { p_username: username, p_password: password, p_recovery: recovery, p_save: {} });
  if (!res || !res.token) throw new Error(authError(res));
  return { token: res.token, username: res.username, recovery };
}
async function login(username, password) {
  const res = await rpc('ch_login', { p_username: username, p_password: password });
  if (!res || !res.token) throw new Error(authError(res));
  return { token: res.token, username: res.username };
}
async function resetPassword(username, recovery, password) {
  const res = await rpc('ch_reset_password', { p_username: username, p_recovery: recovery, p_new_password: password });
  if (!res || !res.token) throw new Error(res && res.error === 'wrong' ? 'Wrong username or recovery code.' : authError(res));
  return { token: res.token, username: res.username };
}
// Checks a saved sign-in. Returns the username, null when it expired, or throws when offline.
async function whoAmI(token) {
  const res = await rpc('ch_load', { p_token: token });
  if (res && res.error === 'signed_out') return null;
  if (!res || !res.username) throw new Error('offline');
  return res.username;
}
// A separate sign-in for one game session, so signing out in the game leaves the client signed in.
async function gameSession(token) {
  const res = await rpc('ch_fork_session', { p_token: token });
  if (res && res.error === 'signed_out') throw new Error('signed_out');
  return res && res.token && /^[0-9a-f]{64}$/.test(res.token) ? res.token : null;
}
async function logout(token) { try { await rpc('ch_logout', { p_token: token }); } catch (e) {} }

/* ---------- which game file this computer needs ---------- */
function platformAsset(platform = process.platform, arch = process.arch) {
  if (platform === 'win32') return { name: 'CombatHorizens-win-x64.zip', kind: 'zip' };
  if (platform === 'darwin') return { name: `CombatHorizens-mac-${arch === 'arm64' ? 'arm64' : 'x64'}.zip`, kind: 'mac-zip' };
  if (platform === 'linux') return { name: 'CombatHorizens-linux-x86_64.AppImage', kind: 'appimage' };
  throw new Error('This computer is not supported yet.');
}
async function latestBuild() {
  const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { 'User-Agent': UA, Accept: 'application/vnd.github+json' } });
  if (!r.ok) throw new Error('Could not reach the update server (HTTP ' + r.status + ').');
  const rel = await r.json(), want = platformAsset();
  const a = (rel.assets || []).find(x => x.name === want.name);
  if (!a) throw new Error('No game download for this computer yet.');
  // Re-uploading a build gives it a new id, so id + date marks one exact build.
  return { tag: rel.tag_name, build: `${a.id}-${a.updated_at}`, url: a.browser_download_url, size: a.size, name: a.name, kind: want.kind, date: a.updated_at };
}

/* ---------- what is installed ---------- */
function paths(root) {
  return { root, game: path.join(root, 'game'), state: path.join(root, 'game-state.json'), tmp: path.join(root, 'download') };
}
async function readState(root) {
  try {
    const s = JSON.parse(await fsp.readFile(paths(root).state, 'utf8'));
    if (s && s.exe && fs.existsSync(s.exe)) return s;
  } catch (e) {}
  return null;
}

/* ---------- download with progress, resumable from scratch, checked against the expected size ---------- */
async function download(url, dest, size, onProgress, signal) {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal, redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error('Download failed (HTTP ' + res.status + ').');
  const total = size || Number(res.headers.get('content-length')) || 0;
  const out = fs.createWriteStream(dest);
  let got = 0, last = 0, t0 = Date.now();
  try {
    for await (const chunk of res.body) {
      got += chunk.length;
      if (!out.write(chunk)) await new Promise(r => out.once('drain', r));
      const now = Date.now();
      if (now - last > 120) { last = now; onProgress && onProgress({ got, total, speed: got / Math.max(0.001, (now - t0) / 1000) }); }
    }
  } finally { await new Promise(r => out.end(r)); }
  if (total && got !== total) throw new Error('The download was cut off. Please try again.');
  onProgress && onProgress({ got, total, speed: 0 });
}

function run(cmd, args) {
  return new Promise((ok, bad) => execFile(cmd, args, { windowsHide: true, maxBuffer: 1 << 24 }, (e, so, se) => e ? bad(new Error((se || e.message).toString().slice(0, 400))) : ok(so)));
}
async function findFile(dir, test, depth = 3) {
  let ents; try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch (e) { return null; }
  for (const e of ents) if (test(e)) return path.join(dir, e.name);
  if (depth > 0) for (const e of ents) if (e.isDirectory() && !e.name.endsWith('.app')) { const f = await findFile(path.join(dir, e.name), test, depth - 1); if (f) return f; }
  return null;
}

/* ---------- install or update: download, unpack next to the old copy, then swap ---------- */
async function install(root, build, onProgress, signal) {
  const P = paths(root), stage = P.game + '.new', file = path.join(P.tmp, build.name);
  await fsp.rm(stage, { recursive: true, force: true });
  await fsp.mkdir(stage, { recursive: true });
  onProgress && onProgress({ phase: 'download', got: 0, total: build.size });
  await download(build.url, file, build.size, p => onProgress && onProgress({ phase: 'download', ...p }), signal);
  onProgress && onProgress({ phase: 'unpack' });
  let exe;
  if (build.kind === 'zip') {
    // Windows 10 and 11 come with tar, which also opens .zip files.
    const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    await run(fs.existsSync(tar) ? tar : 'tar', ['-xf', file, '-C', stage]);
    exe = await findFile(stage, e => e.isFile() && /^Combat Horizens\.exe$/i.test(e.name));
  } else if (build.kind === 'mac-zip') {
    await run('/usr/bin/ditto', ['-x', '-k', file, stage]);
    exe = await findFile(stage, e => e.isDirectory() && e.name.endsWith('.app'));
    if (exe) { try { await run('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', exe]); } catch (e) {} }
  } else {
    exe = path.join(stage, 'CombatHorizens.AppImage');
    await fsp.rename(file, exe);
    await fsp.chmod(exe, 0o755);
  }
  if (!exe) throw new Error('The download did not contain the game. Please try again.');
  // swap the new copy in
  await fsp.rm(P.game, { recursive: true, force: true });
  await fsp.rename(stage, P.game);
  exe = path.join(P.game, path.relative(stage, exe));
  await fsp.rm(P.tmp, { recursive: true, force: true });
  const state = { build: build.build, tag: build.tag, date: build.date, size: build.size, exe, installed: new Date().toISOString() };
  await fsp.writeFile(P.state, JSON.stringify(state, null, 2));
  return state;
}
async function uninstall(root) {
  const P = paths(root);
  for (const p of [P.game, P.game + '.new', P.tmp, P.state]) await fsp.rm(p, { recursive: true, force: true });
}

/* ---------- launch and watch the game ---------- */
function launch(state, onExit, gameToken) {
  const env = { ...process.env, CH_LAUNCHER: '1' };
  if (gameToken) env.CH_LAUNCH_TOKEN = gameToken; // read once by the game and removed from its environment
  let child;
  if (process.platform === 'darwin') child = spawn('/usr/bin/open', ['-W', '-n', state.exe], { env, stdio: 'ignore' });
  else child = spawn(state.exe, [], { env, stdio: 'ignore', cwd: path.dirname(state.exe), windowsHide: false });
  const t0 = Date.now();
  child.on('error', e => onExit && onExit({ code: -1, error: e.message, secs: (Date.now() - t0) / 1000 }));
  child.on('exit', (code, sig) => onExit && onExit({ code, sig, secs: (Date.now() - t0) / 1000 }));
  return child;
}

module.exports = { register, login, resetPassword, whoAmI, gameSession, logout, platformAsset, latestBuild, readState, install, uninstall, launch, paths };
