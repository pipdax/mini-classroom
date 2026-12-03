import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DEFAULT_USER_SETTINGS } from '../../src/settings';
import { ReviewIntensitySettings } from '../../src/web/screens/PersonalizationScreen';
import { TopicReviewSettings } from '../../src/web/screens/TopicScreen';

describe('复习强度设置', () => {
  it.each(['none', 'high', 'low'] as const)('%s 档显示选中状态、生效时机和具体安排', (reviewIntensity) => {
    const html = renderToStaticMarkup(createElement(ReviewIntensitySettings, {
      settings: { ...DEFAULT_USER_SETTINGS, reviewIntensity },
      save: async () => true,
    }));
    expect(html).toContain('aria-label="复习强度"');
    expect(html).toContain('data-tour="review-intensity"');
    expect(html).toContain('改动从下一节生效');
    expect(html).toContain('正在进行的课堂保持原样');
    expect(html).toContain('同时修改本次课程');
    expect(html).toContain('保留讲解和已作答记录');
    const checkbox = html.match(/<input[^>]*type="checkbox"[^>]*>/)?.[0];
    expect(checkbox).toBeDefined();
    expect(checkbox).not.toContain('checked');
    expect(html).toContain(`<button type="button" aria-pressed="${reviewIntensity === 'low'}">低 · 轻量巩固</button>`);
    expect(html).toContain(`<button type="button" aria-pressed="${reviewIntensity === 'high'}">高 · 持续巩固</button>`);
    expect(html).toContain(`<button type="button" aria-pressed="${reviewIntensity === 'none'}">不复习</button>`);
    expect(html).toContain('仅影响跟随全局设置的主题');
    expect(html).toContain(reviewIntensity === 'none' ? '不会自动变成熟练' : reviewIntensity === 'low' ? '连续两次在不同日期答对' : '持续安排间隔复习');
  });

  it.each([[null, '跟随全局设置'], ['none', '不复习'], ['low', '低 · 轻量巩固'], ['high', '高 · 持续巩固']] as const)('主题设置 %s 保留选中值与生效提示，使用紧凑控件', (intensity, selectedLabel) => {
    const html = renderToStaticMarkup(createElement(TopicReviewSettings, { intensity, save: async () => {} }));
    expect(html).toContain('aria-label="这个主题的复习力度"');
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-haspopup="listbox"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain(`value="${intensity ?? 'inherit'}"`);
    expect(html).toContain(selectedLabel);
    expect(html).toContain('从下一节生效');
    expect(html).toContain('单独设置只影响这个主题');
    expect(html).toContain('class="select topic-review-control"');
    expect(html).not.toContain('<section');
    expect(html).not.toMatch(/<p(?:\s|>)/);
  });
});
