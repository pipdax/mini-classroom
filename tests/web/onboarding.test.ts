import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { getTourExitGeometry, getTourLayout, type TourRect } from '../../src/web/onboarding';
import { OnboardingTour } from '../../src/web/components/OnboardingTour';
import { HomeScreen } from '../../src/web/screens/HomeScreen';

function overlaps(a: TourRect, b: TourRect) {
  return a.left < b.left + b.width && a.left + a.width > b.left && a.top < b.top + b.height && a.top + a.height > b.top;
}

describe('教程开始前的欢迎卡片', () => {
  it('先欢迎用户并提供开始和跳过入口，不显示步骤编号或区域加载提示', () => {
    const html = renderToStaticMarkup(createElement(OnboardingTour, {
      index: 0, ready: true, closing: false, onChange: () => {}, onClose: () => {}, onDismiss: () => {},
    }));
    expect(html).toContain('欢迎来到微课堂');
    expect(html).toContain('首页右上角的问号');
    expect(html).toContain('>开始了解</button>');
    expect(html).toContain('>暂时跳过</button>');
    expect(html).not.toContain('上一步');
    expect(html).not.toContain('tour-progress');
    expect(html).not.toContain('该区域尚未显示');
  });

  it('欢迎后仍从正式第一步开始计数，并允许返回欢迎卡片', () => {
    const html = renderToStaticMarkup(createElement(OnboardingTour, {
      index: 1, ready: true, closing: false, onChange: () => {}, onClose: () => {}, onDismiss: () => {},
    }));
    expect(html).toContain('先配置好 AI 模型');
    expect(html).toContain('使用教程 · 1 / 13');
    const previous = html.match(/<button[^>]*>上一步<\/button>/)?.[0];
    expect(previous).toBeDefined();
    expect(previous).not.toContain('disabled');
  });
});

describe('教程跨页面切换', () => {
  it('页面切换期间暂停前后切步，但仍允许跳过和关闭', () => {
    const html = renderToStaticMarkup(createElement(OnboardingTour, {
      index: 3, ready: false, closing: false, onChange: () => {}, onClose: () => {}, onDismiss: () => {},
    }));
    expect(html).toContain('正在打开对应页面');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>上一步<\/button>/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>下一步<\/button>/);
    const skip = html.match(/<button[^>]*>跳过教程<\/button>/)?.[0];
    const close = html.match(/<button[^>]*aria-label="关闭教程"[^>]*>/)?.[0];
    expect(skip).toBeDefined();
    expect(close).toBeDefined();
    expect(skip).not.toContain('disabled');
    expect(close).not.toContain('disabled');
  });

  it('页面已切换但区域还在加载时，说明自动定位并允许继续，避免卡住教程', () => {
    const html = renderToStaticMarkup(createElement(OnboardingTour, {
      index: 3, ready: true, closing: false, onChange: () => {}, onClose: () => {}, onDismiss: () => {},
    }));
    expect(html).toContain('内容载入后会自动定位');
    const next = html.match(/<button[^>]*>下一步<\/button>/)?.[0];
    expect(next).toBeDefined();
    expect(next).not.toContain('disabled');
  });
});

describe('教程退出的落点', () => {
  it.each([
    { name: '桌面', card: { left: 234, top: 630, width: 380, height: 254 }, help: { left: 1346, top: 44, width: 32, height: 32 }, viewport: { width: 1440, height: 900 } },
    { name: '手机', card: { left: 16, top: 272, width: 288, height: 242 }, help: { left: 260, top: 100, width: 44, height: 44 }, viewport: { width: 320, height: 568 } },
  ])('$name：卡片中心落在问号中心，缩小后的卡片完整收进按钮', ({ card, help, viewport }) => {
    const motion = getTourExitGeometry(card, help, viewport);
    expect(card.left + card.width / 2 + motion.translateX).toBeCloseTo(help.left + help.width / 2);
    expect(card.top + card.height / 2 + motion.translateY).toBeCloseTo(help.top + help.height / 2);
    expect(motion.scale).toBeGreaterThan(0);
    expect(motion.scale).toBeLessThan(1);
    expect(card.width * motion.scale).toBeLessThanOrEqual(help.width);
    expect(card.height * motion.scale).toBeLessThanOrEqual(help.height);
    // 收拢开始时遮罩覆盖四角，避免动画第一帧突然露出背景。
    for (const x of [0, viewport.width]) {
      for (const y of [0, viewport.height]) {
        expect(Math.hypot(x - motion.centerX, y - motion.centerY)).toBeLessThanOrEqual(motion.radius);
      }
    }
  });
});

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
