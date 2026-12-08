'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');
const call = (name) => (...args) => ipcRenderer.invoke(name, ...args);
contextBridge.exposeInMainWorld('qs', {
  list: call('lib:list'), save: call('lib:save'), rename: call('lib:rename'), setText: call('lib:setText'),
  readText: call('lib:readText'), remove: call('lib:remove'), openPdf: call('lib:open'),
  buildExport: call('export:build'), saveFiles: call('export:save'),
  txInfo: call('tx:info'), txPairing: call('tx:pairing'), txRemoveDevice: call('tx:removeDevice'),
  txQueueScan: call('tx:queueScan'), txPickFiles: call('tx:pickFiles'), txQueuePaths: call('tx:queuePaths'),
  txRemoveQueued: call('tx:removeQueued'), txOpenInbox: call('tx:openInbox'), txShow: call('tx:show'), txOpenFile: call('tx:openFile'),
  openScans: call('lib:openScans'), listReceived: call('received:list'), getUpdate: call('update:get'), startUpdate: call('update:start'),
  dragScan: (id) => ipcRenderer.send('drag:scan', id), dragReceived: (name) => ipcRenderer.send('drag:received', name),
  askCamera: call('camera:ask'), getSettings: call('settings:get'), setSettings: call('settings:set'),
  pathFor: (file) => webUtils.getPathForFile(file),
  on: (channel, fn) => {
    if (!['lib:changed', 'tx:event', 'toast', 'update:state'].includes(channel)) return;
    ipcRenderer.on(channel, (_e, payload) => fn(payload));
  },
});
