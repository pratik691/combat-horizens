// Dead Strike One Client: accounts, finding the right game build, installing, updating and launching.
// No Electron UI code here, so it can also be tested with plain Node.
// Inside Electron, the normal 'fs' treats every .asar file as a folder, so deleting or moving an installed game
// (which contains resources\app.asar) failed with "ENOTEMPTY: directory not empty". 'original-fs' is the plain
// file system Electron keeps for this; plain Node (used for tests) has no 'original-fs' and needs no fix.
const fs = process.versions.electron ? require('original-fs') : require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn, execFile } = require('child_process');

const SUPABASE = 'https://ameewbjiggnvaczjahav.supabase.co';
const SUPA_KEY = 'sb_publishable_uo9i1Ol-JPGI2v7ZbfGBLQ_HwNWh9KZ';
// The old repository name. If the repository is renamed, GitHub forwards it and latestBuild() follows that.
const REPO = 'pratik691/combat-horizens';
const UA = 'DeadStrikeOneClient';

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
  signed_out: 'Your sign-in expired. Please sign in again.',
  no_google: 'Google sign-in did not finish. Please try again.'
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

/* ---------- Sign in with Google (Supabase Auth, PKCE, answer caught on this computer) ---------- */
const GOOGLE_PORT = 47823; // must be allowed in Supabase: Authentication > URL Configuration > Redirect URLs
const b64url = b => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function googleAvailable() {
  const r = await fetch(`${SUPABASE}/auth/v1/settings`, { headers: { apikey: SUPA_KEY } });
  if (!r.ok) throw new Error('The account server did not answer.');
  const j = await r.json();
  return !!(j.external && j.external.google);
}
// Opens Google in the browser and waits (up to 5 minutes) for the player to come back. Returns a Supabase access token.
function googleBegin(openUrl) {
  const http = require('http'), crypto = require('crypto');
  const verifier = b64url(crypto.randomBytes(48)), challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const redirect = `http://127.0.0.1:${GOOGLE_PORT}/callback`;
  let server, timer, done = false;
  const page = (title, msg) => `<!doctype html><meta charset=utf-8><title>${title}</title><body style="margin:0;height:100vh;display:grid;place-items:center;background:#0b0e13;color:#eef2f7;font:16px Segoe UI,system-ui,sans-serif;text-align:center"><div><div style="font-weight:800;letter-spacing:.16em;color:#2e9bff;margin-bottom:12px">DEAD STRIKE: ONE</div><h2 style="margin:0 0 8px">${title}</h2><p style="color:#93a1b3">${msg}</p></div>`;
  const promise = new Promise((resolve, reject) => {
    const finish = (err, val) => { if (done) return; done = true; clearTimeout(timer); try { server.close(); server.closeIdleConnections && server.closeIdleConnections(); } catch (e) {} err ? reject(err) : resolve(val); };
    server = http.createServer(async (req, res) => {
      const u = new URL(req.url, redirect);
      if (u.pathname !== '/callback') { res.writeHead(404, { Connection: 'close' }); res.end(); return; }
      const code = u.searchParams.get('code'), err = u.searchParams.get('error_description') || u.searchParams.get('error');
      if (!code) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' }); res.end(page('Sign-in cancelled', 'You can close this tab and go back to the Dead Strike: One Client.'));
        return finish(new Error(err && !/access_denied|cancel/i.test(err) ? 'Google sign-in failed: ' + err : 'Google sign-in was cancelled.'));
      }
      try {
        const r = await fetch(`${SUPABASE}/auth/v1/token?grant_type=pkce`, { method: 'POST', headers: { apikey: SUPA_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ auth_code: code, code_verifier: verifier }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.access_token) throw new Error('Google sign-in could not be finished. Please try again.');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' }); res.end(page('You are signed in', 'You can close this tab and go back to the Dead Strike: One Client.'));
        finish(null, j.access_token);
      } catch (e) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' }); res.end(page('Something went wrong', 'Please go back to the client and try again.')); finish(e); }
    });
    server.on('error', e => finish(new Error(e.code === 'EADDRINUSE' ? 'Another Google sign-in is already open. Close it and try again.' : 'Could not start Google sign-in.')));
    server.listen(GOOGLE_PORT, '127.0.0.1', () => {
      openUrl(`${SUPABASE}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(redirect)}&code_challenge=${challenge}&code_challenge_method=s256&prompt=select_account`);
      timer = setTimeout(() => finish(new Error('Google sign-in timed out. Please try again.')), 5 * 60e3);
    });
  });
  promise.cancel = () => { if (!done) { done = true; clearTimeout(timer); try { server.close(); } catch (e) {} } };
  return promise;
}
// Turns the Google sign-in into a game account. The first time it returns { needUsername, suggest }.
async function googleFinish(accessToken, username) {
  const r = await fetch(`${SUPABASE}/rest/v1/rpc/ch_google_session`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', apikey: SUPA_KEY, Authorization: 'Bearer ' + accessToken },
    body: JSON.stringify(username ? { p_username: username } : {})
  });
  if (r.status === 401 || r.status === 403) throw new Error('Your Google sign-in expired. Please try again.');
  if (!r.ok) throw new Error('The account server did not answer (HTTP ' + r.status + ').');
  const res = await r.json();
  if (res && res.need_username) return { needUsername: true, suggest: res.suggest || '' };
  if (!res || !res.token) throw new Error(authError(res));
  return { token: res.token, username: res.username };
}

/* ---------- which game file this computer needs ---------- */
// Newest file names first; older releases only have the names from before (Rift Strike One, Combat Horizens).
function platformAsset(platform = process.platform, arch = process.arch) {
  const pick = (end, kind) => { const names = ['DeadStrikeOne', 'RiftStrikeOne', 'CombatHorizens'].map(n => n + end); return { name: names[0], names, kind }; };
  if (platform === 'win32') return pick('-win-x64.zip', 'zip');
  if (platform === 'darwin') { const a = arch === 'arm64' ? 'arm64' : 'x64'; return pick(`-mac-${a}.zip`, 'mac-zip'); }
  if (platform === 'linux') return pick('-linux-x86_64.AppImage', 'appimage');
  throw new Error('This computer is not supported yet.');
}
// Finds the newest game file through the release's normal download link. GitHub's API allows only
// 60 requests an hour per internet address (shared by everyone behind the same router), so it is a fallback only.
async function latestBuild() {
  const want = platformAsset();
  let missing = 0;
  for (const name of want.names) {
    try {
      // follow at most a few hops by hand: a renamed repository first forwards to its new name
      let u = `https://github.com/${REPO}/releases/latest/download/${name}`, r = null, m = null;
      for (let hop = 0; hop < 4; hop++) {
        r = await fetch(u, { method: 'HEAD', headers: { 'User-Agent': UA }, redirect: 'manual' });
        const loc = r.headers.get('location') || '';
        m = loc.match(/github\.com\/([^/]+\/[^/]+)\/releases\/download\/([^/]+)\/([^/?#]+)/) || loc.match(/^\/([^/]+\/[^/]+)\/releases\/download\/([^/]+)\/([^/?#]+)/);
        if (m || !(r.status >= 300 && r.status < 400) || !/^https:\/\/github\.com\//.test(loc)) break;
        u = loc;
      }
      if (r && r.status >= 300 && r.status < 400 && m) {
        const url = `https://github.com/${m[1]}/releases/download/${m[2]}/${m[3]}`;
        const h = await fetch(url, { method: 'HEAD', headers: { 'User-Agent': UA }, redirect: 'follow' });
        if (h.ok) {
          const size = Number(h.headers.get('content-length')) || 0, date = h.headers.get('last-modified') || '', tag = h.headers.get('etag') || '';
          // tag + size + upload time marks one exact build (re-uploading a file changes its time)
          return { tag: decodeURIComponent(m[2]), build: `${m[2]}|${size}|${date}|${tag}`, url, size, name, kind: want.kind, date };
        }
      }
      if (r && r.status === 404) missing++;
    } catch (e) {}
  }
  if (missing === want.names.length) throw new Error('No game download for this computer yet.');
  const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { 'User-Agent': UA, Accept: 'application/vnd.github+json' } });
  if (!r.ok) throw new Error(r.status === 403 ? 'The update server is busy. Please try again in a few minutes.' : 'Could not reach the update server (HTTP ' + r.status + ').');
  const rel = await r.json();
  const a = want.names.map(n => (rel.assets || []).find(x => x.name === n)).find(Boolean);
  if (!a) throw new Error('No game download for this computer yet.');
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

function run(cmd, args, opts) {
  return new Promise((ok, bad) => execFile(cmd, args, { windowsHide: true, maxBuffer: 1 << 26, ...opts }, (e, so, se) => e ? bad(new Error((se || e.message).toString().slice(0, 400))) : ok(so)));
}
async function findFile(dir, test, depth = 3) {
  let ents; try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch (e) { return null; }
  for (const e of ents) if (test(e)) return path.join(dir, e.name);
  if (depth > 0) for (const e of ents) if (e.isDirectory() && !e.name.endsWith('.app')) { const f = await findFile(path.join(dir, e.name), test, depth - 1); if (f) return f; }
  return null;
}

/* ---------- folders Windows may briefly hold on to (antivirus scans, a game that is just closing) ---------- */
const BUSY = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY']);
const wait = ms => new Promise(r => setTimeout(r, ms));
function lockedError(e) {
  if (!e || !BUSY.has(e.code)) return e;
  const err = new Error('Windows is still using some of the game files (the game may still be open, or your antivirus is checking them). Close the game, wait a few seconds and try again.');
  err.code = e.code; err.detail = e.message; return err;
}
async function moveRetry(from, to) {
  for (let i = 0; ; i++) {
    try { return await fsp.rename(from, to); }
    catch (e) { if (!BUSY.has(e.code) || i >= 12) throw lockedError(e); await wait(250 + i * 150); }
  }
}
// Delete a folder. If Windows will not let go of it, move it aside so it cannot block the next install.
async function removeDir(p) {
  try { await fsp.rm(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }); return; }
  catch (e) {
    if (!BUSY.has(e.code)) throw e;
    try { await fsp.rename(p, `${p}.trash-${Date.now()}`); } catch (e2) { throw lockedError(e); }
  }
}
// Best effort: clear folders an earlier attempt had to leave behind.
async function sweep(root) {
  let names = []; try { names = await fsp.readdir(root); } catch (e) { return; }
  for (const n of names) if (/^game(\.new|\.old)?\.trash-\d+$/.test(n) || n === 'game.old') {
    try { await fsp.rm(path.join(root, n), { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch (e) {}
  }
}

/* ---------- install or update: download, unpack next to the old copy, then swap ---------- */
async function install(root, build, onProgress, signal) {
  const P = paths(root), stage = P.game + '.new', old = P.game + '.old', file = path.join(P.tmp, build.name);
  await sweep(root);
  await removeDir(stage);
  await fsp.mkdir(stage, { recursive: true });
  onProgress && onProgress({ phase: 'download', got: 0, total: build.size });
  await download(build.url, file, build.size, p => onProgress && onProgress({ phase: 'download', ...p }), signal);
  onProgress && onProgress({ phase: 'unpack' });
  let exe;
  if (build.kind === 'zip') {
    // Windows 10 and 11 come with tar, which also opens .zip files.
    const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    await run(fs.existsSync(tar) ? tar : 'tar', ['-xf', file, '-C', stage]);
    exe = await findFile(stage, e => e.isFile() && /^(Dead Strike One|Rift Strike One|Combat Horizens)\.exe$/i.test(e.name));
  } else if (build.kind === 'mac-zip') {
    await run('/usr/bin/ditto', ['-x', '-k', file, stage]);
    exe = await findFile(stage, e => e.isDirectory() && e.name.endsWith('.app'));
    if (exe) { try { await run('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', exe]); } catch (e) {} }
  } else {
    // Unpack the AppImage once here. Running an AppImage needs FUSE 2, which new Ubuntu versions no longer
    // include ("AppImages require FUSE to run"); unpacking works without it.
    await fsp.chmod(file, 0o755);
    await run(file, ['--appimage-extract'], { cwd: stage });
    exe = await linuxProgram(path.join(stage, 'squashfs-root'));
  }
  if (!exe) throw new Error('The download did not contain the game. Please try again.');
  // swap the new copy in: move the old copy aside first, so a failed swap can put it back
  await removeDir(old);
  if (fs.existsSync(P.game)) await moveRetry(P.game, old);
  try { await moveRetry(stage, P.game); }
  catch (e) { if (fs.existsSync(old) && !fs.existsSync(P.game)) { try { await moveRetry(old, P.game); } catch (e2) {} } throw e; }
  exe = path.join(P.game, path.relative(stage, exe));
  // the new copy is in place: set the old one aside at once and delete it in the background
  // (a file Windows still holds would otherwise make the update look stuck; leftovers are cleared next time)
  try { const trash = `${old}.trash-${Date.now()}`; await fsp.rename(old, trash); fsp.rm(trash, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }).catch(() => {}); } catch (e) {}
  try { await fsp.rm(P.tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch (e) {}
  const state = { build: build.build, tag: build.tag, date: build.date, size: build.size, exe, installed: new Date().toISOString() };
  await fsp.writeFile(P.state, JSON.stringify(state, null, 2));
  return state;
}
async function uninstall(root) {
  const P = paths(root);
  for (const p of [P.game, P.game + '.new', P.game + '.old', P.tmp]) await removeDir(p);
  await fsp.rm(P.state, { force: true });
  await sweep(root);
}

/* ---------- launch and watch the game ---------- */
// The program inside an unpacked AppImage (the name the AppImage's own AppRun script starts).
async function linuxProgram(dir) {
  for (const n of ['dead-strike-one', 'rift-strike-one', 'combat-horizens']) { const named = path.join(dir, n); if (fs.existsSync(named)) return named; }
  try {
    for (const m of (await fsp.readFile(path.join(dir, 'AppRun'), 'utf8')).matchAll(/\$\{?APPDIR\}?\/([\w.-]+)/g)) {
      const p = path.join(dir, m[1]);
      if (!/sandbox|crashpad|\.so|\.desktop|\.png/.test(m[1]) && fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    }
  } catch (e) {}
  return null;
}
// Linux: the game's browser engine wants a sandbox. Ubuntu 23.10 and newer block the kind a normal program can make,
// and only an installed package can set up the other kind, so there the game has to start without it.
function linuxSandboxBlocked() {
  const read = f => { try { return fs.readFileSync(f, 'utf8').trim(); } catch (e) { return null; } };
  return read('/proc/sys/kernel/apparmor_restrict_unprivileged_userns') === '1'
    || read('/proc/sys/kernel/unprivileged_userns_clone') === '0'
    || read('/proc/sys/user/max_user_namespaces') === '0';
}
// Mac: the program inside the .app. Started directly (not with "open"), the game gets the settings below and
// the client can see when it closes; "open" hands it to macOS, which drops both.
function macProgram(app) {
  try {
    const m = fs.readFileSync(path.join(app, 'Contents', 'Info.plist'), 'utf8').match(/<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/);
    if (m && fs.existsSync(path.join(app, 'Contents', 'MacOS', m[1]))) return path.join(app, 'Contents', 'MacOS', m[1]);
  } catch (e) {}
  return path.join(app, 'Contents', 'MacOS', path.basename(app, '.app'));
}
function launch(state, onExit, gameToken) {
  const env = { ...process.env, CH_LAUNCHER: '1' };
  delete env.ELECTRON_RUN_AS_NODE; // would make the game start as plain Node and quit at once
  if (gameToken) env.CH_LAUNCH_TOKEN = gameToken; // read once by the game and removed from its environment
  let exe = state.exe; const args = [];
  if (process.platform === 'darwin' && exe.endsWith('.app')) exe = macProgram(exe);
  if (process.platform === 'linux') {
    if (exe.endsWith('.AppImage')) env.APPIMAGE_EXTRACT_AND_RUN = '1'; // installed by client 1.0.3 or older: run it without FUSE
    if (linuxSandboxBlocked()) args.push('--no-sandbox');
  }
  const t0 = Date.now();
  let cur = null, done = false;
  const h = { exitCode: null, kill: sig => { try { return cur.kill(sig); } catch (e) { return false; } } };
  const finish = r => { if (done) return; done = true; h.exitCode = r.code == null ? -1 : r.code; onExit && onExit({ ...r, secs: (Date.now() - t0) / 1000 }); };
  const start = a => {
    const c = spawn(exe, a, { env, stdio: 'ignore', cwd: path.dirname(exe), windowsHide: false });
    c.on('error', e => finish({ code: -1, error: e.message }));
    c.on('exit', (code, sig) => {
      // Linux: stopping at once with an error usually means the sandbox was blocked in a way we could not see; try once without it
      if (process.platform === 'linux' && code && !a.includes('--no-sandbox') && Date.now() - t0 < 8000) { cur = start([...a, '--no-sandbox']); return; }
      finish({ code, sig });
    });
    return c;
  };
  cur = start(args);
  return h;
}

module.exports = { linuxSandboxBlocked, googleAvailable, googleBegin, googleFinish, GOOGLE_PORT, register, login, resetPassword, whoAmI, gameSession, logout, platformAsset, latestBuild, readState, install, uninstall, launch, paths };
