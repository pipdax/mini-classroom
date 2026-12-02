import { describe, expect, it } from 'vitest';
import { type MemoryState, UNLEARNED, applyLessonOutcome, applyReviewOutcome, isDue, relearn, reviewCompleted, reviewDueAt } from '../../src/domain/memory';
import { assemble, type PoolItem } from '../../src/domain/assemble';
import { type GraphPoint } from '../../src/domain/edge';
import { masteryOf } from '../../src/domain/mastery';
import { planPool } from '../../src/domain/plan-pool';
import { EMPTY_REVIEW_PROGRESS, nextReviewProgress } from '../../src/domain/review';

const day1 = new Date('2026-11-03T09:00:00Z');
const day2 = new Date('2026-11-04T09:00:00Z');
const easy = { correct: true, selfRating: 'easy' } as const;
const good = { correct: true, selfRating: 'good' } as const;
const forms = { explainForm: 'explain_direct', questionForm: 'mcq' };

describe('不复习与主题独立设置', () => {
  const learned = applyLessonOutcome(UNLEARNED, forms, good, day1);
  const later = new Date('2027-11-03T09:00:00Z');
  const point = (id: string, reviewIntensity: GraphPoint['reviewIntensity'] = null): GraphPoint => ({
    id, topicId: id, position: 0, prerequisiteIds: [], reviewIntensity,
  });
  const item = (id: string, kind: PoolItem['kind'], questionForm = 'mcq'): PoolItem => ({
    id, knowledgePointId: id, kind, form: kind === 'lesson' ? 'explain_direct' : questionForm, questionForm, estSeconds: 60,
  });

  it.each(['recall', 'apply', 'retain'] as const)('不复习时 %s 不再到期，也不被当作已完成巩固', (stage) => {
    const state = { ...learned, stage, pendingContrast: true };
    const before = structuredClone(state);
    expect(reviewDueAt(state, 'none')).toBeNull();
    expect(isDue(state, later, 'none')).toBe(false);
    expect(reviewCompleted(state, 'none')).toBe(false);
    expect(state).toEqual(before);
    expect(isDue(state, later, 'high')).toBe(true);
  });

  it('不复习保留当场检验、真实阶段和后续知识点的学习资格', () => {
    const state = applyLessonOutcome(UNLEARNED, forms, easy, day1, { intensity: 'none', answeredAt: day1, timeZone: 'UTC' });
    expect(state.stage).toBe('recall');
    expect(masteryOf(state)).toBeLessThan(0.6);
    const points = [point('learned'), { ...point('next'), prerequisiteIds: ['learned'] }];
    const result = assemble({ points, states: new Map([['learned', state]]), pool: [item('learned', 'review'), item('next', 'lesson')], now: later, budgetSeconds: 60, maxNewPerSession: 1, reviewIntensity: 'none' });
    expect(result.items.map((entry) => entry.knowledgePointId)).toEqual(['next']);
    expect(result.newPaused).toBe(false);
  });

  it('不复习停止抽查和已学内容的对比复习，未学懂的内容仍继续讲解', () => {
    const points = ['inferred', 'contrast', 'understand', 'new'].map((id) => point(id));
    const states = new Map<string, MemoryState>([
      ['inferred', { ...UNLEARNED, stage: 'inferred' }],
      ['contrast', { ...learned, pendingContrast: true }],
      ['understand', { ...UNLEARNED, stage: 'understand' }],
    ]);
    const needs = planPool({ points, states, pool: [], now: later, horizonMs: 0, newCount: 2, reviewIntensity: 'none' });
    expect(needs.map((need) => need.knowledgePointId)).toEqual(['understand', 'new']);
    expect(needs.every((need) => need.kind === 'lesson' && need.questionForm === 'mcq')).toBe(true);
    const result = assemble({ points, states, pool: [item('inferred', 'review'), { ...item('contrast', 'lesson'), form: 'explain_contrast' }, item('understand', 'lesson'), item('new', 'lesson')], now: later, budgetSeconds: 600, maxNewPerSession: 2, reviewIntensity: 'none' });
    expect(result.items.map((entry) => entry.knowledgePointId).sort()).toEqual(['new', 'understand']);
  });

  it('同一节里按各主题选择复习内容和题型，全局不复习也保留单独启用的主题', () => {
    const points = [point('off', 'none'), point('light', 'low'), point('full', 'high'), point('inherit')];
    const states = new Map(points.map((p) => [p.id, learned]));
    const needs = planPool({ points, states, pool: [], now: later, horizonMs: 0, newCount: 2, reviewIntensity: 'none' });
    expect(needs).toEqual([
      { knowledgePointId: 'light', kind: 'review', questionForm: 'mcq' },
      { knowledgePointId: 'full', kind: 'review', questionForm: 'short_answer' },
    ]);
    const pool = points.flatMap((p) => [item(p.id, 'review'), { ...item(p.id, 'review', 'short_answer'), id: `${p.id}-short` }]);
    const result = assemble({ points, states, pool, now: later, budgetSeconds: 600, maxNewPerSession: 2, reviewIntensity: 'none' });
    expect(result.items.map((entry) => [entry.knowledgePointId, entry.questionForm])).toEqual([['light', 'mcq'], ['full', 'short_answer']]);
  });
});

describe('轻量巩固的结束条件', () => {
  it('首次选择题答对且轻松即可完成，保留记忆和前置学习进度', () => {
    const state = applyLessonOutcome(UNLEARNED, forms, easy, day1);
    expect(reviewCompleted(state, 'low')).toBe(true);
    expect(reviewCompleted(state, 'high')).toBe(false);
    expect(state.stage).toBe('recall');
    expect(state.card).not.toBeNull();
    const later = new Date('2027-11-03T09:00:00Z');
    expect(isDue(state, later, 'low')).toBe(false);
    expect(isDue(state, later, 'high')).toBe(true);
  });

  it.each(['good', 'hard'] as const)('首次自评 %s 不能结束复习', (selfRating) => {
    const state = applyLessonOutcome(UNLEARNED, forms, { correct: true, selfRating }, day1);
    expect(reviewCompleted(state, 'low')).toBe(false);
  });

  it('首次简答轻松通过，不套用首次选择题结束规则', () => {
    const state = applyLessonOutcome(UNLEARNED, { ...forms, questionForm: 'short_answer' }, easy, day1);
    expect(reviewCompleted(state, 'low')).toBe(false);
  });

  it('答错后立即改对不能结束；跨日连续答对且最后轻松才结束', () => {
    let progress = nextReviewProgress(EMPTY_REVIEW_PROGRESS, 'mcq', { correct: false }, day1);
    progress = nextReviewProgress(progress, 'mcq', easy, day1);
    expect(progress.completed).toBe(false);
    progress = nextReviewProgress(progress, 'mcq', good, day2);
    expect(progress.completed).toBe(false);
    progress = nextReviewProgress(progress, 'mcq', easy, new Date('2026-11-05T09:00:00Z'));
    expect(progress.completed).toBe(true);
  });

  it('两次正确之间出现错误，必须重新累积连续正确记录', () => {
    let progress = nextReviewProgress(EMPTY_REVIEW_PROGRESS, 'mcq', good, day1);
    progress = nextReviewProgress(progress, 'mcq', { correct: false }, day1);
    progress = nextReviewProgress(progress, 'mcq', easy, day2);
    expect(progress.completed).toBe(false);
  });

  it('按用户时区判断跨日，同一日期的重复正确不算跨日确认', () => {
    const beforeMidnight = new Date('2026-11-03T15:50:00Z');
    const afterMidnight = new Date('2026-11-03T16:10:00Z');
    const progress = nextReviewProgress(EMPTY_REVIEW_PROGRESS, 'mcq', good, beforeMidnight, 'Asia/Manila');
    expect(nextReviewProgress(progress, 'mcq', easy, afterMidnight, 'Asia/Manila').completed).toBe(true);
    expect(nextReviewProgress(progress, 'mcq', easy, afterMidnight, 'UTC').completed).toBe(false);
  });

  it('低档选择题巩固不会直接升级为应用或保持，高档仍按原有规则升级', () => {
    const state = applyLessonOutcome(UNLEARNED, forms, good, day1);
    const due = state.card!.due;
    const low = applyReviewOutcome(state, 'mcq', easy, due, { intensity: 'low', timeZone: 'UTC', answeredAt: due });
    const high = applyReviewOutcome(state, 'short_answer', easy, due, { intensity: 'high', timeZone: 'UTC', answeredAt: due });
    expect(low.stage).toBe('recall');
    expect(high.stage).toBe('apply');
  });

  it('跨日看实际作答时间，隔天补自评不能把同日作答当作跨日确认', () => {
    const state = applyLessonOutcome(UNLEARNED, forms, good, day1);
    const next = applyReviewOutcome(state, 'mcq', easy, day2, { intensity: 'low', timeZone: 'UTC', answeredAt: day1 });
    expect(reviewCompleted(next, 'low')).toBe(false);
  });

  it('重新学习清除完成状态和连续正确证据', () => {
    const learned = applyLessonOutcome(UNLEARNED, forms, easy, day1);
    const state = relearn(learned);
    expect(reviewCompleted(state, 'low')).toBe(false);
    expect(state.reviewProgress).toEqual(EMPTY_REVIEW_PROGRESS);
  });
});
