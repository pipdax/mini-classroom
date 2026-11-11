import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HistoryCalendar } from '../../src/web/components/HistoryCalendar';
import { adjacentMonth, calendarWeeks, localDay } from '../../src/web/history-calendar';

afterEach(() => vi.useRealTimers());

describe('历史课程月历', () => {
  it('以周一开始，闰年二月的 29 天完整且不重复', () => {
    const weeks = calendarWeeks('2024-02');
    expect(weeks.every(week => week.length === 7)).toBe(true);
    expect(weeks[0]).toEqual([null, null, null, '2024-02-01', '2024-02-02', '2024-02-03', '2024-02-04']);
    const days = weeks.flat().filter(day => day !== null);
    expect(days).toHaveLength(29);
    expect(new Set(days).size).toBe(29);
    expect(days.at(-1)).toBe('2024-02-29');
    expect(calendarWeeks('2025-02').flat().filter(Boolean)).toHaveLength(28);
  });

  it('月末和跨年切换不会跳过月份，并支持六周月份', () => {
    expect(adjacentMonth('2026-12', 1)).toBe('2027-01');
    expect(adjacentMonth('2026-01', -1)).toBe('2025-12');
    expect(calendarWeeks('2026-03')).toHaveLength(6);
    expect(adjacentMonth('0001-01', -1)).toBeNull();
    expect(adjacentMonth('9999-12', 1)).toBeNull();
    expect(() => calendarWeeks('2026-13')).toThrow('月份格式');
  });

  it('今天按设备当地日期标记，有课日期可回看，无课日期没有虚假入口', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 11, 0, 5));
    expect(localDay()).toBe('2026-11-11');
    const html = renderToStaticMarkup(createElement(HistoryCalendar, {
      month: '2026-11', days: [{ day: '2026-11-11', sessionCount: 2, pointCount: 4 }], onMonthChange: () => {},
    }));
    expect(html).toContain('2026年11月学习日历');
    expect(html).toContain('aria-current="date"');
    expect(html).toContain('href="#/review/2026-11-11"');
    expect(html).toContain('2026-11-11，2 节课程，4 个知识点，查看课程');
    expect(html).not.toContain('href="#/review/2026-11-12"');
  });

  it('过去模拟时间产生的未来日期仍能回看，链接保留主题', () => {
    const topicId = '主题 / A&B';
    const html = renderToStaticMarkup(createElement(HistoryCalendar, {
      month: '2040-01', topicId, days: [{ day: '2040-01-02', sessionCount: 1, pointCount: 2 }], onMonthChange: () => {},
    }));
    expect(html).toContain(`href="#/review/2040-01-02?topic=${encodeURIComponent(topicId)}"`);
    expect(html).not.toContain('这个月没有课程');
  });

  it('没有课程的月份仍可切换月份，并说明如何找到记录', () => {
    const html = renderToStaticMarkup(createElement(HistoryCalendar, { month: '2026-11', days: [], onMonthChange: () => {} }));
    expect(html).toContain('这个月没有课程');
    expect(html).toContain('aria-label="上个月"');
    expect(html).toContain('aria-label="下个月"');
    expect(html).toContain('本月');
    expect(html).not.toContain('href="#/review/');
  });
});
