/** 渲染端桥：只暴露独立窗口需要的几个动作，宠物逻辑全在 pet.html 里（与 DSH 页那套同源）。 */
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('yacheWin', {
  geo: () => ipcRenderer.invoke('yache:geo'),
  drag: (p) => ipcRenderer.send('yache:drag', p),
  drop: () => ipcRenderer.send('yache:drop'),
  fling: (v) => ipcRenderer.send('yache:fling', v),
  layout: (p) => ipcRenderer.send('yache:layout', p),
  scale: (s) => ipcRenderer.send('yache:scale', s),
  open: (u) => ipcRenderer.send('yache:open', u),
  menu: (p) => ipcRenderer.send('yache:menu', p),
  quit: () => ipcRenderer.send('yache:quit'),
  onEvent: (cb) => ipcRenderer.on('yache:event', (_e, d) => cb(d)),
})
