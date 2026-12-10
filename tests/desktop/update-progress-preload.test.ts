import { describe, expect, it, vi } from 'vitest';
import type { DownloadProgressBridge } from '../../src/desktop/update-ui/types';

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    contextBridge: { exposeInMainWorld: vi.fn() },
    ipcRenderer: Object.assign(new EventEmitter(), { send: vi.fn() }),
  };
});

describe('下载进度窗口的页面接口', () => {
  it('接收进度并发送固定操作，取消订阅后不继续收消息，也不返回 Electron 对象', async () => {
    const { contextBridge, ipcRenderer } = await import('electron');
    await import('../../src/desktop/update-ui/preload');
    const [name, bridge] = vi.mocked(contextBridge.exposeInMainWorld).mock.calls[0]! as [string, DownloadProgressBridge];
    expect(name).toBe('downloadProgress');
    expect(Object.keys(bridge).sort()).toEqual(['background', 'cancel', 'subscribe']);
    const listener = vi.fn();
    const unsubscribe = bridge.subscribe(listener);
    const state = { version: '1.5.0', totalBytes: 100, progress: 0.37 };
    ipcRenderer.emit('update-download:state', {}, state);
    expect(listener).toHaveBeenCalledExactlyOnceWith(state);
    expect(bridge.background()).toBeUndefined();
    expect(bridge.cancel()).toBeUndefined();
    expect(ipcRenderer.send).toHaveBeenNthCalledWith(1, 'update-download:action', 'background');
    expect(ipcRenderer.send).toHaveBeenNthCalledWith(2, 'update-download:action', 'cancel');
    expect(unsubscribe()).toBeUndefined();
    ipcRenderer.emit('update-download:state', {}, { ...state, progress: 1 });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(ipcRenderer.listenerCount('update-download:state')).toBe(0);
  });
});
