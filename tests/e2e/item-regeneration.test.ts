import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { fillPool } from '../../src/jobs/fill-pool';
import { settingsSource } from '../../src/settings';
import { loadStates } from '../../src/store/repo';
import { attempts, illustrations, items } from '../../src/store/schema';
import { CORRECT_MARK, MCQ, createFakeIllustrator } from '../fixtures/fake-model';
import { createHarness } from '../fixtures/harness';

async function start(options: Parameters<typeof createHarness>[0] = {}) {
  const h = createHarness(options);
  await h.startTopic();
  const session = (await h.call('POST', '/api/sessions/next', { guidance: '用生活中的例子讲解' })).body.session;
  const item = session.items[0];
  const regenerate = () => h.call('POST', `/api/sessions/${session.id}/items/${item.id}/regenerate`);
  return { h, session, item, regenerate };
}

function submit(h: ReturnType<typeof createHarness>, sessionId: string, item: any) {
  return h.call('POST', '/api/attempts', {
    sessionId, itemId: item.id,
    answer: item.question.type === 'mcq' ? { choice: MCQ.answerIndex } : { text: CORRECT_MARK },
  });
}

/** 暂停模型返回，让测试在等待生成期间执行用户操作。 */
function pauseGeneration(h: ReturnType<typeof createHarness>) {
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const generate = h.model.generate;
  h.model.generate = async (request) => {
    started.resolve();
    await resume.promise;
    return generate(request);
  };
  return { started: started.promise, resume: () => resume.resolve() };
}

describe('重新生成当前一项内容', () => {
  it('只替换当前项，保留顺序、形式、补充说明及其他项的作答记录', async () => {
    const { h, session, item, regenerate } = await start();
    expect(session.items.length).toBeGreaterThan(1);
    await submit(h, session.id, session.items[1]);
    const before = (await h.call('POST', '/api/sessions/next')).body.session;
    const records = h.db.select().from(attempts).all();
    const states = loadStates(h.db);
    const callsBefore = h.calls.length;

    const response = await regenerate();
    expect(response.status).toBe(200);
    const replacement = response.body.item;
    expect(replacement.id).not.toBe(item.id);
    expect(replacement).toMatchObject({
      knowledgePointId: item.knowledgePointId, kind: item.kind, form: item.form,
      purpose: item.purpose, attempt: null, question: { type: item.question.type },
    });
    expect(replacement.question).not.toHaveProperty('answerIndex');
    expect(replacement.question).not.toHaveProperty('referenceAnswer');
    expect(h.calls.length - callsBefore).toBe(1);
    expect(h.prompts.at(-1)).toContain('用生活中的例子讲解');
    const after = (await h.call('POST', '/api/sessions/next')).body.session;
    expect(after).toEqual({ ...before, items: [replacement, ...before.items.slice(1)] });
    expect(h.db.select().from(attempts).all()).toEqual(records);
    expect(loadStates(h.db)).toEqual(states);
    expect(h.db.select().from(items).where(eq(items.id, item.id)).get()?.status).toBe('void');
    expect((await submit(h, session.id, item)).status).toBe(404);
    expect((await submit(h, session.id, replacement)).status).toBe(201);
  });

  it('复习项也可重新生成，仍按原题型检验同一个知识点', async () => {
    const { h, session, item } = await start();
    const answered = await submit(h, session.id, item);
    await h.call('POST', `/api/attempts/${answered.body.attemptId}/rating`, { selfRating: 'good' });
    await h.call('POST', `/api/sessions/${session.id}/finish`);
    const now = loadStates(h.db).get(item.knowledgePointId)!.card!.due;
    await fillPool({ db: h.db, model: h.model, settings: settingsSource(h.db, {}), clock: () => now, illustrations: false }, now);
    const next = (await h.call('POST', '/api/sessions/next', { fresh: true }, now)).body.session;
    const review = next.items.find((entry: any) => entry.knowledgePointId === item.knowledgePointId);
    expect(review.kind).toBe('review');
    const response = await h.call('POST', `/api/sessions/${next.id}/items/${review.id}/regenerate`, undefined, now);
    expect(response.status).toBe(200);
    expect(response.body.item).toMatchObject({ kind: 'review', knowledgePointId: review.knowledgePointId, question: { type: review.question.type } });
    expect(response.body.item.id).not.toBe(review.id);
  });

  it('重新生成的插画属于新内容，刷新课堂后仍可加载', async () => {
    const { h, session, item, regenerate } = await start({ illustrator: createFakeIllustrator().illustrator });
    const response = await regenerate();
    expect(response.status).toBe(200);
    const replacement = response.body.item;
    const images = h.db.select().from(illustrations).where(eq(illustrations.itemId, replacement.id)).all();
    expect(images).toHaveLength(1);
    expect(replacement.explanation).toContain(`illustration:${images[0]!.id}`);
    expect(replacement.explanation).not.toBe(item.explanation);
    await h.worker.runUntilIdle();
    expect((await h.call('GET', `/api/illustrations/${images[0]!.id}`)).body.status).toBe('ready');
    expect((await h.call('POST', '/api/sessions/next')).body.session.id).toBe(session.id);
  });

  it('模型失败时原内容和进度保持不变，恢复后允许重试', async () => {
    const options: { invalid?: string[] } = {};
    const { h, session, regenerate } = await start(options);
    const before = h.db.select().from(items).all();
    const states = loadStates(h.db);
    options.invalid = ['lesson'];
    expect((await regenerate()).status).toBe(502);
    expect(h.db.select().from(items).all()).toEqual(before);
    expect(loadStates(h.db)).toEqual(states);
    expect((await h.call('POST', '/api/sessions/next')).body.session).toEqual(session);
    options.invalid = [];
    expect((await regenerate()).status).toBe(200);
  });

  it.each(['已提交', '已结束', '不学'] as const)('%s 时拒绝改写内容，不调用模型', async (condition) => {
    const { h, session, item, regenerate } = await start();
    if (condition === '已提交') await submit(h, session.id, item);
    if (condition === '已结束') await h.call('POST', `/api/sessions/${session.id}/finish`);
    if (condition === '不学') await h.call('PATCH', `/api/points/${item.knowledgePointId}/learning`, { excluded: true });
    const before = h.db.select().from(items).all();
    const callsBefore = h.calls.length;
    expect((await regenerate()).status).toBe(409);
    expect(h.calls.length).toBe(callsBefore);
    expect(h.db.select().from(items).all()).toEqual(before);
  });

  it('重复点击只生成一次，不覆盖刚生成的新内容', async () => {
    const { h, regenerate } = await start();
    const gate = pauseGeneration(h);
    const pending = regenerate();
    await gate.started;
    expect((await regenerate()).status).toBe(409);
    gate.resume();
    expect((await pending).status).toBe(200);
    expect((await regenerate()).status).toBe(404);
  });

  it('生成期间在其他窗口提交了答案，保留原题和这次作答', async () => {
    const { h, session, item, regenerate } = await start();
    const gate = pauseGeneration(h);
    const pending = regenerate();
    await gate.started;
    expect(item.question.type).toBe('mcq');
    expect((await submit(h, session.id, item)).status).toBe(201);
    gate.resume();
    expect((await pending).status).toBe(409);
    const current = (await h.call('POST', '/api/sessions/next')).body.session.items[0];
    expect(current.id).toBe(item.id);
    expect(current.attempt).not.toBeNull();
  });
});
