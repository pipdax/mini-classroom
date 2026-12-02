import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../src/web/api';
import { HomeScreen } from '../../src/web/screens/HomeScreen';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('页面使用真实时间', () => {
  it('浏览器留有模拟时间时，首页仍显示系统当天日期', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 11, 12));
    vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'weiketang.devNow' ? '2040-01-02T09:00' : null });

    const html = renderToStaticMarkup(createElement(HomeScreen, {
      topics: [], topicsError: '', onTopicsChanged: () => {}, onStart: () => {}, onOpenTutorial: () => {},
    }));
    expect(html).toContain('<time>11月11日星期三</time>');
  });

  it.each(['2040-01-02T09:00', 'invalid'])('遗留模拟时间 %s 不影响接口请求', async (stored) => {
    vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'weiketang.devNow' ? stored : null });
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ topics: [] }));
    vi.stubGlobal('fetch', fetchMock);

    expect(await api.listTopics()).toEqual({ topics: [] });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [path, options] = fetchMock.mock.calls[0]!;
    expect(path).toBe('/api/topics');
    expect(new Headers(options?.headers).has('X-Dev-Now')).toBe(false);
  });
});
