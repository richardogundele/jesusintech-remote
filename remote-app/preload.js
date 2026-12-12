// The only app features the JITRemote page can reach. The main process checks that every call comes
// from the allowed origin and decides on its own whether input may reach the computer.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jitRemote', {
  capabilities: () => ipcRenderer.invoke('remote:capabilities'),
  sharedTarget: () => ipcRenderer.invoke('remote:shared-target'),
  // Both answer { granted, reason }.
  allowControl: (guideName, guidePlatform) => ipcRenderer.invoke('remote:allow-control', guideName, guidePlatform),
  requestControl: (guideName, guidePlatform) => ipcRenderer.invoke('remote:request-control', guideName, guidePlatform),
  setGuidePlatform: platform => ipcRenderer.send('remote:guide-platform', platform),
  input: message => ipcRenderer.send('remote:input', message),
  // The helper's pointer and drawings, shown over the shared screen itself.
  annotate: mark => ipcRenderer.send('remote:annotate', mark),
  clearMarks: () => ipcRenderer.send('remote:clear-marks'),
  revoke: reason => ipcRenderer.send('remote:revoke', reason),
  shareEnded: () => ipcRenderer.send('remote:share-ended'),
  setBlocked: blocked => ipcRenderer.send('remote:blocked', blocked),
  onControlChanged: callback => ipcRenderer.on('remote:control-changed', (_event, state) => callback(state)),
  onInputProblem: callback => ipcRenderer.on('remote:input-problem', (_event, problem) => callback(problem)),
});
