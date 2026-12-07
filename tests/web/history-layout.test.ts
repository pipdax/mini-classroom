import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../../src/web/App';
import { useResource } from '../../src/web/hooks';
import { type Route, useRoute } from '../../src/web/router';

vi.mock('../../src/web/hooks', () => ({ useResource: vi.fn() }));
vi.mock('../../src/web/router', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/web/router')>(),
  useRoute: vi.fn(),
}));

function render(route: Route, data: unknown) {
  vi.mocked(useRoute).mockReturnValue(route);
  const resource = (value: unknown) => ({ data: value, error: '', loading: value === null, reload: vi.fn() });
  vi.mocked(useResource).mockReset()
    .mockReturnValueOnce(resource({ seen: true }))
    .mockReturnValueOnce(resource([{ id: 'topic-1', title: 'Web 基础', graphStatus: 'ready', status: 'active', placementStatus: 'completed' }]))
    .mockReturnValueOnce(resource(data));
  return renderToStaticMarkup(createElement(App));
}

/** 日期入口和当天回看都属于历史课程，应始终保留应用主导航。 */
describe('历史课程的公共页面布局', () => {
  it.each([
    { name: '日期入口', route: { name: 'history', month: '2026-12' } as Route, data: [{ day: '2026-12-02', sessionCount: 2, pointCount: 3 }] },
    { name: '当天回看', route: { name: 'review', day: '2026-12-02' } as Route, data: { day: '2026-12-02', topic: null, sessions: [], entries: [] } },
  ])('$name：保留完整主导航、主题入口，并选中历史课程', ({ route, data }) => {
    const html = render(route, data);
    const navigation = html.match(/<nav\b[^>]*aria-label="主导航"[\s\S]*?<\/nav>/)?.[0];
    expect(navigation).toBeDefined();
    for (const label of ['首页', '今天', '历史课程', '认知地图', '认知星图', '速查表与导出', '个性化', '设置', 'Web 基础']) {
      expect(navigation).toContain(label);
    }
    const historyLink = navigation?.match(/<a\b[^>]*href="#\/history"[^>]*>/)?.[0];
    expect(historyLink).toContain('aria-current="page"');
    expect(navigation!.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html.match(/<main\b/g)).toHaveLength(1);
    expect(html.match(/aria-label="微课堂首页"/g)).toHaveLength(1);
    expect(html).toContain('aria-label="打开菜单"');
  });

  it('历史课程教程只定位页面内容，主导航不抢占高亮目标', () => {
    const html = render({ name: 'history', month: '2026-12' }, []);
    const content = html.match(/<main\b[^>]*>[\s\S]*?<\/main>/)?.[0];
    expect(content).toContain('data-tour="history"');
    expect(html.match(/data-tour="history"/g)).toHaveLength(1);
  });

  it('课程加载过程中也保留主导航，用户可以离开回看页面', () => {
    const html = render({ name: 'review', day: '2026-12-02', topicId: 'topic-1' }, null);
    expect(html).toContain('aria-label="主导航"');
    expect(html).toContain('正在读取');
    expect(html).toContain('href="#/history?topic=topic-1&amp;month=2026-12"');
  });
});
