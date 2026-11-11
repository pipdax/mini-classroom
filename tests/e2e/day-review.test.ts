import { describe, expect, it } from 'vitest';
import { MCQ } from '../fixtures/fake-model';
import { DAY, DAY1, createHarness } from '../fixtures/harness';

// 北京时间 10 月 21 日凌晨 4 点，UTC 还是 10 月 20 日：用来检验"哪一天"按用户时区划分
const LATE_NIGHT = new Date('2026-10-20T20:00:00Z');
const NEXT_DAY = new Date(LATE_NIGHT.getTime() + DAY);

/**
 * 按天回看：列出有学习记录的日子，选一天重读那天的讲解和作答。
 * 第 1 节在 LATE_NIGHT 学两个知识点（答对一个、答错一个），第 2 节在一天后。
 */
async function twoDaysLearned() {
  const harness = createHarness();
  const { call, worker } = harness;
  const topicId = await harness.startTopic('TypeScript 常用技能', { now: LATE_NIGHT });

  const answerAll = async (now: Date) => {
    const session = (await call('POST', '/api/sessions/next', undefined, now)).body.session;
    for (const item of session.items) {
      const answer = item.question.type === 'mcq' ? { choice: MCQ.answerIndex } : { text: '不记得了' };
      await call('POST', '/api/attempts', { sessionId: session.id, itemId: item.id, answer }, now);
    }
    await call('POST', `/api/sessions/${session.id}/finish`, undefined, now);
    await worker.runUntilIdle();
    return session;
  };
  const first = await answerAll(LATE_NIGHT);
  const second = await answerAll(NEXT_DAY);
  // 学完之后才新建的主题，没有任何学习记录
  const other = await harness.startTopic('没学过的主题', { now: NEXT_DAY });
  return { ...harness, topicId, other, first, second };
}

const query = (params: Record<string, string>) => `?${new URLSearchParams(params)}`;

describe('按天回看：有学习记录的日子', () => {
  it('按用户时区划分日期，最近的在前，并给出当天学过几个知识点', async () => {
    const { call, first } = await twoDaysLearned();
    const utc = (await call('GET', `/api/review-days${query({ timeZone: 'UTC' })}`)).body.days;
    expect(utc.map((d: any) => d.day)).toEqual(['2026-10-21', '2026-10-20']);
    expect(utc[1].pointCount).toBe(first.items.length);

    const beijing = (await call('GET', `/api/review-days${query({ timeZone: 'Asia/Shanghai' })}`)).body.days;
    expect(beijing.map((d: any) => d.day)).toEqual(['2026-10-22', '2026-10-21']);
  });

  it('指定主题时只算这个主题；没学过的主题没有日子', async () => {
    const { call, topicId, other } = await twoDaysLearned();
    expect((await call('GET', `/api/review-days${query({ timeZone: 'UTC', topicId })}`)).body.days).toHaveLength(2);
    expect((await call('GET', `/api/review-days${query({ timeZone: 'UTC', topicId: other })}`)).body.days).toEqual([]);
  });

  it('时区不合法返回 400，主题不存在返回 404', async () => {
    const { call } = createHarness();
    expect((await call('GET', `/api/review-days${query({ timeZone: 'Mars/Base' })}`)).status).toBe(400);
    expect((await call('GET', `/api/review-days${query({ timeZone: 'UTC', topicId: 'nope' })}`)).status).toBe(404);
  });
});

describe('按天回看：那一天的内容', () => {
  it('按当时顺序给出那天的讲解、题目（含答案）、回答和批改，并带上主题与知识点', async () => {
    const { call, first } = await twoDaysLearned();
    const review = (await call('GET', `/api/review-days/2026-10-21${query({ timeZone: 'Asia/Shanghai' })}`)).body;
    expect(review.topic).toBeNull();
    expect(review.entries.map((e: any) => e.record.attemptId)).toHaveLength(first.items.length);
    expect(review.entries.map((e: any) => e.point.title)).toEqual(first.items.map((i: any) => i.title));

    const [union, unknown] = review.entries;
    expect(union).toMatchObject({ topicTitle: 'TypeScript 常用技能', point: { stage: 'recall' } });
    expect(union.record).toMatchObject({ kind: 'lesson', correct: true, question: { answerIndex: MCQ.answerIndex } });
    expect(union.record.explanation).toEqual(expect.any(String));
    // 记录是当天的（答错），阶段是现在的：第 2 节重讲后答对，已进入回忆阶段
    expect(unknown).toMatchObject({ point: { stage: 'recall' }, record: { correct: false } });
    expect(unknown.record.question).toHaveProperty('referenceAnswer');
  });

  it('同一时刻在不同时区属于不同的一天', async () => {
    const { call } = await twoDaysLearned();
    const utcDay = (await call('GET', `/api/review-days/2026-10-21${query({ timeZone: 'UTC' })}`)).body.entries;
    const beijingDay = (await call('GET', `/api/review-days/2026-10-21${query({ timeZone: 'Asia/Shanghai' })}`)).body.entries;
    // UTC 的 10-21 是第 2 节，北京时间的 10-21 是第 1 节
    expect(utcDay[0].record.at).toBe(NEXT_DAY.toISOString());
    expect(beijingDay[0].record.at).toBe(LATE_NIGHT.toISOString());
  });

  it('指定主题时只给这个主题的内容；没学习的日子为空；日期格式不对返回 400', async () => {
    const { call, topicId, other } = await twoDaysLearned();
    const own = (await call('GET', `/api/review-days/2026-10-20${query({ timeZone: 'UTC', topicId })}`)).body;
    expect(own.topic.title).toBe('TypeScript 常用技能');
    expect(own.entries.length).toBeGreaterThan(0);
    expect((await call('GET', `/api/review-days/2026-10-20${query({ timeZone: 'UTC', topicId: other })}`)).body.entries).toEqual([]);
    expect((await call('GET', `/api/review-days/2026-10-20${query({ timeZone: 'UTC', topicId: other })}`)).body.sessions).toEqual([]);
    expect(own.sessions.flatMap((session: any) => session.items).every((item: any) => item.topicTitle === own.topic.title)).toBe(true);
    expect((await call('GET', `/api/review-days/2026-01-01${query({ timeZone: 'UTC' })}`)).body.entries).toEqual([]);
    expect((await call('GET', `/api/review-days/20261020${query({ timeZone: 'UTC' })}`)).status).toBe(400);
  });
});

describe('完整历史课程保留', () => {
  it('开始后尚未作答的课程也能回看完整内容，且不提前公开题目答案', async () => {
    const h = createHarness();
    await h.startTopic();
    const session = (await h.call('POST', '/api/sessions/next', { timeZone: 'UTC' })).body.session;
    const callsBefore = h.calls.length;
    const days = (await h.call('GET', '/api/review-days?timeZone=UTC')).body.days;
    expect(days).toEqual([{ day: '2026-10-20', sessionCount: 1, pointCount: session.items.length }]);

    const review = (await h.call('GET', '/api/review-days/2026-10-20?timeZone=UTC')).body;
    expect(review.entries).toEqual([]);
    expect(review.sessions).toHaveLength(1);
    const course = review.sessions[0];
    expect(course).toMatchObject({ id: session.id, startedAt: DAY1.toISOString(), finishedAt: null });
    expect(course.items.map((item: any) => item.id)).toEqual(session.items.map((item: any) => item.id));
    for (const [index, item] of course.items.entries()) {
      expect(item.record).toBeNull();
      expect(item.explanation).toBe(session.items[index].explanation);
      expect(item.question).toEqual(session.items[index].question);
      expect(item.question).not.toHaveProperty('answerIndex');
      expect(item.question).not.toHaveProperty('referenceAnswer');
    }
    expect(h.calls).toHaveLength(callsBefore);
  });

  it('同一天的多节课程分别保留，提前结束也不会丢失未作答内容', async () => {
    const h = createHarness();
    await h.startTopic();
    const first = (await h.call('POST', '/api/sessions/next', { timeZone: 'UTC' })).body.session;
    await h.call('POST', '/api/attempts', { sessionId: first.id, itemId: first.items[0].id, answer: { choice: MCQ.answerIndex } });
    const later = new Date(DAY1.getTime() + 3600 * 1000);
    expect((await h.call('POST', `/api/sessions/${first.id}/finish`, undefined, later)).status).toBe(200);
    await h.worker.runUntilIdle();
    const second = (await h.call('POST', '/api/sessions/next', { timeZone: 'UTC' }, later)).body.session;
    expect(second).not.toBeNull();

    const review = (await h.call('GET', '/api/review-days/2026-10-20?timeZone=UTC')).body;
    expect(review.sessions.map((course: any) => course.id)).toEqual([first.id, second.id]);
    expect(review.sessions[0].finishedAt).toBe(later.toISOString());
    expect(review.sessions[0].items).toHaveLength(first.items.length);
    expect(review.sessions[0].items[0].record).toMatchObject({ correct: true, question: { answerIndex: MCQ.answerIndex } });
    expect(review.sessions[0].items[1].record).toBeNull();
    expect(review.sessions[0].items[1].explanation).toBe(first.items[1].explanation);
    expect((await h.call('GET', '/api/review-days?timeZone=UTC')).body.days[0].sessionCount).toBe(2);
  });

  it('跨午夜的课程在开始日和作答日均可找到，作答仍归入实际作答当天', async () => {
    const h = createHarness();
    const beforeMidnight = new Date('2026-10-20T23:50:00Z');
    const afterMidnight = new Date('2026-10-21T00:10:00Z');
    await h.startTopic('跨天课程', { now: beforeMidnight });
    const course = (await h.call('POST', '/api/sessions/next', { timeZone: 'UTC' }, beforeMidnight)).body.session;
    await h.call('POST', '/api/attempts', { sessionId: course.id, itemId: course.items[0].id, answer: { choice: MCQ.answerIndex } }, afterMidnight);
    const days = (await h.call('GET', '/api/review-days?timeZone=UTC')).body.days;
    expect(days.map((day: any) => day.day)).toEqual(['2026-10-21', '2026-10-20']);
    for (const day of days) {
      const review = (await h.call('GET', `/api/review-days/${day.day}?timeZone=UTC`)).body;
      expect(review.sessions.map((session: any) => session.id)).toEqual([course.id]);
      expect(review.sessions[0].items).toHaveLength(course.items.length);
      expect(review.entries).toHaveLength(day.day === '2026-10-21' ? 1 : 0);
    }
  });

  it('过去与未来日期的旧课程都保留，切回当前时间和暂停主题不会改写课程', async () => {
    const h = createHarness();
    const oldTime = new Date('2025-02-03T09:00:00Z');
    const futureTime = new Date('2040-01-02T09:00:00Z');
    const topicId = await h.startTopic('长期保留', { now: oldTime });
    const oldCourse = (await h.call('POST', '/api/sessions/next', { timeZone: 'UTC' }, oldTime)).body.session;
    await h.call('POST', `/api/sessions/${oldCourse.id}/finish`, undefined, oldTime);
    await h.worker.runUntilIdle();
    const oldReview = (await h.call('GET', '/api/review-days/2025-02-03?timeZone=UTC')).body;
    const futureCourse = (await h.call('POST', '/api/sessions/next', { timeZone: 'UTC' }, futureTime)).body.session;
    expect(futureCourse).not.toBeNull();
    await h.call('PATCH', `/api/topics/${topicId}`, { status: 'paused' }, DAY1);

    const days = (await h.call('GET', '/api/review-days?timeZone=UTC', undefined, DAY1)).body.days;
    expect(days.map((day: any) => day.day)).toEqual(['2040-01-02', '2025-02-03']);
    expect((await h.call('GET', '/api/review-days/2025-02-03?timeZone=UTC')).body.sessions).toEqual(oldReview.sessions);
    expect((await h.call('GET', '/api/review-days/2040-01-02?timeZone=UTC')).body.sessions[0].id).toBe(futureCourse.id);
    expect((await h.call('GET', `/api/review-days${query({ timeZone: 'UTC', topicId })}`)).body.days).toEqual(days);
  });
});
