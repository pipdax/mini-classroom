import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyTheme, readTheme, saveTheme } from '../../src/web/theme';

/** 外观只保存在当前浏览器；存储不可用时仍应能切换，不影响学习。 */
describe('日间与暖纸灰夜间模式', () => {
  let values: Map<string, string>;
  let root: { dataset: Record<string, string> };
  let themeColor: { setAttribute: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    values = new Map();
    root = { dataset: {} };
    themeColor = { setAttribute: vi.fn() };
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }), localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    } });
    vi.stubGlobal('document', { documentElement: root, querySelector: () => themeColor });
    vi.stubGlobal('getComputedStyle', () => ({
      getPropertyValue: () => root.dataset.theme === 'warm' ? ' #b4ada2 ' : ' #f5f6f3 ',
    }));
  });

  afterEach(() => vi.unstubAllGlobals());

  it('首次使用保留日间模式，不随系统深色偏好自动改变', () => {
    expect(readTheme()).toBe('light');
  });

  it.each(['warm', 'light'] as const)('保存 %s 后，重新读取仍是用户选择的模式', theme => {
    saveTheme(theme);
    expect(readTheme()).toBe(theme);
  });

  it('未知的存储值回到日间模式', () => {
    values.set('weiketang.theme', 'unknown');
    expect(readTheme()).toBe('light');
  });

  it('切换立即更新整页外观和浏览器顶栏颜色，可以切回日间', () => {
    applyTheme('warm');
    expect(root.dataset.theme).toBe('warm');
    expect(themeColor.setAttribute).toHaveBeenLastCalledWith('content', '#b4ada2');
    applyTheme('light');
    expect(root.dataset.theme).toBe('light');
    expect(themeColor.setAttribute).toHaveBeenLastCalledWith('content', '#f5f6f3');
  });

  it('浏览器禁止访问存储时仍可以应用当前模式', () => {
    Object.defineProperty(window, 'localStorage', { get() { throw new Error('存储被禁用'); } });
    expect(readTheme()).toBe('light');
    expect(() => saveTheme('warm')).not.toThrow();
    expect(() => applyTheme('warm')).not.toThrow();
    expect(root.dataset.theme).toBe('warm');
  });

  it('存储空间不足时保存失败不影响当前界面', () => {
    window.localStorage.setItem = () => { throw new Error('空间不足'); };
    applyTheme('warm');
    expect(() => saveTheme('warm')).not.toThrow();
    expect(root.dataset.theme).toBe('warm');
  });

  it('应用脚本加载前就恢复暖纸灰，避免先显示日间白底', () => {
    saveTheme('warm');
    const html = readFileSync(new URL('../../src/web/index.html', import.meta.url), 'utf8');
    const bootstrap = html.match(/<script>([\s\S]*?)<\/script>/)![1]!;
    runInNewContext(bootstrap, { document, localStorage: window.localStorage });
    expect(root.dataset.theme).toBe('warm');
  });

  it('加载前无法读取存储也不阻止应用启动', () => {
    const html = readFileSync(new URL('../../src/web/index.html', import.meta.url), 'utf8');
    const bootstrap = html.match(/<script>([\s\S]*?)<\/script>/)![1]!;
    expect(() => runInNewContext(bootstrap, {
      document, localStorage: { getItem() { throw new Error('存储被禁用'); } },
    })).not.toThrow();
    expect(root.dataset.theme).not.toBe('warm');
  });
});
