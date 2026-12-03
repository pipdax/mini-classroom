import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { StructuredModel, StructuredRequest } from '../../src/ai/gateway';
import { fillPool } from '../../src/jobs/fill-pool';
import { settingsSource } from '../../src/settings';
import { loadPoints, loadPool, loadStates } from '../../src/store/repo';
import { attempts } from '../../src/store/schema';
import type { Session, SessionItem } from '../../src/web/api';
import { CORRECT_MARK, MCQ } from '../fixtures/fake-model';
import { DAY1, createHarness } from '../fixtures/harness';

type Harness = ReturnType<typeof createHarness>;
const future = new Date('2027-04-20T09:00:00Z');

async function answer(h: Harness, session: Session, item: SessionItem, now = DAY1) {
  const submitted = await h.call('POST', '/api/attempts', {
    sessionId: session.id, itemId: item.id,
    answer: item.question!.type === 'mcq' ? { choice: MCQ.answerIndex } : { text: CORRECT_MARK },
  }, now);
  expect(submitted.status).toBe(201);
  expect(submitted.body.correct).toBe(true);
  expect((await h.call('POST', `/api/attempts/${submitted.body.attemptId}/rating`, { selfRating: 'good' }, now)).status).toBe(200);
  return submitted.body.attemptId as string;
}

async function prepare(h: Harness, now = future, model = h.model) {
  await fillPool({ db: h.db, model, settings: settingsSource(h.db, {}), clock: () => now, illustrations: false }, now);
}

async function learnedTopic(h: Harness, title = '主题甲') {
  const topicId = await h.startTopic(title);
  const session: Session = (await h.call('POST', '/api/sessions/next')).body.session;
  for (const item of session.items) await answer(h, session, item);
  await h.call('POST', `/api/sessions/${session.id}/finish`);
  await h.call('PATCH', `/api/topics/${topicId}`, { status: 'paused' });
  return { topicId, session };
}

describe('主题复习力度与不复习', () => {
  it('新主题默认跟随全局，支持三档、恢复跟随和输入校验', async () => {
    const h = createHarness();
    const topicId = await h.startTopic();
    expect((await h.call('GET', '/api/topics')).body.topics[0].reviewIntensity).toBeNull();
    for (const reviewIntensity of ['none', 'low', 'high', null]) {
      const saved = await h.call('PATCH', `/api/topics/${topicId}`, { reviewIntensity });
      expect(saved.status).toBe(200);
      expect(saved.body.reviewIntensity).toBe(reviewIntensity);
      expect((await h.call('GET', '/api/map')).body.topics[0].reviewIntensity).toBe(reviewIntensity);
    }
    expect((await h.call('PATCH', `/api/topics/${topicId}`, { reviewIntensity: 'medium' })).status).toBe(400);
    expect((await h.call('PATCH', `/api/topics/${topicId}`, {})).status).toBe(400);
    expect((await h.call('PATCH', '/api/topics/missing', { reviewIntensity: 'none' })).status).toBe(404);
    expect((await h.call('GET', '/api/settings')).body.settings.reviewIntensity).toBe('high');
  });

  it('全局不复习保留新学、作答与实际掌握阶段，地图、预览、导出和备课一致', async () => {
    const h = createHarness();
    expect((await h.call('PUT', '/api/settings', { reviewIntensity: 'none' })).status).toBe(200);
    const { topicId, session } = await learnedTopic(h);
    expect(session.reviewIntensity).toBe('none');
    expect(session.items.every((item) => item.purpose === 'new' && item.question!.type === 'mcq')).toBe(true);
    const pointId = session.items[0]!.knowledgePointId;
    const before = loadStates(h.db).get(pointId);
    expect((await h.call('GET', `/api/points/${pointId}`)).body).toMatchObject({
      stage: 'recall', reviewIntensity: 'none', nextReviewAt: null, reviewCompleted: false, canRelearn: true, records: [expect.anything()],
    });
    const preview = (await h.call('GET', '/api/sessions/preview', undefined, future)).body;
    expect(preview).toMatchObject({ dueCount: 0, newPaused: false, counts: { review: 0, spotCheck: 0 } });
    const map = (await h.call('GET', '/api/map', undefined, future)).body;
    expect(map.topics[0].due).toBe(0);
    expect(map.points.find((point: any) => point.id === pointId)).toMatchObject({ stage: 'recall', due: false, nextReviewAt: null, reviewCompleted: false });
    expect(map.points.find((point: any) => point.id === pointId).mastery).toBeLessThan(0.6);
    await prepare(h);
    expect(loadPool(h.db).some((item) => item.kind === 'review')).toBe(false);
    expect((await h.call('POST', '/api/sessions/next', undefined, future)).body.session).toBeNull();
    // 主题分享只带教学内容，个人复习力度和实际进度留在自己的学习记录中。
    const exported = await h.call('POST', '/api/topic-packages/export', { topicIds: [topicId] }, future);
    expect(exported.status).toBe(200);
    expect(exported.body.package.points.some((point: { id: string }) => point.id === pointId)).toBe(true);
    expect(exported.body.package).not.toHaveProperty('memoryStates');
    expect(exported.body.package).not.toHaveProperty('attempts');
    expect(exported.body.package.topics[0]).not.toHaveProperty('reviewIntensity');
    expect(loadStates(h.db).get(pointId)).toEqual(before);
    await h.call('POST', '/api/relearn', { knowledgePointIds: [pointId] }, future);
    const manual = (await h.call('POST', '/api/sessions/next', { fresh: true }, future)).body.session;
    expect(manual.items.some((item: SessionItem) => item.knowledgePointId === pointId && item.purpose === 'advance')).toBe(true);
  });

  it('主题不复习只重备本主题，恢复跟随时沿用历史排期与记录', async () => {
    const h = createHarness();
    const { topicId, session } = await learnedTopic(h);
    const other = await h.startTopic('主题乙');
    const pointId = session.items[0]!.knowledgePointId;
    const before = loadStates(h.db).get(pointId);
    const otherIds = new Set(loadPoints(h.db).filter((point) => point.topicId === other).map((point) => point.id));
    const otherPool = loadPool(h.db).filter((item) => otherIds.has(item.knowledgePointId));
    await h.call('PATCH', `/api/topics/${topicId}`, { reviewIntensity: 'none' });
    expect(loadPool(h.db).filter((item) => otherIds.has(item.knowledgePointId))).toEqual(otherPool);
    expect((await h.call('GET', '/api/sessions/preview', undefined, future)).body.dueCount).toBe(0);
    expect((await h.call('GET', `/api/points/${pointId}`)).body.nextReviewAt).toBeNull();
    await h.call('PATCH', `/api/topics/${topicId}`, { reviewIntensity: null });
    expect((await h.call('GET', '/api/sessions/preview', undefined, future)).body.dueCount).toBe(session.items.length);
    expect(loadStates(h.db).get(pointId)).toEqual(before);
    expect((await h.call('GET', `/api/points/${pointId}`)).body).toMatchObject({ nextReviewAt: before!.card!.due.toISOString(), records: [expect.anything()] });
  });

  it('全局不复习时，单独设置低档和高档的主题仍按各自力度同堂复习与评分', async () => {
    const h = createHarness();
    const first = await learnedTopic(h, '轻量主题');
    const second = await learnedTopic(h, '持续主题');
    await h.call('PATCH', `/api/topics/${first.topicId}`, { reviewIntensity: 'low' });
    await h.call('PATCH', `/api/topics/${second.topicId}`, { reviewIntensity: 'high' });
    await h.worker.runUntilIdle();
    const poolBefore = loadPool(h.db);
    await h.call('PUT', '/api/settings', { reviewIntensity: 'none' });
    expect(loadPool(h.db)).toEqual(poolBefore);
    await prepare(h);
    const session: Session = (await h.call('POST', '/api/sessions/next', undefined, future)).body.session;
    expect(session.items.filter((item) => item.topicTitle === '轻量主题').every((item) => item.question!.type === 'mcq')).toBe(true);
    expect(session.items.some((item) => item.topicTitle === '持续主题' && item.question!.type === 'short_answer')).toBe(true);
    const low = session.items.find((item) => item.topicTitle === '轻量主题')!;
    const high = session.items.find((item) => item.topicTitle === '持续主题')!;
    expect(low).toBeDefined();
    expect(high).toBeDefined();
    await h.call('PATCH', `/api/topics/${first.topicId}`, { reviewIntensity: 'high' }, future);
    await h.call('PUT', '/api/settings', { reviewIntensity: 'low', applyToCurrentSession: true }, future);
    expect((await h.call('POST', '/api/sessions/next', undefined, future)).body.session.items).toEqual(session.items);
    const lowAttempt = await answer(h, session, low, future);
    const highAttempt = await answer(h, session, high, future);
    expect(h.db.select().from(attempts).where(eq(attempts.id, lowAttempt)).get()!.reviewIntensity).toBe('low');
    expect(h.db.select().from(attempts).where(eq(attempts.id, highAttempt)).get()!.reviewIntensity).toBe('high');
    expect(loadStates(h.db).get(low.knowledgePointId)!.stage).toBe('recall');
    expect(loadStates(h.db).get(high.knowledgePointId)!.stage).toBe('apply');
  });

  it('主题改成不复习保留已开始的课堂规则，下一节才停止复习', async () => {
    const h = createHarness();
    const { topicId } = await learnedTopic(h);
    await prepare(h);
    const session: Session = (await h.call('POST', '/api/sessions/next', undefined, future)).body.session;
    await h.call('PATCH', `/api/topics/${topicId}`, { reviewIntensity: 'none' }, future);
    expect((await h.call('POST', '/api/sessions/next', undefined, future)).body.session).toEqual(session);
    const attemptId = await answer(h, session, session.items[0]!, future);
    expect(h.db.select().from(attempts).where(eq(attempts.id, attemptId)).get()!.reviewIntensity).toBe('high');
    await h.call('POST', `/api/sessions/${session.id}/finish`, undefined, future);
    expect((await h.call('POST', '/api/sessions/next', { fresh: true }, future)).body.session).toBeNull();
  });

  it('全局不复习应用到本次课程时移除未答复习，保留新学和已提交记录', async () => {
    const h = createHarness();
    const { topicId } = await learnedTopic(h);
    await h.call('PATCH', `/api/topics/${topicId}`, { status: 'active' });
    await prepare(h);
    const session: Session = (await h.call('POST', '/api/sessions/next', undefined, future)).body.session;
    const reviews = session.items.filter((item) => item.purpose === 'review');
    const lessons = session.items.filter((item) => item.kind === 'lesson');
    expect(reviews.length).toBeGreaterThan(1);
    expect(lessons.length).toBeGreaterThan(0);
    const attemptId = await answer(h, session, reviews[0]!, future);
    const before = h.db.select().from(attempts).where(eq(attempts.id, attemptId)).get();
    expect((await h.call('PUT', '/api/settings', { reviewIntensity: 'none', applyToCurrentSession: true }, future)).status).toBe(200);
    const updated: Session = (await h.call('POST', '/api/sessions/next', undefined, future)).body.session;
    expect(updated.items.filter((item) => item.purpose === 'review').map((item) => item.id)).toEqual([reviews[0]!.id]);
    for (const lesson of lessons) {
      expect(updated.items.find((item) => item.knowledgePointId === lesson.knowledgePointId)).toMatchObject({ explanation: lesson.explanation, question: { type: 'mcq' } });
    }
    expect(h.db.select().from(attempts).where(eq(attempts.id, attemptId)).get()).toEqual(before);
  });

  it('备课期间修改主题力度，旧力度生成结果不再入池', async () => {
    const h = createHarness();
    const { topicId } = await learnedTopic(h);
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const model: StructuredModel = {
      async generate<T>(request: StructuredRequest<T>): Promise<T> {
        entered();
        await blocked;
        return h.model.generate(request);
      },
    };
    const pending = prepare(h, future, model);
    await started;
    try {
      await h.call('PATCH', `/api/topics/${topicId}`, { reviewIntensity: 'none' }, future);
    } finally {
      release();
    }
    await pending;
    expect(loadPool(h.db)).toHaveLength(0);
  });
});
