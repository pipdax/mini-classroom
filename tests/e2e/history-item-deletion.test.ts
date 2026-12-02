import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { loadStates } from '../../src/store/repo';
import { attempts, items, sessionItems, sessions } from '../../src/store/schema';
import type { DayReview, NextSession, ReviewDay, Session, SessionItem } from '../../src/web/api';
import { CORRECT_MARK, MCQ } from '../fixtures/fake-model';
import { DAY, DAY1, createHarness } from '../fixtures/harness';

async function start() {
  const h = createHarness();
  const topicId = await h.startTopic();
  const session = (await h.call<NextSession>('POST', '/api/sessions/next', { timeZone: 'UTC' })).body.session!;
  expect(session.items.length).toBeGreaterThan(1);
  return { h, topicId, session, item: session.items[0]! };
}

type Harness = ReturnType<typeof createHarness>;

function remove(h: Harness, sessionId: string, itemId: string, options: unknown = {}) {
  return h.call('DELETE', `/api/history/sessions/${sessionId}/items/${itemId}`, options);
}

async function answer(h: Harness, session: Session, item: SessionItem, now = DAY1) {
  const result = await h.call('POST', '/api/attempts', {
    sessionId: session.id, itemId: item.id,
    answer: item.question?.type === 'mcq' ? { choice: MCQ.answerIndex } : { text: CORRECT_MARK },
  }, now);
  expect(result.status).toBe(201);
  if (result.body.needsRating) {
    expect((await h.call('POST', `/api/attempts/${result.body.attemptId}/rating`, { selfRating: 'good' }, now)).status).toBe(200);
  }
}

async function history(h: Harness, day = '2026-10-20') {
  return (await h.call<DayReview>('GET', `/api/review-days/${day}?timeZone=UTC`)).body;
}

function addCourseWithSameContents(h: Harness, session: Session) {
  const original = h.db.select().from(sessions).where(eq(sessions.id, session.id)).get()!;
  h.db.insert(sessions).values({ ...original, id: 'another-session', finishedAt: DAY1 }).run();
  const contents = h.db.select().from(sessionItems).where(eq(sessionItems.sessionId, session.id)).all();
  h.db.insert(sessionItems).values(contents.map(content => ({ ...content, sessionId: 'another-session' }))).run();
}

/** 删除历史展示与删除知识点是两种明确的选择，默认必须保留学习事实。 */
describe('删除历史小课程', () => {
  it('默认只移除这一次历史内容，保留原作答、知识点进度和正式课程', async () => {
    const { h, topicId, session, item } = await start();
    await answer(h, session, item);
    const detail = (await h.call('GET', `/api/points/${item.knowledgePointId}`)).body;
    const state = loadStates(h.db);
    const records = h.db.select().from(attempts).all();
    const content = h.db.select().from(items).all();
    const current = (await h.call<NextSession>('POST', '/api/sessions/next')).body.session;

    expect((await remove(h, session.id, item.id)).status).toBe(200);
    const review = await history(h);
    expect(review.sessions[0]!.items.map(entry => entry.id)).toEqual(session.items.slice(1).map(entry => entry.id));
    expect(review.entries).toEqual([]);
    expect((await h.call('GET', `/api/points/${item.knowledgePointId}`)).body).toEqual(detail);
    expect(loadStates(h.db)).toEqual(state);
    expect(h.db.select().from(attempts).all()).toEqual(records);
    expect(h.db.select().from(items).all()).toEqual(content);
    expect((await h.call<NextSession>('POST', '/api/sessions/next')).body.session).toEqual(current);
    const days = (await h.call<{ days: ReviewDay[] }>('GET', `/api/review-days?timeZone=UTC&topicId=${topicId}`)).body.days;
    expect(days).toEqual([{ day: '2026-10-20', sessionCount: 1, pointCount: new Set(session.items.slice(1).map(entry => entry.knowledgePointId)).size }]);
    expect((await remove(h, session.id, item.id)).status).toBe(200);
    expect(await history(h)).toEqual(review);
  });

  it('同一内容出现在另一节课程时，默认删除不影响另一节', async () => {
    const { h, session, item } = await start();
    addCourseWithSameContents(h, session);
    expect((await remove(h, session.id, item.id)).status).toBe(200);
    const review = await history(h);
    expect(review.sessions.find(entry => entry.id === session.id)!.items.some(entry => entry.id === item.id)).toBe(false);
    expect(review.sessions.find(entry => entry.id === 'another-session')!.items.map(entry => entry.id)).toEqual(session.items.map(entry => entry.id));
  });

  it('只有明确勾选后才删除对应知识点及各课程中的相关内容，其他知识点保留', async () => {
    const { h, session, item } = await start();
    const other = session.items[1]!;
    await answer(h, session, item);
    await answer(h, session, other);
    addCourseWithSameContents(h, session);
    const otherDetail = (await h.call('GET', `/api/points/${other.knowledgePointId}`)).body;

    expect((await remove(h, session.id, item.id, { deleteKnowledgePoint: true })).status).toBe(200);
    expect((await h.call('GET', `/api/points/${item.knowledgePointId}`)).status).toBe(404);
    expect(loadStates(h.db).has(item.knowledgePointId)).toBe(false);
    expect(h.db.select().from(items).where(eq(items.knowledgePointId, item.knowledgePointId)).all()).toEqual([]);
    const review = await history(h);
    expect(review.sessions.flatMap(entry => entry.items).some(entry => entry.point.id === item.knowledgePointId)).toBe(false);
    expect(review.entries.some(entry => entry.point.id === item.knowledgePointId)).toBe(false);
    expect((await h.call('GET', `/api/points/${other.knowledgePointId}`)).body).toEqual(otherDetail);
    expect(h.db.$client.pragma('foreign_key_check')).toEqual([]);
  });

  it.each([false, true])('删除最后的内容后，不留下空课程和空日期（同时移除知识点：%s）', async deleteKnowledgePoint => {
    const { h, session } = await start();
    for (const item of session.items) {
      expect((await remove(h, session.id, item.id, { deleteKnowledgePoint })).status).toBe(200);
    }
    expect((await history(h)).sessions).toEqual([]);
    expect((await history(h)).entries).toEqual([]);
    expect((await h.call('GET', '/api/review-days?timeZone=UTC')).body.days).toEqual([]);
    expect((await h.call('POST', `/api/sessions/${session.id}/finish`)).status).toBe(200);
  });

  it('删除展示后仍可在正式课堂作答，跨天作答也不会使历史内容重新出现', async () => {
    const { h, session, item } = await start();
    await remove(h, session.id, item.id);
    await answer(h, session, item, new Date(DAY1.getTime() + DAY));
    expect((await history(h)).sessions[0]!.items.some(entry => entry.id === item.id)).toBe(false);
    expect((await history(h, '2026-10-21')).sessions).toEqual([]);
    expect((await history(h, '2026-10-21')).entries).toEqual([]);
    expect((await h.call('GET', `/api/points/${item.knowledgePointId}`)).body.records).toHaveLength(1);
  });

  it('正式课堂重新生成未作答内容后，仍保留已移除的历史展示状态', async () => {
    const { h, session, item } = await start();
    await remove(h, session.id, item.id);
    const replacement = await h.call('POST', `/api/sessions/${session.id}/items/${item.id}/regenerate`);
    expect(replacement.status).toBe(200);
    expect(replacement.body.item.id).not.toBe(item.id);
    expect((await history(h)).sessions[0]!.items.some(entry => entry.point.id === item.knowledgePointId)).toBe(false);
  });

  it('错误的课程归属或删除选项不能移除任何知识点', async () => {
    const { h, session, item } = await start();
    const before = await history(h);
    const states = loadStates(h.db);
    expect((await remove(h, 'wrong-session', item.id, { deleteKnowledgePoint: true })).status).toBe(404);
    expect((await remove(h, session.id, 'missing', { deleteKnowledgePoint: true })).status).toBe(404);
    expect((await remove(h, session.id, item.id, { deleteKnowledgePoint: 'true' })).status).toBe(400);
    expect((await remove(h, session.id, item.id, { deleteKnowledgePoint: true, pointId: session.items[1]!.knowledgePointId })).status).toBe(400);
    expect(await history(h)).toEqual(before);
    expect(loadStates(h.db)).toEqual(states);
  });
});
