import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { DownloadProgressBridge, DownloadProgressState } from './types';

const bridge: DownloadProgressBridge = {
  subscribe(listener) {
    const receive = (_event: IpcRendererEvent, state: DownloadProgressState) => listener(state);
    ipcRenderer.on('update-download:state', receive);
    return () => { ipcRenderer.removeListener('update-download:state', receive); };
  },
  background: () => ipcRenderer.send('update-download:action', 'background'),
  cancel: () => ipcRenderer.send('update-download:action', 'cancel'),
};

contextBridge.exposeInMainWorld('downloadProgress', bridge);
