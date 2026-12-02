import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { getTourLayout, type TourRect } from '../../src/web/onboarding';
import { HomeScreen } from '../../src/web/screens/HomeScreen';

function overlaps(a: TourRect, b: TourRect) {
  return a.left < b.left + b.width && a.left + a.width > b.left && a.top < b.top + b.height && a.top + a.height > b.top;
}

describe('教程提示的位置', () => {
  it.each([
    { name: '桌面底部设置', target: { left: 12, top: 852, width: 200, height: 32 }, viewport: { width: 1440, height: 900 }, card: { width: 380, height: 268 } },
    { name: '手机顶部导航', target: { left: 12, top: 116, width: 366, height: 44 }, viewport: { width: 390, height: 844 }, card: { width: 358, height: 284 } },
    { name: '手机底部设置', target: { left: 12, top: 788, width: 366, height: 44 }, viewport: { width: 390, height: 844 }, card: { width: 358, height: 284 } },
    { name: '右上角帮助', target: { left: 1364, top: 40, width: 32, height: 32 }, viewport: { width: 1440, height: 900 }, card: { width: 380, height: 268 } },
    { name: '窄屏输入框', target: { left: 36, top: 230, width: 248, height: 96 }, viewport: { width: 320, height: 568 }, card: { width: 288, height: 280 } },
  ])('$name：提示完整可见，有足够空间时不遮住正在介绍的入口', ({ target, viewport, card }) => {
    const layout = getTourLayout(target, viewport, card);
    expect(layout.spotlight).not.toBeNull();
    expect(layout.card.left).toBeGreaterThanOrEqual(16);
    expect(layout.card.top).toBeGreaterThanOrEqual(16);
    expect(layout.card.left + card.width).toBeLessThanOrEqual(viewport.width - 16);
    expect(layout.card.top + card.height).toBeLessThanOrEqual(viewport.height - 16);
    const space = Math.max(target.top - 22, viewport.height - target.top - target.height - 22);
    if (viewport.width >= 1000 || space >= card.height + 16) {
      expect(overlaps({ ...layout.card, ...card }, layout.spotlight!)).toBe(false);
    }
  });

  it('目标暂时缺失或完全不在屏幕上时仍显示可操作的提示，不留下错位高亮', () => {
    for (const target of [null, { left: -400, top: 0, width: 100, height: 44 }, { left: 10, top: 10, width: 0, height: 0 }]) {
      expect(getTourLayout(target, { width: 390, height: 844 }, { width: 358, height: 280 })).toEqual({
        spotlight: null, card: { left: 16, top: 282 },
      });
    }
  });

  it('部分离屏的入口只高亮可见区域', () => {
    const layout = getTourLayout({ left: -10, top: -20, width: 200, height: 100 }, { width: 390, height: 844 }, { width: 358, height: 280 });
    expect(layout.spotlight).toEqual({ left: 4, top: 4, width: 192, height: 82 });
  });
});

describe('首页教程入口', () => {
  it('没有学习主题时也提供有文字标签的问号按钮，并保留历史课程入口', () => {
    const html = renderToStaticMarkup(createElement(HomeScreen, {
      topics: [], topicsError: '', onTopicsChanged: () => {}, onStart: () => {}, onOpenTutorial: () => {},
    }));
    expect(html).toMatch(/<button[^>]*aria-label="打开使用教程"[^>]*>/);
    expect(html).toContain('title="使用教程"');
    expect(html).toContain('href="#/history"');
    expect(html).toContain('添加第一个主题');
  });
});
