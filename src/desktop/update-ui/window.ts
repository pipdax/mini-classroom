import { join } from 'node:path';
import { BrowserWindow, ipcMain, type IpcMainEvent } from 'electron';
import type { DownloadProgressState, DownloadProgressView } from './types';

interface ProgressWindowOptions {
  resourceRoot: string;
  parent?: BrowserWindow;
  version: string;
  totalBytes: number;
  onCancel: () => void;
}

/** 下载窗口只负责展示和操作；收起窗口不会停止主进程中的下载。 */
export async function createDownloadProgressWindow(options: ProgressWindowOptions): Promise<DownloadProgressView> {
  const window = new BrowserWindow({
    title: '更新下载 · 微课堂', parent: options.parent, modal: false,
    width: 480, height: 346, useContentSize: true, resizable: false, maximizable: false,
    minimizable: false, show: false, autoHideMenuBar: true, backgroundColor: '#f2f5f2',
    webPreferences: {
      preload: join(options.resourceRoot, 'update-ui', 'preload.cjs'),
      nodeIntegration: false, contextIsolation: true, sandbox: true,
    },
  });
  let closing = false;
  let percent = -1;
  const state: DownloadProgressState = { version: options.version, totalBytes: options.totalBytes, progress: 0 };

  function sendState(): void {
    if (!window.isDestroyed()) window.webContents.send('update-download:state', state);
  }

  function background(): void {
    window.hide();
    if (options.parent && !options.parent.isDestroyed()) options.parent.focus();
  }

  function receiveAction(event: IpcMainEvent, action: unknown): void {
    // 只接受此下载窗口主页面的固定操作，不向学习页面或其他窗口开放能力。
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) return;
    if (action === 'background') background();
    if (action === 'cancel') options.onCancel();
  }

  ipcMain.on('update-download:action', receiveAction);
  window.on('close', (event) => {
    if (!closing) { event.preventDefault(); background(); }
  });
  window.on('closed', () => {
    ipcMain.removeListener('update-download:action', receiveAction);
    if (!closing) options.onCancel();
  });
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('did-finish-load', sendState);
  window.webContents.on('render-process-gone', () => options.onCancel());
  try {
    await window.loadFile(join(options.resourceRoot, 'update-ui', 'index.html'));
    if (window.isDestroyed()) throw new Error('下载窗口已关闭。');
    window.show();
  } catch (error) {
    closing = true;
    if (!window.isDestroyed()) window.destroy();
    throw error;
  }

  return {
    update(progress) {
      state.progress = Math.max(0, Math.min(1, progress));
      const nextPercent = Math.floor(state.progress * 100);
      if (nextPercent === percent) return;
      percent = nextPercent;
      sendState();
    },
    show() {
      if (window.isDestroyed()) return;
      sendState();
      window.show();
      window.focus();
    },
    close() {
      closing = true;
      if (!window.isDestroyed()) window.destroy();
    },
  };
}
