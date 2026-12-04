import { describe, expect, it } from 'vitest';
import { DECOMPOSE_FAIL_STREAK } from '../../src/domain/memory';
import { enqueue } from '../../src/jobs/queue';
import { CORRECT_MARK, MCQ } from '../fixtures/fake-model';
import { DAY, DAY1, createHarness } from '../fixtures/harness';

type Harness = ReturnType<typeof createHarness>;

/** 开一节、全部答完（答对的自评良好）并结束；返回这一节和结束时的回访题 */
async function runSession(harness: Harness, now: Date, answerRight = true) {
  const { call, worker } = harness;
  const session = (await call('POST', '/api/sessions/next', {}, now)).body.session;
  for (const item of session.items) {
    const answer = item.question?.type === 'mcq' || item.question?.type === 'pick_line'
      ? { choice: answerRight ? MCQ.answerIndex : 0 }
      : { text: answerRight ? `${CORRECT_MARK} 答案` : '不记得了' };
    const res = await call('POST', '/api/attempts', { sessionId: session.id, itemId: item.id, answer }, now);
    if (res.body.needsRating) await call('POST', `/api/attempts/${res.body.attemptId}/rating`, { selfRating: 'good' }, now);
  }
  const finish = (await call('POST', `/api/sessions/${session.id}/finish`, undefined, now)).body;
  await worker.runUntilIdle();
  return { session, revisit: finish.revisit };
}

const topicsOfNew = (session: any) => [...new Set(session.items.filter((i: any) => i.purpose === 'new').map((i: any) => i.topicTitle))];

describe('多个学习主题', () => {
  it('每节的新知识点只来自一个主题，主题之间轮换', async () => {
    const harness = createHarness();
    await harness.startTopic('主题甲', { now: new Date(DAY1.getTime() - 60_000) });
    await harness.startTopic('主题乙');
    const first = await runSession(harness, DAY1);
    const second = await runSession(harness, DAY1);
    expect(topicsOfNew(first.session)).toEqual(['主题甲']);
    expect(topicsOfNew(second.session)).toEqual(['主题乙']);
  });

  it('暂停的主题不再新学', async () => {
    const harness = createHarness();
    await harness.startTopic('主题甲');
    const paused = await harness.startTopic('主题乙');
    await harness.call('PATCH', `/api/topics/${paused}`, { status: 'paused' });
    const first = await runSession(harness, DAY1);
    const second = await runSession(harness, DAY1);
    expect(topicsOfNew(first.session)).toEqual(['主题甲']);
    expect(topicsOfNew(second.session)).toEqual(['主题甲']);
  });

  it('暂停的主题复习照常进行', async () => {
    const harness = createHarness();
    const topic = await harness.startTopic('主题甲');
    await runSession(harness, DAY1);
    await harness.call('PATCH', `/api/topics/${topic}`, { status: 'paused' });
    // 一个月后：按那时的时间补好复习题，再开一节
    const later = new Date(DAY1.getTime() + 30 * DAY);
    enqueue(harness.db, 'fill_pool', { now: later.toISOString() }, later);
    await harness.worker.runUntilIdle();
    const open = (await harness.call('POST', '/api/sessions/next', {}, later)).body.session;
    expect(open.items.some((i: any) => i.purpose === 'review')).toBe(true);
    expect(topicsOfNew(open)).toEqual([]);
  });

  it('优先级只能是 1~3；主题不存在时 404', async () => {
    const harness = createHarness();
    const topic = await harness.startTopic('主题甲');
    expect((await harness.call('PATCH', `/api/topics/${topic}`, { priority: 3 })).body.priority).toBe(3);
    expect((await harness.call('PATCH', `/api/topics/${topic}`, { priority: 4 })).status).toBe(400);
    expect((await harness.call('PATCH', '/api/topics/nope', { priority: 2 })).status).toBe(404);
  });
});

describe('主题回访', () => {
  it('有暂停的主题时，在一节结束时问要不要恢复；选中的恢复新学，两周内不再问', async () => {
    const harness = createHarness();
    await harness.startTopic('主题甲');
    const paused = await harness.startTopic('主题乙');
    await harness.call('PATCH', `/api/topics/${paused}`, { status: 'paused' });

    const { revisit } = await runSession(harness, DAY1);
    expect(revisit).toEqual({ topics: [{ id: paused, title: '主题乙' }] });
    await harness.call('POST', '/api/revisit', { resumeTopicIds: [paused] });
    const topics = (await harness.call('GET', '/api/topics')).body.topics;
    expect(topics.find((t: any) => t.id === paused).status).toBe('active');

    await harness.call('PATCH', `/api/topics/${paused}`, { status: 'paused' });
    expect((await runSession(harness, new Date(DAY1.getTime() + 13 * DAY))).revisit).toBeNull();
    expect((await runSession(harness, new Date(DAY1.getTime() + 14 * DAY))).revisit).not.toBeNull();
  });

  it('选"暂时都不"也记下回访时间', async () => {
    const harness = createHarness();
    await harness.startTopic('主题甲');
    const paused = await harness.startTopic('主题乙');
    await harness.call('PATCH', `/api/topics/${paused}`, { status: 'paused' });
    await runSession(harness, DAY1);
    await harness.call('POST', '/api/revisit', { resumeTopicIds: [] });
    expect((await runSession(harness, DAY1)).revisit).toBeNull();
  });
});

describe('拆解', () => {
  it(`理解阶段连续答错 ${DECOMPOSE_FAIL_STREAK} 次：拆出更基础的前置知识点挂入图谱，并先教它`, async () => {
    const harness = createHarness();
    await harness.startTopic();
    for (let i = 0; i < DECOMPOSE_FAIL_STREAK; i++) await runSession(harness, DAY1, false);

    const map = (await harness.call('GET', '/api/map')).body;
    const basic = map.points.find((p: any) => p.title === '更基础的知识点');
    expect(basic).toMatchObject({ decomposed: true, stage: 'unlearned', onEdge: true });
    const struggling = map.points.filter((p: any) => p.prerequisiteIds.includes(basic.id));
    expect(struggling.length).toBeGreaterThan(0);

    const next = (await harness.call('POST', '/api/sessions/next')).body.session;
    const titles = next.items.map((i: any) => i.title);
    expect(titles).toContain('更基础的知识点');
    // 拆解出的前置还没学会，原知识点先不重讲
    for (const p of struggling) expect(titles).not.toContain(p.title);
  });
});

describe('设置与今天的安排', () => {
  it('读取设置时带上形式目录，核心检验形式标为不可屏蔽', async () => {
    const { call } = createHarness();
    const { settings, forms } = (await call('GET', '/api/settings')).body;
    expect(settings).toMatchObject({ sessionMinutes: 10, maxNewPerSession: 2, dailySessionCap: null });
    expect(forms.question.filter((f: any) => f.core).map((f: any) => f.id)).toEqual(['mcq']);
    expect(forms.question.find((f: any) => f.id === 'fix')).toMatchObject({ core: false, mobile: false });
  });

  it('核心检验形式不能屏蔽；非法值拒绝', async () => {
    const { call } = createHarness();
    expect((await call('PUT', '/api/settings', { blockedForms: ['mcq'] })).status).toBe(400);
    expect((await call('PUT', '/api/settings', { blockedForms: ['short_answer', 'fix', 'pick_line', 'complete'] })).status).toBe(200);
    expect((await call('PUT', '/api/settings', { reminderTimes: ['25:00'] })).status).toBe(400);
    expect((await call('PUT', '/api/settings', { blockedForms: ['complete'], sessionMinutes: 15 })).body).toMatchObject({
      blockedForms: ['complete'],
      sessionMinutes: 15,
    });
  });

  it('达到每日节数上限后不再开新的一节', async () => {
    const harness = createHarness();
    await harness.startTopic();
    await harness.call('PUT', '/api/settings', { dailySessionCap: 1 });
    await runSession(harness, DAY1);
    expect((await harness.call('POST', '/api/sessions/next', { timeZone: 'UTC' })).body).toMatchObject({ session: null, capped: true });
    // 第二天又可以学
    expect((await harness.call('POST', '/api/sessions/next', { timeZone: 'UTC' }, new Date(DAY1.getTime() + DAY))).body.session).not.toBeNull();
  });

  it('提醒时段：时段前 60 分钟起完成过一节就算学完', async () => {
    const harness = createHarness();
    await harness.startTopic();
    await harness.call('PUT', '/api/settings', { reminderTimes: ['20:00', '09:30'] });
    await runSession(harness, DAY1); // UTC 09:00 完成
    const today = (await harness.call('GET', '/api/today?timeZone=UTC')).body;
    expect(today).toMatchObject({ date: '2026-10-20', sessionsToday: 1, dailySessionCap: null });
    expect(today.slots).toEqual([
      { time: '09:30', done: true },
      { time: '20:00', done: false },
    ]);
  });

  it('设置的时长立即生效：一节的时间预算跟着变', async () => {
    const harness = createHarness();
    await harness.startTopic();
    await harness.call('PUT', '/api/settings', { sessionMinutes: 5 });
    expect((await harness.call('POST', '/api/sessions/next')).body.session.budgetSeconds).toBe(300);
  });
});

describe('主题速查表与已有知识', () => {
  it('尚未学习时保留完整目录，不用掌握阶段限制生成入口', async () => {
    const harness = createHarness();
    const topic = await harness.startTopic();
    const res = await harness.call('GET', `/api/cheatsheets/${topic}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ topicId: topic, status: 'empty', learnedCount: 0, entries: [] });
    expect(res.body.outline.length).toBeGreaterThan(0);
    expect(res.body.outline.every((point: { learned: boolean }) => !point.learned)).toBe(true);
  });

  it('学过后自动形成主题速查表，答错也能收录，Markdown 只包含知识要点', async () => {
    const harness = createHarness();
    const topic = await harness.startTopic();
    await runSession(harness, DAY1, false);
    const sheet = (await harness.call('GET', `/api/cheatsheets/${topic}`)).body;
    expect(sheet).toMatchObject({ topicId: topic, title: 'TypeScript 常用技能', status: 'ready', learnedCount: 2, entryCount: 2 });
    expect(sheet.markdown).toContain('# TypeScript 常用技能 速查表');
    expect(sheet.markdown).toContain('### 联合类型');
    expect(sheet.markdown).not.toContain('作答记录');
    expect(sheet.markdown).not.toContain('不记得了');
    expect((await harness.call('GET', '/api/cheatsheets')).body.cheatsheets).toHaveLength(1);
  });

  it('反复刷新同一主题不会另存速查表，也不会重写已经整理的要点', async () => {
    const harness = createHarness();
    const topic = await harness.startTopic();
    await runSession(harness, DAY1);
    const original = (await harness.call('GET', `/api/cheatsheets/${topic}`)).body;
    const count = harness.calls.filter((name) => name === 'cheatsheet').length;
    for (let index = 0; index < 2; index += 1) await harness.call('POST', `/api/cheatsheets/${topic}/refresh`);
    await harness.worker.runUntilIdle();
    expect((await harness.call('GET', `/api/cheatsheets/${topic}`)).body).toEqual(original);
    expect(harness.calls.filter((name) => name === 'cheatsheet')).toHaveLength(count);
  });

  it('可以手动添加和删除已有知识', async () => {
    const { call } = createHarness();
    const added = (await call('POST', '/api/existing-knowledge', { text: '会用 Excel 做透视表' })).body;
    expect((await call('GET', '/api/map')).body.existingKnowledge.map((k: any) => k.text)).toEqual(['会用 Excel 做透视表']);
    await call('DELETE', `/api/existing-knowledge/${added.id}`);
    expect((await call('GET', '/api/map')).body.existingKnowledge).toEqual([]);
  });

  it('有已有知识时，一节里也只有讲解和题目，不会把新知识和已有知识硬凑成练习', async () => {
    const harness = createHarness();
    await harness.call('POST', '/api/existing-knowledge', { text: '会写 JavaScript' });
    await harness.startTopic();
    const session = (await harness.call('POST', '/api/sessions/next')).body.session;
    expect(session.items.length).toBeGreaterThan(0);
    expect(session.items.every((i: any) => i.kind === 'lesson' && i.purpose === 'new' && i.question !== null)).toBe(true);
  });
});
