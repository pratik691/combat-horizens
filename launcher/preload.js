// The only things the client window can ask the app to do.
const { contextBridge, ipcRenderer } = require('electron');
const call = (ch, ...a) => ipcRenderer.invoke(ch, ...a);
contextBridge.exposeInMainWorld('ch', {
  session: () => call('session'),
  login: (u, p, stay) => call('login', u, p, stay),
  register: (u, p, stay) => call('register', u, p, stay),
  reset: (u, c, p, stay) => call('reset', u, c, p, stay),
  google: stay => call('google', stay),
  googleUsername: name => call('google-username', name),
  googleCancel: () => call('google-cancel'),
  logout: () => call('logout'),
  status: () => call('status'),
  install: () => call('install'),
  cancel: () => call('cancel'),
  play: () => call('play'),
  uninstall: () => call('uninstall'),
  openFolder: () => call('open-folder'),
  onProgress: f => ipcRenderer.on('progress', (_e, d) => f(d)),
  onGameExit: f => ipcRenderer.on('game-exit', (_e, d) => f(d))
});
