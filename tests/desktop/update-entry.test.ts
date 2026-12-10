import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserWindowConstructorOptions, MenuItemConstructorOptions } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const environment = vi.hoisted(() => ({ directory: '', packaged: true, disableChecks: false, windows: [] as unknown[] }));

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  const { createHash } = await import('node:crypto');
  const installer = Buffer.from('用于测试下载安装的内容，不是可执行程序');
  class FakeWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn(), send: vi.fn(), mainFrame: {} });
    show = vi.fn();
    hide = vi.fn();
    focus = vi.fn();
    destroyed = false;
    setProgressBar = vi.fn();
    setTitle = vi.fn();
    loadURL = vi.fn(async () => { this.emit('ready-to-show'); });
    loadFile = vi.fn(async () => { this.webContents.emit('did-finish-load'); });
    constructor(public options: BrowserWindowConstructorOptions = {}) { super(); environment.windows.push(this); }
    getTitle() { return this.options.title; }
    isDestroyed() { return this.destroyed; }
    destroy() {
      this.destroyed = true;
      environment.windows = environment.windows.filter((window) => window !== this);
      this.emit('closed');
    }
    static getAllWindows() { return environment.windows; }
  }
  return {
    app: {
      get isPackaged() { return environment.packaged; },
      on: vi.fn(),
      commandLine: { getSwitchValue: () => '', hasSwitch: (name: string) => name === 'disable-update-check' && environment.disableChecks },
      setName: vi.fn(), getAppPath: () => environment.directory, getPath: () => environment.directory,
      setAboutPanelOptions: vi.fn(), setAppLogsPath: vi.fn(), getVersion: () => '1.3.0',
      requestSingleInstanceLock: () => true, whenReady: async () => {}, exit: vi.fn(), quit: vi.fn(),
    },
    BrowserWindow: FakeWindow,
    ipcMain: new EventEmitter(),
    dialog: { showMessageBox: vi.fn(async () => ({ response: 0 })), showErrorBox: vi.fn() },
    Menu: { buildFromTemplate: vi.fn((template: MenuItemConstructorOptions[]) => template), setApplicationMenu: vi.fn() },
    net: { fetch: vi.fn(async (url: string) => url.startsWith('https://api.github.com/') ? Response.json([{
      tag_name: 'v1.4.0', draft: false, prerelease: true,
      body: '## 更新说明\n- 改善桌面学习提醒。',
      assets: ['mac-arm64.dmg', 'mac-x64.dmg', 'win-x64.exe', 'linux-amd64.deb'].map((suffix) => ({
        name: `mini-classroom-1.4.0-${suffix}`, state: 'uploaded', size: installer.length,
        digest: `sha256:${createHash('sha256').update(installer).digest('hex')}`,
      })),
    }]) : new Response(installer)) },
    session: { defaultSession: { setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn() } },
    shell: { openExternal: vi.fn(async () => {}), openPath: vi.fn(async () => ''), showItemInFolder: vi.fn() },
  };
});

vi.mock('../../src/server/runtime', () => ({ startRuntime: async () => ({ url: 'http://127.0.0.1:12345', stop: async () => {} }) }));
vi.mock('../../src/desktop/data', () => ({ canImportDatabase: vi.fn(), importDatabase: vi.fn() }));

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  environment.directory = mkdtempSync(join(tmpdir(), 'mini-classroom-update-entry-'));
  environment.packaged = true;
  environment.disableChecks = false;
  environment.windows = [];
  const { net, ipcMain } = await import('electron');
  ipcMain.removeAllListeners();
  vi.mocked(net.fetch).mockReset();
  vi.spyOn(globalThis, 'setInterval');
});

afterEach(() => {
  for (const result of vi.mocked(setInterval).mock.results) {
    if (result.type === 'return') clearInterval(result.value);
  }
  vi.restoreAllMocks();
  rmSync(environment.directory, { recursive: true, force: true });
});

describe('桌面公开入口的更新检查', () => {
  it('安装版启动后检查，一键更新会下载完整文件并打开安装包，保留每日检查', async () => {
    const electron = await import('electron');
    await import('../../src/desktop/main');
    await vi.waitFor(() => expect(electron.shell.openPath).toHaveBeenCalledTimes(1));
    const installerPath = vi.mocked(electron.shell.openPath).mock.calls[0]![0];
    expect(readFileSync(installerPath, 'utf8')).toBe('用于测试下载安装的内容，不是可执行程序');
    expect(electron.shell.openExternal).not.toHaveBeenCalled();
    expect(electron.BrowserWindow.getAllWindows()[0]!.setProgressBar).toHaveBeenLastCalledWith(-1);
    expect(electron.dialog.showMessageBox).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      message: '发现微课堂 1.4.0（测试版）', detail: expect.stringContaining('## 更新说明\n- 改善桌面学习提醒。'),
    }));
    expect(setInterval).toHaveBeenCalledWith(expect.any(Function), 24 * 60 * 60 * 1000);
  });

  it.each(['源码运行', '隔离烟测'])('%s 不自动联网，但帮助菜单仍可主动检查', async (mode) => {
    if (mode === '源码运行') environment.packaged = false;
    if (mode === '隔离烟测') environment.disableChecks = true;
    const electron = await import('electron');
    await import('../../src/desktop/main');
    await vi.waitFor(() => expect(electron.Menu.setApplicationMenu).toHaveBeenCalled());
    expect(electron.net.fetch).not.toHaveBeenCalled();
    expect(setInterval).not.toHaveBeenCalled();
    const template = vi.mocked(electron.Menu.buildFromTemplate).mock.calls[0]![0];
    const submenu = template.find((item) => item.label === '帮助')!.submenu as MenuItemConstructorOptions[];
    const checkUpdates = submenu.find((item) => item.label === '检查更新…')!;
    expect(checkUpdates.click).toBeTypeOf('function');
    // 点击真实主进程生成的菜单回调，验证入口能够到达提醒与下载动作。
    Reflect.apply(checkUpdates.click!, undefined, []);
    await vi.waitFor(() => expect(electron.shell.openPath).toHaveBeenCalledTimes(1));
    expect(electron.shell.openExternal).not.toHaveBeenCalled();
    expect(electron.dialog.showMessageBox).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      detail: expect.stringContaining('## 更新说明\n- 改善桌面学习提醒。'),
    }));
  });

  it('版本服务失败仍打开课堂，不误报应用启动失败', async () => {
    const electron = await import('electron');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(electron.net.fetch).mockRejectedValue(new Error('模拟离线'));
    await import('../../src/desktop/main');
    await vi.waitFor(() => expect(console.error).toHaveBeenCalled());
    expect(electron.BrowserWindow.getAllWindows()).toHaveLength(1);
    expect(electron.dialog.showErrorBox).not.toHaveBeenCalled();
    expect(electron.dialog.showMessageBox).not.toHaveBeenCalled();
    expect(electron.app.exit).not.toHaveBeenCalled();
  });

  it('附件下载失败时可从错误提示进入同一版本的 GitHub 页面，不打开残缺文件', async () => {
    const electron = await import('electron');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const originalRequest = vi.mocked(electron.net.fetch).getMockImplementation()!;
    vi.mocked(electron.net.fetch).mockImplementation((url, options) => String(url).startsWith('https://api.github.com/')
      ? originalRequest(url, options) : Promise.resolve(new Response('', { status: 503 })));
    await import('../../src/desktop/main');
    await vi.waitFor(() => expect(electron.shell.openExternal).toHaveBeenCalledExactlyOnceWith('https://github.com/pipdax/mini-classroom/releases/tag/v1.4.0'));
    expect(electron.shell.openPath).not.toHaveBeenCalled();
    expect(electron.dialog.showMessageBox).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ buttons: ['前往 GitHub 手动下载', '稍后再试'] }));
    expect(electron.BrowserWindow.getAllWindows()[0]!.setProgressBar).toHaveBeenLastCalledWith(-1);
  });

  it('后台下载收起窗口但继续传输，菜单可重看进度，完成后仍打开安装包', async () => {
    const electron = await import('electron');
    const originalRequest = vi.mocked(electron.net.fetch).getMockImplementation()!;
    const content = Buffer.from('用于测试下载安装的内容，不是可执行程序');
    let transfer!: ReadableStreamDefaultController<Uint8Array>;
    const cancelled = vi.fn();
    vi.mocked(electron.net.fetch).mockImplementation((url, options) => String(url).startsWith('https://api.github.com/')
      ? originalRequest(url, options)
      : Promise.resolve(new Response(new ReadableStream({ start(controller) { transfer = controller; }, cancel: cancelled }))));
    await import('../../src/desktop/main');
    await vi.waitFor(() => expect(transfer).toBeDefined());
    const progress = electron.BrowserWindow.getAllWindows().find((window) => window.getTitle() === '更新下载 · 微课堂')!;
    const sender = { sender: progress.webContents, senderFrame: progress.webContents.mainFrame };
    electron.ipcMain.emit('update-download:action', sender, 'background');
    expect(progress.hide).toHaveBeenCalledTimes(1);
    expect(cancelled).not.toHaveBeenCalled();
    transfer.enqueue(content.subarray(0, 12));
    await vi.waitFor(() => expect(progress.webContents.send).toHaveBeenLastCalledWith('update-download:state', expect.objectContaining({ progress: 12 / content.length })));
    const template = vi.mocked(electron.Menu.buildFromTemplate).mock.calls[0]![0];
    const help = template.find((item) => item.label === '帮助')!.submenu as MenuItemConstructorOptions[];
    Reflect.apply(help.find((item) => item.label === '检查更新…')!.click!, undefined, []);
    expect(progress.show).toHaveBeenCalledTimes(2);
    expect(electron.net.fetch).toHaveBeenCalledTimes(2);
    transfer.enqueue(content.subarray(12));
    transfer.close();
    await vi.waitFor(() => expect(electron.shell.openPath).toHaveBeenCalledTimes(1));
    expect(progress.isDestroyed()).toBe(true);
    expect(electron.ipcMain.listenerCount('update-download:action')).toBe(0);
    expect(readFileSync(vi.mocked(electron.shell.openPath).mock.calls[0]![0])).toEqual(content);
  });

  it('下载窗口隐藏时，关闭最后一个学习窗口仍退出并中止下载', async () => {
    const electron = await import('electron');
    const originalRequest = vi.mocked(electron.net.fetch).getMockImplementation()!;
    const cancelled = vi.fn();
    vi.mocked(electron.net.fetch).mockImplementation((url, options) => String(url).startsWith('https://api.github.com/')
      ? originalRequest(url, options) : Promise.resolve(new Response(new ReadableStream({ cancel: cancelled }))));
    await import('../../src/desktop/main');
    await vi.waitFor(() => expect(electron.net.fetch).toHaveBeenCalledTimes(2));
    const windows = electron.BrowserWindow.getAllWindows();
    const progress = windows.find((window) => window.getTitle() === '更新下载 · 微课堂')!;
    electron.ipcMain.emit('update-download:action', { sender: progress.webContents, senderFrame: progress.webContents.mainFrame }, 'background');
    windows.find((window) => window !== progress)!.destroy();
    expect(electron.app.quit).toHaveBeenCalledTimes(1);
    const beforeQuit = vi.mocked(electron.app.on).mock.calls.find(([event]) => String(event) === 'before-quit')![1];
    Reflect.apply(beforeQuit, undefined, [{ preventDefault: vi.fn() }]);
    await vi.waitFor(() => expect(cancelled).toHaveBeenCalled());
    expect(electron.shell.openPath).not.toHaveBeenCalled();
    expect(progress.isDestroyed()).toBe(true);
  });
});

describe('下载进度窗口的操作边界', () => {
  it('关闭按钮收起到后台，重新显示可继续查看进度，完成时彻底清理窗口', async () => {
    const { BrowserWindow, ipcMain } = await import('electron');
    const { createDownloadProgressWindow } = await import('../../src/desktop/update-ui/window');
    const onCancel = vi.fn();
    const view = await createDownloadProgressWindow({ resourceRoot: environment.directory, version: '1.5.0', totalBytes: 1024, onCancel });
    const window = BrowserWindow.getAllWindows()[0]!;
    const preventDefault = vi.fn();
    window.emit('close', { preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(window.hide).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
    view.update(0.65);
    view.show();
    expect(window.webContents.send).toHaveBeenLastCalledWith('update-download:state', { version: '1.5.0', totalBytes: 1024, progress: 0.65 });
    expect(window.show).toHaveBeenCalledTimes(2);
    view.close();
    expect(window.isDestroyed()).toBe(true);
    expect(onCancel).not.toHaveBeenCalled();
    expect(ipcMain.listenerCount('update-download:action')).toBe(0);
  });

  it('其他窗口和子框架不能取消下载，当前下载页面的取消按钮有效', async () => {
    const { BrowserWindow, ipcMain } = await import('electron');
    const { createDownloadProgressWindow } = await import('../../src/desktop/update-ui/window');
    const onCancel = vi.fn();
    const view = await createDownloadProgressWindow({ resourceRoot: environment.directory, version: '1.5.0', totalBytes: 1024, onCancel });
    const window = BrowserWindow.getAllWindows()[0]!;
    ipcMain.emit('update-download:action', { sender: {}, senderFrame: window.webContents.mainFrame }, 'cancel');
    ipcMain.emit('update-download:action', { sender: window.webContents, senderFrame: {} }, 'cancel');
    expect(onCancel).not.toHaveBeenCalled();
    ipcMain.emit('update-download:action', { sender: window.webContents, senderFrame: window.webContents.mainFrame }, 'cancel');
    expect(onCancel).toHaveBeenCalledTimes(1);
    view.close();
  });
});
