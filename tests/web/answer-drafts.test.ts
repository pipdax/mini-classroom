import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { type AnswerResult, type LessonDrafts, createAnswerDrafts } from '../../src/web/answer-drafts';
import type { Session, SessionItem } from '../../src/web/api';
import { SessionFlow } from '../../src/web/screens/LearnScreen';
import { createWindowDrafts, WindowDrafts } from '../../src/web/window-drafts';

const question: SessionItem = {
  id: 'q1', kind: 'lesson', purpose: 'new', form: 'explain_steps', formLabel: '分步讲解',
  knowledgePointId: 'point', title: '类型判断', topicTitle: 'TypeScript', excluded: false, estSeconds: 120,
  explanation: '先判断类型，再操作。', steps: ['第一步', '第二步'], predict: null,
  question: { type: 'short_answer', prompt: '如何操作？', material: null }, attempt: null,
};

function renderItem(drafts: LessonDrafts, item = question) {
  const session: Session = {
    id: 'lesson-1', startedAt: '2026-12-15T00:00:00Z', budgetSeconds: 600, reviewIntensity: 'high',
    guidance: null, items: [item],
  };
  return renderToStaticMarkup(createElement(SessionFlow, { session, drafts, onFinished: () => {} }));
}

describe('切换页面后继续答题', () => {
  it('同一节的同一题恢复最后一次编辑，保留换行、缩进和预测选择', () => {
    const drafts = createAnswerDrafts();
    const lesson = drafts.resume('lesson-1');
    lesson.set('q1', { draft: { text: '初稿', choice: null }, prediction: 0 });
    const edited = { draft: { text: '检查类型\n  再计算\n', choice: null }, prediction: 0 };
    lesson.set('q1', edited);

    const resumed = drafts.resume('lesson-1');
    expect(resumed.get('q1')).toEqual(edited);
    expect(resumed.get('replacement')).toBeUndefined();
    expect(drafts.resume('lesson-2').get('q1')).toBeUndefined();
  });

  it('选择第一项和“不知道”分别保留，结束课堂后清除未提交的作答', () => {
    const drafts = createAnswerDrafts();
    const lesson = drafts.resume('lesson-1');
    lesson.set('q1', { draft: { text: '', choice: 0 }, prediction: null });
    lesson.set('q2', { draft: { text: '', choice: -1 }, prediction: null });
    expect(drafts.resume('lesson-1').get('q1')?.draft.choice).toBe(0);
    expect(drafts.resume('lesson-1').get('q2')?.draft.choice).toBe(-1);
    lesson.clear();
    expect(drafts.resume('lesson-1').size).toBe(0);
  });

  it('分步讲解首次进入要逐步阅读，带草稿返回时可以直接修改和提交，换题后重新开始', () => {
    const drafts = createAnswerDrafts().resume('lesson-1');
    expect(renderItem(drafts)).not.toContain('aria-label="作答"');
    const text = '先判断类型\n  再计算';
    drafts.set(question.id, { draft: { text, choice: null }, prediction: null });
    const resumed = renderItem(drafts);
    expect(resumed).toContain('第二步');
    expect(resumed).toContain(`aria-label="作答">${text}</textarea>`);
    expect(resumed).toMatch(/<button[^>]*class="btn primary">提交<\/button>/);
    const replacement = renderItem(drafts, { ...question, id: 'new-item' });
    expect(replacement).not.toContain(text);
    expect(replacement).not.toContain('aria-label="作答"');
  });

  it('预测后返回保留选项和批改中的原文，不能重复提交', () => {
    const drafts = createAnswerDrafts().resume('lesson-1');
    const pending = new Promise<AnswerResult>(() => {});
    drafts.set(question.id, { draft: { text: '提交中的回答', choice: null }, prediction: 0, pending });
    const html = renderItem(drafts, {
      ...question, steps: null, predict: { scenario: '预测结果', options: ['甲', '乙'], answerIndex: 0, reveal: '结果为甲' },
    });
    expect(html).toContain('预测对了');
    expect(html).toContain('提交中的回答');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>AI 批改中…<\/button>/);
    expect(html).not.toContain('>提交</button>');
  });

  it('离开期间批改成功，返回时以实际作答为准，不能用旧草稿覆盖', () => {
    const drafts = createAnswerDrafts().resume('lesson-1');
    drafts.set(question.id, { draft: { text: '旧草稿', choice: null }, prediction: null });
    const html = renderItem(drafts, { ...question, attempt: {
      attemptId: 'attempt-1', correct: true, errorType: null, feedback: '答对了', needsRating: true,
      answer: { text: '最终答案' }, reveal: null, appeal: null, voided: false,
    } });
    expect(html).toContain('最终答案');
    expect(html).not.toContain('旧草稿');
    expect(html).toContain('回答起来感觉');
    expect(html).not.toContain('>提交</button>');
  });

  it('申诉失败后回到原题，申诉完成后仅显示正式结果，不跳到下一道题也不重复提交', () => {
    const store = createWindowDrafts();
    const result: AnswerResult = {
      attemptId: 'attempt-1', correct: false, errorType: 'misconception', feedback: '请核对', needsRating: false,
      answer: { text: '我的答案' }, reveal: null, appeal: null, voided: false,
    };
    const render = (attempt: AnswerResult) => {
      const session: Session = {
        id: 'lesson-1', startedAt: '2026-12-15T00:00:00Z', budgetSeconds: 600, reviewIntensity: 'high', guidance: null,
        items: [{ ...question, attempt }, { ...question, id: 'q2', title: '另一题', steps: null }],
      };
      return renderToStaticMarkup(createElement(WindowDrafts.Provider, { value: store },
        createElement(SessionFlow, { session, drafts: new Map(), onFinished: () => {} })));
    };
    store.set('lesson:position', { sessionId: 'lesson-1', itemId: question.id });
    store.set('appeal:attempt-1', '补充解释\n第二行');
    expect(render(result)).toContain('补充解释\n第二行');
    expect(render(result)).toContain('提交申诉');
    const finished = render({ ...result, appeal: { outcome: 'rejected', reason: '最终说明', feedback: '维持原判', at: '2026-12-15T00:03:00Z' } });
    expect(finished).toContain('维持原判');
    expect(finished).not.toContain('提交申诉');
    expect(finished).not.toContain('补充解释');
    store.clear();
    expect(render(result)).not.toContain('补充解释');
    expect(render(result)).toContain('>另一题</h1>');
  });
});
