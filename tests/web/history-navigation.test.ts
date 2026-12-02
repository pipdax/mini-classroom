import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryItem, HistorySession } from '../../src/web/api';
import { HistorySessionView } from '../../src/web/components/HistorySessionView';
import { useResource } from '../../src/web/hooks';
import { DayReviewPage } from '../../src/web/screens/DayReviewPage';

vi.mock('../../src/web/hooks', () => ({ useResource: vi.fn() }));

function item(id: string, pointId: string, title: string): HistoryItem {
  return {
    id, purpose: 'new', formLabel: '分步讲解', topicTitle: 'Web',
    point: { id: pointId, title, stage: 'recall' },
    explanation: '保留当时的讲解', steps: null, predict: null,
    question: { type: 'short_answer', prompt: '说明这个知识点的用途。', material: null }, record: null,
  };
}

const sessions: HistorySession[] = [
  { id: 'session-1', startedAt: '2026-12-02T01:00:00Z', finishedAt: '2026-12-02T01:10:00Z', items: [
    item('item-1', 'point-1', '三层 Web 架构'),
    item('item-2', 'point-1', '三层 Web 架构'),
    item('item-3', 'point-2', 'URL 与 DNS 定位'),
  ] },
  { id: 'session-2', startedAt: '2026-12-02T02:00:00Z', finishedAt: null, items: [item('item-1', 'point-1', '三层 Web 架构')] },
  { id: 'session-3', startedAt: '2026-12-02T03:00:00Z', finishedAt: null, items: [] },
];

function render() {
  return renderToStaticMarkup(createElement(DayReviewPage, { day: '2026-12-02', topicId: 'topic-1' }));
}

/** 目录应按课程定位原内容，不能把复习过的同一知识点跳到另一节课程。 */
describe('历史课程导航', () => {
  beforeEach(() => {
    vi.mocked(useResource).mockReturnValue({
      data: { topic: null, sessions, entries: [] }, loading: false, error: '', reload: vi.fn(),
    });
  });

  it('默认选择课程导航，原知识点、掌握状态、认知地图和重新学习入口保留在另一个 Tab', () => {
    const html = render();
    const tabs = [...html.matchAll(/<button\b[^>]*role="tab"[^>]*>[\s\S]*?<\/button>/g)].map(match => match[0]);
    expect(tabs).toHaveLength(2);
    expect(tabs[0]).toContain('aria-selected="true"');
    expect(tabs[0]).toContain('课程导航');
    expect(tabs[1]).toContain('aria-selected="false"');
    expect(tabs[1]).toContain('知识点');
    expect(html).toContain('href="#/map/point-1"');
    expect(html).toContain('href="#/map/point-2"');
    expect(html).toContain('回忆');
    expect(html).toContain('重新学习其中已学会的 2 个');
    expect(html).toContain('href="#/history?topic=topic-1&amp;month=2026-12"');
  });

  it('课程只显示编号，空课程也能定位，同节知识点去重但不同节分别保留', () => {
    const html = render();
    const navigation = html.match(/<nav class="history-course-navigation"[\s\S]*?<\/nav>/)![0];
    const courseLabels = [...navigation.matchAll(/class="history-course-link"[^>]*>([^<]*)<\/button>/g)].map(match => match[1]);
    expect(courseLabels).toEqual(['课程1', '课程2', '课程3']);
    expect(navigation.match(/class="history-point-capsule"/g)).toHaveLength(3);
    expect(navigation.match(/>三层 Web 架构<\/button>/g)).toHaveLength(2);
    expect(navigation).not.toContain('未完成');
    expect(navigation).not.toContain('已结束');
    expect(navigation).not.toContain('<time');
  });

  it('所有导航都指向已渲染的内容，同一内容在不同课程中的目标不冲突', () => {
    const html = render();
    const navigation = html.match(/<nav class="history-course-navigation"[\s\S]*?<\/nav>/)![0];
    const targets = [...navigation.matchAll(/aria-controls="([^"]+)"/g)].map(match => match[1]);
    expect(new Set(targets).size).toBe(targets.length);
    for (const target of targets) expect(html).toContain(`id="${target}" class="history-scroll-target" tabindex="-1"`);

    const capsuleTargets = [...navigation.matchAll(/class="history-point-capsule" aria-controls="([^"]+)"[^>]*>三层 Web 架构<\/button>/g)].map(match => match[1]);
    for (const [index, session] of sessions.slice(0, 2).entries()) {
      const content = renderToStaticMarkup(createElement(HistorySessionView, { session, number: index + 1, allTopics: true, onDeleted: () => {} }));
      const firstContentId = content.match(/<div id="([^"]+)" class="history-scroll-target"/g)![0];
      expect(firstContentId).toContain(`id="${capsuleTargets[index]}"`);
    }
  });

  it('没有课程时不展示空导航', () => {
    vi.mocked(useResource).mockReturnValue({ data: { topic: null, sessions: [], entries: [] }, loading: false, error: '', reload: vi.fn() });
    const html = render();
    expect(html).toContain('这一天没有课程记录');
    expect(html).not.toContain('role="tablist"');
  });
});
