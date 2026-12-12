const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bar', {
  stop: () => ipcRenderer.send('bar:stop'),
  open: () => ipcRenderer.send('bar:open'),
  onState: callback => ipcRenderer.on('bar:state', (_event, state) => callback(state)),
});
