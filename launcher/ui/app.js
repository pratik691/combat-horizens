// Rift Strike: One Client window.
const $ = id => document.getElementById(id);
const show = id => { for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id; };
let toastT = 0;
function toast(msg, ms = 4000) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, ms); }
const MB = n => (n / 1048576).toFixed(n > 1e9 ? 0 : 1) + ' MB';

/* ---------- sign in / create account ---------- */
function tab(name) {
  for (const b of document.querySelectorAll('.tabs button')) b.classList.toggle('on', b.dataset.tab === name);
  $('loginForm').hidden = name !== 'login'; $('regForm').hidden = name !== 'register'; $('resetForm').hidden = name !== 'reset';
  $('gArea').hidden = name === 'reset';
  const f = document.querySelector('.form:not([hidden]) input'); if (f) f.focus();
}
for (const b of document.querySelectorAll('.tabs button')) b.onclick = () => tab(b.dataset.tab);
$('forgot').onclick = () => tab('reset');
$('backToLogin').onclick = () => tab('login');

function bindForm(form, fn) {
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const err = form.querySelector('.err'), btn = form.querySelector('button[type=submit]');
    err.hidden = true; btn.disabled = true;
    try { const msg = await fn(form); if (msg) { err.textContent = msg; err.hidden = false; } }
    finally { btn.disabled = false; }
  });
}
bindForm($('loginForm'), async f => {
  const r = await ch.login(f.u.value.trim(), f.p.value, f.stay.checked);
  if (!r.ok) return r.error;
  f.p.value = ''; enterHome(r.data.username);
});
bindForm($('regForm'), async f => {
  if (f.p.value.length < 6) return 'Passwords need at least 6 characters.';
  if (f.p.value !== f.p2.value) return 'The passwords do not match.';
  const r = await ch.register(f.u.value.trim(), f.p.value, f.stay.checked);
  if (!r.ok) return r.error;
  f.p.value = f.p2.value = '';
  $('recCode').textContent = r.data.recovery; $('recOk').checked = false; $('recGo').disabled = true;
  $('recGo').onclick = () => enterHome(r.data.username);
  show('recovery');
});
bindForm($('resetForm'), async f => {
  if (f.p.value.length < 6) return 'Passwords need at least 6 characters.';
  const r = await ch.reset(f.u.value.trim(), f.c.value.trim(), f.p.value, true);
  if (!r.ok) return r.error;
  f.p.value = ''; enterHome(r.data.username); toast('Password changed.');
});
/* ---------- Sign in with Google ---------- */
function gBusy(on) { $('googleBtn').hidden = on; $('gWait').hidden = !on; for (const b of document.querySelectorAll('#auth .btn.pri')) b.disabled = on; }
$('googleBtn').onclick = async () => {
  $('gErr').hidden = true; gBusy(true);
  const stay = !$('loginForm').hidden ? $('loginForm').stay.checked : $('regForm').stay.checked;
  const r = await ch.google(stay);
  gBusy(false);
  if (!r.ok) { if (!/cancelled/i.test(r.error)) { $('gErr').textContent = r.error; $('gErr').hidden = false; } return; }
  if (r.data.needUsername) { const f = $('gnameForm'); f.u.value = r.data.suggest || ''; show('gname'); f.u.focus(); f.u.select(); return; }
  enterHome(r.data.username);
};
$('gCancel').onclick = () => { ch.googleCancel(); gBusy(false); };
bindForm($('gnameForm'), async f => {
  const r = await ch.googleUsername(f.u.value.trim());
  if (!r.ok) return r.error;
  enterHome(r.data.username); toast('Welcome to Rift Strike: One, ' + r.data.username + '!');
});
$('gnameBack').onclick = () => { ch.googleCancel(); show('auth'); tab('login'); };
$('recOk').onchange = e => $('recGo').disabled = !e.target.checked;
$('recCopy').onclick = () => { navigator.clipboard.writeText($('recCode').textContent).then(() => toast('Recovery code copied.'), () => {}); };
$('signOut').onclick = async () => { if (S.busy || S.playing) return toast('Wait until the download or game has finished.'); await ch.logout(); show('auth'); tab('login'); };

/* ---------- home: install / update / play ---------- */
const S = { status: null, busy: false, playing: false };
function enterHome(name, offline) {
  $('meName').textContent = name || 'Offline';
  document.querySelector('.me .dot').classList.toggle('off', !!offline);
  show('home'); refresh();
}
async function refresh() {
  const r = await ch.status();
  if (!r.ok) { setMain('Retry', false, refresh); $('status').textContent = r.error; return; }
  S.status = r.data; render();
}
function setMain(label, isPlay, fn, disabled) {
  const b = $('mainBtn'); b.textContent = label; b.classList.toggle('play', !!isPlay); b.disabled = !!disabled; b.onclick = fn || null;
}
function render() {
  const s = S.status; if (!s) return;
  const inst = s.installed, lat = s.latest;
  $('openBtn').hidden = $('unBtn').hidden = !inst || S.busy;
  $('cancelBtn').hidden = !S.busy;
  if (S.busy) return;
  $('fill').style.width = inst ? '100%' : '0';
  if (S.playing) { setMain('Playing', true, null, true); $('status').textContent = 'Rift Strike: One is running'; $('pct').textContent = ''; $('detail').textContent = 'The client will come back when you close the game.'; return; }
  if (!inst && !lat) { setMain('Retry', false, refresh); $('status').textContent = 'Could not find the game download'; $('detail').textContent = s.offline || ''; $('pct').textContent = ''; return; }
  if (!inst) {
    setMain('Install', false, doInstall); $('status').textContent = 'Ready to install'; $('pct').textContent = MB(lat.size);
    $('detail').textContent = 'Installs to ' + s.dir; return;
  }
  const same = lat && (lat.build === inst.build || (lat.tag === inst.tag && lat.size === inst.size));
  const update = lat && !same;
  if (update) { setMain('Update', false, doInstall); $('status').textContent = 'An update is available'; $('pct').textContent = MB(lat.size); $('fill').style.width = '0'; }
  else { setMain('Play', true, doPlay); $('status').textContent = s.offline ? 'Ready to play (offline, could not check for updates)' : 'Ready to play · up to date'; $('pct').textContent = ''; }
  $('detail').textContent = 'Version ' + (inst.tag || '') + ' · installed ' + new Date(inst.installed).toLocaleDateString();
}
async function doInstall() {
  S.busy = true; render(); setMain('Installing…', false, null, true); $('status').textContent = 'Starting download…'; $('fill').style.width = '0';
  const r = await ch.install();
  S.busy = false;
  if (!r.ok) toast(r.error, 6000); else toast('Rift Strike: One is ready to play.');
  refresh();
}
ch.onProgress(p => {
  if (!S.busy) return;
  if (p.phase === 'download') {
    const f = p.total ? p.got / p.total : 0; $('fill').style.width = (f * 100).toFixed(1) + '%';
    $('status').textContent = 'Downloading'; $('pct').textContent = Math.floor(f * 100) + '%';
    const eta = p.speed > 0 && p.total ? Math.max(0, (p.total - p.got) / p.speed) : 0;
    $('detail').textContent = MB(p.got) + ' of ' + MB(p.total) + (p.speed ? ' · ' + MB(p.speed) + '/s' : '') + (eta ? ' · about ' + (eta > 90 ? Math.round(eta / 60) + ' min' : Math.round(eta) + ' s') + ' left' : '');
  } else if (p.phase === 'unpack') { $('status').textContent = 'Installing'; $('pct').textContent = ''; $('detail').textContent = 'Unpacking files…'; $('fill').style.width = '100%'; }
});
$('cancelBtn').onclick = () => ch.cancel();
async function doPlay() {
  const r = await ch.play();
  if (!r.ok) return toast(r.error, 5000);
  S.playing = true; render();
}
ch.onGameExit(d => { S.playing = false; if (d.crashed) toast('The game closed unexpectedly (' + d.detail + '). If it keeps happening, try Uninstall and install again.', 8000); refresh(); });
$('openBtn').onclick = () => ch.openFolder();
$('unBtn').onclick = async () => { const r = await ch.uninstall(); if (!r.ok) toast(r.error); else if (r.data) { toast('Uninstalled.'); refresh(); } };
// check for updates every 30 minutes while the client is open
setInterval(() => { if (!S.busy && !S.playing && !$('home').hidden) refresh(); }, 30 * 60e3);

/* ---------- start ---------- */
(async () => {
  const r = await ch.session();
  if (r.ok && r.data) enterHome(r.data.username, r.data.offline);
  else { show('auth'); tab('login'); }
})();
