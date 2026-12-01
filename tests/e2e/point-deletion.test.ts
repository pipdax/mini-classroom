import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createHandlers } from '../../src/jobs/handlers';
import { fillPool } from '../../src/jobs/fill-pool';
import { settingsSource } from '../../src/settings';
import { loadPoints, loadStates } from '../../src/store/repo';
import { illustrations, items, placements } from '../../src/store/schema';
import { APPEAL_ACCEPT_MARK, CORRECT_MARK, MCQ, createFakeIllustrator } from '../fixtures/fake-model';
import { DAY1, createHarness } from '../fixtures/harness';

type Harness = ReturnType<typeof createHarness>;

async function start(options: Parameters<typeof createHarness>[0] = {}) {
  const h = createHarness(options);
  await h.startTopic();
  const session = (await h.call('POST', '/api/sessions/next')).body.session;
  return { h, session, item: session.items[0] };
}

function pauseGeneration(h: Harness, name: string) {
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const generate = h.model.generate;
  h.model.generate = async (request) => {
    if (request.name === name) {
      started.resolve();
      await resume.promise;
    }
    return generate(request);
  };
  return { started: started.promise, resume: () => resume.resolve() };
}

function remove(h: Harness, pointId: string) {
  return h.call('DELETE', `/api/points/${pointId}`);
}

describe('删除认知地图中的知识点', () => {
  it('删除该点的内容、记录和提问，保留其他知识点与课程记录', async () => {
    const { h, session, item } = await start({ illustrator: createFakeIllustrator().illustrator });
    const other = session.items[1];
    await h.call('POST', '/api/attempts', { sessionId: session.id, itemId: item.id, answer: { choice: MCQ.answerIndex } });
    await h.call('POST', '/api/attempts', { sessionId: session.id, itemId: other.id, answer: { text: CORRECT_MARK } });
    const otherDetail = (await h.call('GET', `/api/points/${other.knowledgePointId}`)).body;
    const otherState = loadStates(h.db).get(other.knowledgePointId);
    const pointThread = (await h.call('POST', '/api/ask-threads', { pointId: item.knowledgePointId })).body;
    await h.call('POST', '/api/asks', { threadId: pointThread.id, pointId: item.knowledgePointId, question: '请再讲一遍' });
    const sessionThread = (await h.call('POST', '/api/ask-threads', { sessionId: session.id })).body;
    await h.call('POST', '/api/asks', { threadId: sessionThread.id, itemId: item.id, question: '这个概念是什么' });
    const otherAsk = (await h.call('POST', '/api/asks', { threadId: sessionThread.id, itemId: other.id, question: '另一个概念呢' })).body;
    const image = h.db.select().from(illustrations).where(eq(illustrations.itemId, item.id)).get()!;

    expect((await remove(h, item.knowledgePointId)).status).toBe(200);
    expect((await h.call('GET', `/api/points/${item.knowledgePointId}`)).status).toBe(404);
    const map = (await h.call('GET', '/api/map')).body;
    expect(map.points.some((point: any) => point.id === item.knowledgePointId)).toBe(false);
    expect(map.topics[0].total).toBe(14);
    expect(map.points.every((point: any) => ![...point.prerequisiteIds, ...point.confusableIds, ...point.partOfIds].includes(item.knowledgePointId))).toBe(true);
    expect(loadStates(h.db).has(item.knowledgePointId)).toBe(false);
    expect(h.db.select().from(items).where(eq(items.knowledgePointId, item.knowledgePointId)).all()).toEqual([]);
    expect((await h.call('GET', `/api/illustrations/${image.id}`)).status).toBe(404);
    expect((await h.call('GET', `/api/points/${other.knowledgePointId}`)).body).toEqual(otherDetail);
    expect(loadStates(h.db).get(other.knowledgePointId)).toEqual(otherState);
    const resumed = (await h.call('POST', '/api/sessions/next')).body.session;
    expect(resumed.id).toBe(session.id);
    expect(resumed.items.map((entry: any) => entry.id)).toEqual(session.items.slice(1).map((entry: any) => entry.id));
    const history = (await h.call('GET', '/api/review-days/2026-10-20?timeZone=UTC')).body;
    expect(history.sessions.flatMap((entry: any) => entry.items).every((entry: any) => entry.knowledgePointId !== item.knowledgePointId)).toBe(true);
    expect((await h.call('GET', `/api/ask-threads?pointId=${item.knowledgePointId}`)).body.threads).toEqual([]);
    expect((await h.call('GET', `/api/ask-threads?sessionId=${session.id}`)).body.threads[0].asks).toEqual([otherAsk]);
    expect(h.db.$client.pragma('foreign_key_check')).toEqual([]);
    expect((await h.call('POST', `/api/sessions/${session.id}/finish`)).status).toBe(200);
  });

  it('删除前置知识点后，只解除对应前置关系，后续知识点仍保留且可学习', async () => {
    const { h, item } = await start();
    const points = loadPoints(h.db);
    const otherPrerequisite = points.find((point) => point.title === 'unknown 类型收窄')!;
    const next = points.find((point) => point.title === '知识点 0')!;
    await h.call('PATCH', `/api/points/${otherPrerequisite.id}/learning`, { excluded: true });
    expect((await h.call('GET', '/api/map')).body.points.find((point: any) => point.id === next.id).fog).toBe(true);
    expect((await remove(h, item.knowledgePointId)).status).toBe(200);
    const map = (await h.call('GET', '/api/map')).body;
    expect(map.points.find((point: any) => point.id === next.id)).toMatchObject({ onEdge: true, prerequisiteIds: [otherPrerequisite.id] });
    await h.worker.runUntilIdle();
    expect(loadPoints(h.db).some((point) => point.id === item.knowledgePointId)).toBe(false);
  });

  it('不存在或已经删除的知识点返回 404，不影响其他知识点', async () => {
    const { h, item } = await start();
    expect((await remove(h, 'missing')).status).toBe(404);
    await remove(h, item.knowledgePointId);
    const remaining = loadPoints(h.db);
    expect((await remove(h, item.knowledgePointId)).status).toBe(404);
    expect(loadPoints(h.db)).toEqual(remaining);
  });

  it('本节所有知识点被删除后，空课堂仍能恢复和结束', async () => {
    const { h, session } = await start();
    for (const item of session.items) expect((await remove(h, item.knowledgePointId)).status).toBe(200);
    expect((await h.call('POST', '/api/sessions/next')).body.session).toMatchObject({ id: session.id, items: [] });
    expect((await h.call('POST', `/api/sessions/${session.id}/finish`)).status).toBe(200);
  });

  it('摸底中删除知识点后，移除对应题目和摸底作答，继续考查其余知识点', async () => {
    const h = createHarness();
    const topicId = await h.startTopic('TypeScript', { skipPlacement: false });
    await h.call('POST', `/api/topics/${topicId}/placement`, { background: '从零开始' });
    await h.worker.runUntilIdle();
    const state = (await h.call('GET', `/api/topics/${topicId}/placement`)).body;
    const pointId = state.question.pointId;
    await h.call('POST', `/api/topics/${topicId}/placement/answer`, { pointId, choice: -1 });
    expect((await remove(h, pointId)).status).toBe(200);
    const placement = h.db.select().from(placements).where(eq(placements.topicId, topicId)).get()!;
    expect(placement.startIds).not.toContain(pointId);
    expect((placement.probes as { pointId: string }[]).some((probe) => probe.pointId === pointId)).toBe(false);
    expect((placement.answers as { pointId: string }[]).some((answer) => answer.pointId === pointId)).toBe(false);
    const next = await h.call('GET', `/api/topics/${topicId}/placement`);
    expect(next.status).toBe(200);
    expect(next.body.question?.pointId).not.toBe(pointId);
  });

  it('单项重新生成期间删除知识点，不写回已经删除的内容', async () => {
    const { h, session, item } = await start();
    const gate = pauseGeneration(h, 'lesson');
    const pending = h.call('POST', `/api/sessions/${session.id}/items/${item.id}/regenerate`);
    await gate.started;
    expect((await remove(h, item.knowledgePointId)).status).toBe(200);
    gate.resume();
    expect((await pending).status).toBe(404);
    expect(h.db.select().from(items).where(eq(items.knowledgePointId, item.knowledgePointId)).all()).toEqual([]);
  });

  it('按说明构建课堂期间删除知识点，其余内容仍可正常开始', async () => {
    const h = createHarness();
    await h.startTopic();
    const pointId = loadPoints(h.db)[0]!.id;
    const gate = pauseGeneration(h, 'lesson');
    const pending = h.call('POST', '/api/sessions/next', { guidance: '换成生活中的例子' });
    await gate.started;
    await remove(h, pointId);
    gate.resume();
    const response = await pending;
    expect(response.status).toBe(200);
    expect(response.body.session.items.length).toBeGreaterThan(0);
    expect(response.body.session.items.some((item: any) => item.knowledgePointId === pointId)).toBe(false);
    expect(response.body.guided.applied).toBe(response.body.session.items.length);
  });

  it('后台备课期间删除知识点，丢弃该点的生成结果，其余备课继续', async () => {
    const { h, item } = await start();
    h.db.update(items).set({ status: 'void' }).where(eq(items.knowledgePointId, item.knowledgePointId)).run();
    const gate = pauseGeneration(h, 'lesson');
    const pending = fillPool({ db: h.db, model: h.model, settings: settingsSource(h.db, {}), clock: () => DAY1, illustrations: false }, DAY1);
    await gate.started;
    await remove(h, item.knowledgePointId);
    gate.resume();
    expect((await pending).retryable).toBeUndefined();
    expect(h.db.select().from(items).where(eq(items.knowledgePointId, item.knowledgePointId)).all()).toEqual([]);
  });

  it('拆解期间删除知识点，不再为它新增前置知识点', async () => {
    const { h, item } = await start();
    const handlers = createHandlers({ db: h.db, model: h.model, clock: () => DAY1, settings: settingsSource(h.db, {}) });
    const gate = pauseGeneration(h, 'decomposition');
    const pending = handlers.decompose.run({ knowledgePointId: item.knowledgePointId });
    await gate.started;
    await remove(h, item.knowledgePointId);
    const remaining = loadPoints(h.db);
    gate.resume();
    await pending;
    expect(loadPoints(h.db)).toEqual(remaining);
    expect(h.db.$client.pragma('foreign_key_check')).toEqual([]);
  });

  it('摸底题生成期间删除知识点，生成完成后不再包含该点', async () => {
    const h = createHarness();
    const topicId = await h.startTopic('TypeScript', { skipPlacement: false });
    const pointId = loadPoints(h.db)[0]!.id;
    await h.call('POST', `/api/topics/${topicId}/placement`, { background: '从零开始' });
    const gate = pauseGeneration(h, 'placement');
    const pending = h.worker.runUntilIdle();
    await gate.started;
    await remove(h, pointId);
    gate.resume();
    await pending;
    const placement = h.db.select().from(placements).where(eq(placements.topicId, topicId)).get()!;
    expect(placement.startIds).not.toContain(pointId);
    expect((placement.probes as { pointId: string }[]).some((probe) => probe.pointId === pointId)).toBe(false);
    expect((await h.call('GET', `/api/topics/${topicId}/placement`)).body.question?.pointId).not.toBe(pointId);
  });

  it.each(['知识点', '课堂'] as const)('%s 提问期间删除知识点，不保存失去上下文的问答', async (scope) => {
    const { h, session, item } = await start();
    const thread = (await h.call('POST', '/api/ask-threads', scope === '知识点' ? { pointId: item.knowledgePointId } : { sessionId: session.id })).body;
    const gate = pauseGeneration(h, 'answer');
    const pending = h.call('POST', '/api/asks', { threadId: thread.id, pointId: item.knowledgePointId, question: '请解释一下' });
    await gate.started;
    await remove(h, item.knowledgePointId);
    gate.resume();
    expect((await pending).status).toBe(404);
    expect(h.db.$client.pragma('foreign_key_check')).toEqual([]);
  });

  it('申诉期间删除知识点，不恢复已删除的学习状态', async () => {
    const { h, session, item } = await start();
    const answer = await h.call('POST', '/api/attempts', { sessionId: session.id, itemId: item.id, answer: { choice: 0 } });
    const gate = pauseGeneration(h, 'appeal');
    const pending = h.call('POST', `/api/attempts/${answer.body.attemptId}/appeal`, { reason: APPEAL_ACCEPT_MARK });
    await gate.started;
    await remove(h, item.knowledgePointId);
    gate.resume();
    expect((await pending).status).toBe(404);
    expect(loadStates(h.db).has(item.knowledgePointId)).toBe(false);
  });
});
