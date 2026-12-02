import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { HistorySession } from '../../src/web/api';
import { HistorySessionView } from '../../src/web/components/HistorySessionView';
import { MCQ } from '../fixtures/fake-model';

const session: HistorySession = {
  id: 'course-1', startedAt: '2026-10-20T09:00:00Z', finishedAt: null,
  items: [{
    id: 'item-1', purpose: 'new', formLabel: '分步讲解', topicTitle: 'Python',
    point: { id: 'point-1', title: '列表推导式', stage: 'unlearned' },
    explanation: '保留下来的原始讲解', steps: ['先筛选元素', '再转换结果'],
    predict: { scenario: '先预测执行结果', options: ['得到原列表', '得到新列表'], answerIndex: 1, reveal: '会生成一个新列表。' },
    question: { type: 'short_answer', prompt: '说明这个写法的用途', material: null },
    record: null,
  }],
};

describe('完整课程回看界面', () => {
  it('未完成课程保留原讲解、分步、预测和题目，未作答不伪装成批改结果', () => {
    const html = renderToStaticMarkup(createElement(HistorySessionView, { session, number: 1, allTopics: true, onDeleted: () => {} }));
    for (const text of ['课程 1', '未完成', '未作答', 'Python · 列表推导式', '保留下来的原始讲解', '先筛选元素', '再转换结果', '先预测执行结果', '会生成一个新列表。', '说明这个写法的用途']) {
      expect(html).toContain(text);
    }
    expect(html).toContain('href="#/learn"');
    expect(html).not.toContain('我的作答');
    expect(html).not.toContain('参考答案');
    expect(html).not.toContain('答错');
    expect(html).toContain('aria-label="删除历史课程内容：列表推导式"');
    expect(html).not.toContain('重新生成');
  });

  it('提前结束的课程仍显示未作答内容，但不提供继续作答入口', () => {
    const html = renderToStaticMarkup(createElement(HistorySessionView, {
      session: { ...session, finishedAt: '2026-10-20T10:00:00Z' }, number: 2, allTopics: false, onDeleted: () => {},
    }));
    expect(html).toContain('课程 2');
    expect(html).toContain('已结束');
    expect(html).toContain('未作答');
    expect(html).toContain('保留下来的原始讲解');
    expect(html).not.toContain('href="#/learn"');
  });

  it('已作答内容继续展示批改、自评与原有申诉记录', () => {
    const item = session.items[0]!;
    const answered: HistorySession = { ...session, items: [{ ...item, record: {
      attemptId: 'attempt-1', at: '2026-10-20T09:05:00Z', kind: 'lesson', form: 'explain_steps', formLabel: '分步讲解',
      explanation: item.explanation, steps: item.steps, question: MCQ,
      answer: { choice: MCQ.answerIndex }, correct: true, errorType: null, feedback: '回答符合题意', selfRating: 'good',
      appeal: { reason: '请核对', outcome: 'accepted', feedback: '已核实原回答正确', at: '2026-10-20T09:06:00Z' }, voided: false,
    } }] };
    const html = renderToStaticMarkup(createElement(HistorySessionView, { session: answered, number: 1, allTopics: true, onDeleted: () => {} }));
    expect(html).toContain('答对 · 自评良好');
    expect(html).toContain('回答符合题意');
    expect(html).toContain('申诉成立，改判答对');
    expect(html).toContain('已核实原回答正确');
    expect(html).not.toContain('未作答');
    expect(html).toContain('aria-label="删除历史课程内容：列表推导式"');
  });
});
