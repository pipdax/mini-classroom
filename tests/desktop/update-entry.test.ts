import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MenuItemConstructorOptions, MessageBoxOptions } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const environment = vi.hoisted(() => ({ directory: '', packaged: true, disableChecks: false, windows: [] as unknown[] }));

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  const { createHash } = await import('node:crypto');
  const installer = Buffer.from('用于测试下载安装的内容，不是可执行程序');
  class FakeWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() });
    show = vi.fn();
    setProgressBar = vi.fn();
    setTitle = vi.fn();
    loadURL = vi.fn(async () => { this.emit('ready-to-show'); });
    constructor() { super(); environment.windows.push(this); }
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
    dialog: { showMessageBox: vi.fn(async (_window, options: MessageBoxOptions) => {
      if (options.title === '正在下载更新') {
        return new Promise((resolve) => options.signal!.addEventListener('abort', () => resolve({ response: 0 }), { once: true }));
      }
      return { response: 0 };
    }), showErrorBox: vi.fn() },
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
  const { net } = await import('electron');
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
});
