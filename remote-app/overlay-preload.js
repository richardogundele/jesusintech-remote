// The overlay only listens: it shows the helper's pointer and drawings and can ask the app for nothing.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlay', {
  onMark: callback => ipcRenderer.on('overlay:mark', (_event, mark) => callback(mark)),
  onClear: callback => ipcRenderer.on('overlay:clear', () => callback()),
});
