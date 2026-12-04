import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { fillPool } from '../../src/jobs/fill-pool';
import { settingsSource } from '../../src/settings';
import { invalidatePreparedItems, loadPool, loadStates } from '../../src/store/repo';
import { attempts, items, sessions } from '../../src/store/schema';
import { MCQ } from '../fixtures/fake-model';
import { DAY1, createHarness } from '../fixtures/harness';

const ONLY_MCQ = ['short_answer', 'fix', 'complete', 'pick_line'];

/** 暂停内容生成，让测试在模型返回前调整题型偏好。 */
function holdContent(h: ReturnType<typeof createHarness>) {
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const generate = h.model.generate;
  h.model.generate = async request => {
    if (request.name === 'lesson' || request.name === 'review') {
      started.resolve();
      await resume.promise;
    }
    return generate(request);
  };
  return { started: started.promise, resume: () => resume.resolve() };
}

describe('检验形式偏好贯穿学习流程', () => {
  it('关闭简答和实作题后，新课不复用旧简答，后续高档复习仍可只用选择题', async () => {
    const h = createHarness();
    await h.startTopic();
    expect(loadPool(h.db).some(item => item.questionForm === 'short_answer')).toBe(true);
    expect((await h.call('PUT', '/api/settings', { blockedForms: ONLY_MCQ })).status).toBe(200);
    await h.worker.runUntilIdle();

    const session = (await h.call('POST', '/api/sessions/next')).body.session;
    expect(session.items).toHaveLength(2);
    expect(session.items.every((item: any) => item.question.type === 'mcq')).toBe(true);
    const item = session.items[0];
    const answered = await h.call('POST', '/api/attempts', { sessionId: session.id, itemId: item.id, answer: { choice: MCQ.answerIndex } });
    await h.call('POST', `/api/attempts/${answered.body.attemptId}/rating`, { selfRating: 'good' });
    await h.call('POST', `/api/sessions/${session.id}/finish`);
    const due = loadStates(h.db).get(item.knowledgePointId)!.card!.due;
    await fillPool({ db: h.db, model: h.model, settings: settingsSource(h.db, {}), clock: () => due, illustrations: false }, due);
    const next = (await h.call('POST', '/api/sessions/next', { fresh: true }, due)).body.session;
    expect(next.items.find((entry: any) => entry.knowledgePointId === item.knowledgePointId))
      .toMatchObject({ kind: 'review', question: { type: 'mcq' } });
  });

  it('设置不改写当前课程和已答记录，主动重新生成的未答题遵守新偏好', async () => {
    const h = createHarness();
    await h.startTopic();
    const session = (await h.call('POST', '/api/sessions/next')).body.session;
    const answeredItem = session.items.find((item: any) => item.question.type === 'mcq');
    const short = session.items.find((item: any) => item.question.type === 'short_answer');
    expect(short).toBeDefined();
    await h.call('POST', '/api/attempts', { sessionId: session.id, itemId: answeredItem.id, answer: { choice: MCQ.answerIndex } });
    const records = h.db.select().from(attempts).all();
    const original = h.db.select().from(items).where(eq(items.id, short.id)).get()!;
    const before = (await h.call('POST', '/api/sessions/next')).body.session;

    expect((await h.call('PUT', '/api/settings', { blockedForms: ONLY_MCQ })).status).toBe(200);
    expect((await h.call('POST', '/api/sessions/next')).body.session).toEqual(before);
    const replacement = await h.call('POST', `/api/sessions/${session.id}/items/${short.id}/regenerate`);
    expect(replacement.status).toBe(200);
    expect(replacement.body.item.question.type).toBe('mcq');
    expect(h.db.select().from(attempts).all()).toEqual(records);
    expect(h.db.select().from(items).where(eq(items.id, short.id)).get()?.content).toEqual(original.content);
  });

  it('备课过程中关闭题型，旧请求返回后不再写入被关闭的题目', async () => {
    const h = createHarness();
    await h.startTopic();
    invalidatePreparedItems(h.db);
    const gate = holdContent(h);
    const pending = fillPool({ db: h.db, model: h.model, settings: settingsSource(h.db, {}), clock: () => DAY1, illustrations: false }, DAY1);
    await gate.started;
    const saved = await h.call('PUT', '/api/settings', { blockedForms: ONLY_MCQ });
    gate.resume();
    await pending;
    expect(saved.status).toBe(200);
    expect(loadPool(h.db).every(item => item.questionForm === 'mcq')).toBe(true);
    await h.worker.runUntilIdle();
    expect((await h.call('POST', '/api/sessions/next')).body.session.items).toHaveLength(2);
  });

  it.each(['单项重新生成', '按补充要求开新课'] as const)('%s 期间关闭题型，拒绝采用过时结果并保留原内容', async entry => {
    const h = createHarness();
    await h.startTopic();
    const session = entry === '单项重新生成' ? (await h.call('POST', '/api/sessions/next')).body.session : null;
    const short = session?.items.find((item: any) => item.question.type === 'short_answer');
    const before = h.db.select().from(items).all();
    const gate = holdContent(h);
    const pending = session
      ? h.call('POST', `/api/sessions/${session.id}/items/${short.id}/regenerate`)
      : h.call('POST', '/api/sessions/next', { guidance: '用生活场景讲解' });
    await gate.started;
    const saved = await h.call('PUT', '/api/settings', { blockedForms: ONLY_MCQ });
    gate.resume();
    const result = await pending;
    expect(saved.status).toBe(200);
    expect(result.status).toBe(409);
    expect(h.db.select().from(items).all()).toEqual(before);
    expect(h.db.select().from(sessions).all()).toHaveLength(session ? 1 : 0);
  });
});
