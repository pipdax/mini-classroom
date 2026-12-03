import { describe, expect, it } from 'vitest';
import { APPEAL_ACCEPT_MARK, APPEAL_VOID_MARK, MCQ } from '../fixtures/fake-model';
import { createHarness } from '../fixtures/harness';

/** 第 1 节："联合类型"选择题答对，"unknown 类型收窄"简答答错 */
async function firstSession(harness = createHarness()) {
  await harness.startTopic();
  const session = (await harness.call('POST', '/api/sessions/next')).body.session;
  const [union, unknown] = session.items;
  const right = await harness.call('POST', '/api/attempts', { sessionId: session.id, itemId: union.id, answer: { choice: MCQ.answerIndex } });
  const wrong = await harness.call('POST', '/api/attempts', { sessionId: session.id, itemId: unknown.id, answer: { text: '不记得了' } });
  const stageOf = async (id: string) => (await harness.call('GET', `/api/points/${id}`)).body.stage;
  return { ...harness, session, union, unknown, rightId: right.body.attemptId, wrongId: wrong.body.attemptId, stageOf };
}

/**
 * 申诉：对 AI 的判错有异议时由 AI 重新判定。答案也成立则改判答对、补一次自评；
 * 题目有误则作废、不计入记忆状态；否则维持原判。
 */
describe('申诉', () => {
  it('答案也成立：还原作答前的记忆状态，改判为答对，补自评后按答对计入', async () => {
    const { call, unknown, wrongId, stageOf } = await firstSession();
    expect(await stageOf(unknown.knowledgePointId)).toBe('understand');
    const res = await call('POST', `/api/attempts/${wrongId}/appeal`, { reason: `我的说法也对 ${APPEAL_ACCEPT_MARK}` });
    expect(res.body).toEqual({ outcome: 'accepted', feedback: '你的答案也成立', needsRating: true });
    expect(await stageOf(unknown.knowledgePointId)).toBe('unlearned');
    await call('POST', `/api/attempts/${wrongId}/rating`, { selfRating: 'good' });
    expect(await stageOf(unknown.knowledgePointId)).toBe('recall');
  });

  it('题目有误：这次作答作废，记忆状态还原，作答记录里标明', async () => {
    const { call, unknown, wrongId, stageOf } = await firstSession();
    const res = await call('POST', `/api/attempts/${wrongId}/appeal`, { reason: `题目有歧义 ${APPEAL_VOID_MARK}` });
    expect(res.body.outcome).toBe('void');
    expect(await stageOf(unknown.knowledgePointId)).toBe('unlearned');
    const record = (await call('GET', `/api/points/${unknown.knowledgePointId}`)).body.records[0];
    expect(record).toMatchObject({ voided: true, appeal: { outcome: 'void', reason: `题目有歧义 ${APPEAL_VOID_MARK}` } });
    const topicId = (await call('GET', '/api/topics')).body.topics[0].id;
    const exported = await call('POST', '/api/topic-packages/export', { topicIds: [topicId] });
    expect(exported.status).toBe(200);
    expect(exported.body.package.points.some((point: { id: string }) => point.id === unknown.knowledgePointId)).toBe(true);
    expect(exported.body.package.lessons.some((lesson: { pointId: string }) => lesson.pointId === unknown.knowledgePointId)).toBe(false);
  });

  it('维持原判：记忆状态不变', async () => {
    const { call, unknown, wrongId, stageOf } = await firstSession();
    expect((await call('POST', `/api/attempts/${wrongId}/appeal`, { reason: '我觉得没错' })).body.outcome).toBe('rejected');
    expect(await stageOf(unknown.knowledgePointId)).toBe('understand');
  });

  it('答对的不能申诉；同一次作答只能申诉一次；理由不能为空', async () => {
    const { call, rightId, wrongId } = await firstSession();
    expect((await call('POST', `/api/attempts/${rightId}/appeal`, { reason: '…' })).status).toBe(400);
    await call('POST', `/api/attempts/${wrongId}/appeal`, { reason: '我觉得没错' });
    expect((await call('POST', `/api/attempts/${wrongId}/appeal`, { reason: '再申诉' })).status).toBe(409);
    expect((await call('POST', `/api/attempts/${wrongId}/appeal`, { reason: '  ' })).status).toBe(400);
  });

  it('之后这个知识点又有了计入记忆的作答，就不能再对早先那次申诉', async () => {
    const harness = await firstSession();
    const { call, worker, session, unknown, wrongId } = harness;
    await call('POST', `/api/sessions/${session.id}/finish`);
    await worker.runUntilIdle();
    const next = (await call('POST', '/api/sessions/next')).body.session;
    const again = next.items.find((i: any) => i.knowledgePointId === unknown.knowledgePointId);
    await call('POST', '/api/attempts', { sessionId: next.id, itemId: again.id, answer: { choice: 0 } });
    expect((await call('POST', `/api/attempts/${wrongId}/appeal`, { reason: APPEAL_ACCEPT_MARK })).status).toBe(409);
  });
});
