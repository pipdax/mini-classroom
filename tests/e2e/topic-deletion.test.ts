import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { loadPoints, loadStates } from '../../src/store/repo';
import {
  asks, askThreads, attempts, cheatsheets, domains, existingKnowledge, illustrations, items, jobs,
  knowledgePoints, memoryStates, placements, relations, sessionItems, sessions, topicCheatsheets, topicDrafts, topics,
} from '../../src/store/schema';
import type { NextSession, Session, SessionItem } from '../../src/web/api';
import { CORRECT_MARK, MCQ, createFakeIllustrator } from '../fixtures/fake-model';
import { DAY1, createHarness } from '../fixtures/harness';
import { TOPIC_IMAGE } from '../fixtures/topic-image';

type Harness = ReturnType<typeof createHarness>;
const remove = (h: Harness, id: string) => h.call('DELETE', `/api/topics/${id}`);

async function beginSession(h: Harness) {
  const result = await h.call<NextSession>('POST', '/api/sessions/next', { timeZone: 'UTC' });
  expect(result.status).toBe(200);
  expect(result.body.session).not.toBeNull();
  return result.body.session!;
}

async function answer(h: Harness, session: Session, item: SessionItem) {
  const result = await h.call('POST', '/api/attempts', {
    sessionId: session.id, itemId: item.id,
    answer: item.question?.type === 'mcq' ? { choice: MCQ.answerIndex }
      : item.question?.type === 'pick_line' ? { choice: 1 } : { text: CORRECT_MARK },
  });
  expect(result.status).toBe(201);
  if (result.body.needsRating) {
    expect((await h.call('POST', `/api/attempts/${result.body.attemptId}/rating`, { selfRating: 'good' })).status).toBe(200);
  }
}

function pauseGeneration(h: Harness, name: string) {
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const generate = h.model.generate;
  h.model.generate = async request => {
    if (request.name === name) {
      started.resolve();
      await resume.promise;
    }
    return generate(request);
  };
  return { started: started.promise, resume: () => resume.resolve() };
}

/** 删除主题必须清理完整学习资料，并保留其他主题和用户的公共设置。 */
describe('删除学习主题', () => {
  it('清理主题讨论、图片、摸底、课程、进度、提问和速查表，刷新后也不再出现', async () => {
    const h = createHarness({ illustrator: createFakeIllustrator().illustrator });
    const draft = (await h.call('POST', '/api/topic-drafts', {
      idea: '希望用 Python 独立整理销售报表', images: [TOPIC_IMAGE],
    })).body;
    const reply = (await h.call('POST', `/api/topic-drafts/${draft.id}/reply`, { revision: draft.revision })).body;
    const topicId = (await h.call('POST', `/api/topic-drafts/${draft.id}/confirm`, { revision: reply.revision })).body.topicId;
    await h.worker.runUntilIdle();
    expect((await h.call('POST', `/api/topics/${topicId}/placement`, { background: '会 Excel，也写过 JavaScript' })).status).toBe(200);
    await h.worker.runUntilIdle();
    expect(h.db.select().from(existingKnowledge).where(eq(existingKnowledge.topicId, topicId)).all().length).toBeGreaterThan(0);
    await h.call('POST', `/api/topics/${topicId}/placement/skip`);
    await h.worker.runUntilIdle();
    const session = await beginSession(h);
    const item = session.items[0]!;
    await answer(h, session, item);
    for (const scope of [{ pointId: item.knowledgePointId }, { sessionId: session.id }]) {
      const thread = (await h.call('POST', '/api/ask-threads', scope)).body;
      expect((await h.call('POST', '/api/asks', { threadId: thread.id, question: '请再解释一下' })).status).toBe(201);
    }
    const sheet = await h.call('POST', `/api/cheatsheets/${topicId}/refresh`);
    expect(sheet.status).toBe(200);
    await h.worker.runUntilIdle();
    expect(h.db.select().from(illustrations).all().length).toBeGreaterThan(0);
    const unfinishedDraft = (await h.call('POST', '/api/topic-drafts', { idea: '以后再学画画' })).body;
    h.db.insert(existingKnowledge).values({ id: 'personal-knowledge', text: '用户自行记录的常识', createdAt: DAY1 }).run();
    const domainTree = h.db.select().from(domains).all();
    const settings = (await h.call('GET', '/api/settings')).body;

    expect((await remove(h, topicId)).status).toBe(200);
    for (const table of [topics, knowledgePoints, relations, memoryStates, items, illustrations, attempts, sessionItems, sessions, placements, asks, askThreads, cheatsheets, topicCheatsheets]) {
      expect(h.db.select().from(table).all()).toEqual([]);
    }
    expect(h.db.select().from(topicDrafts).all().map(row => row.id)).toEqual([unfinishedDraft.id]);
    expect(h.db.select().from(existingKnowledge).all().map(row => row.id)).toEqual(['personal-knowledge']);
    expect(h.db.select().from(domains).all()).toEqual(domainTree);
    expect((await h.call('GET', '/api/settings')).body).toEqual(settings);
    expect((await h.call('GET', '/api/topics')).body.topics).toEqual([]);
    expect((await h.call('GET', '/api/map')).body.points).toEqual([]);
    expect((await h.call('GET', '/api/review-days?timeZone=UTC')).body.days).toEqual([]);
    expect((await h.call('GET', `/api/topic-drafts/${draft.id}`)).status).toBe(404);
    expect((await h.call('GET', `/api/cheatsheets/${topicId}`)).status).toBe(404);
    expect(h.db.select().from(jobs).all().every(job => ['fill_pool', 'classify_domains'].includes(job.type))).toBe(true);
    await h.worker.runUntilIdle();
    expect((await h.call('POST', '/api/sessions/next')).body.session).toBeNull();
    expect(h.db.$client.pragma('foreign_key_check')).toEqual([]);
  });

  it('混合课程只删目标主题的内容，其他主题的作答、进度、提问和速查表保持原样', async () => {
    const h = createHarness();
    const targetId = await h.startTopic('准备删除的主题');
    const session = await beginSession(h);
    await answer(h, session, session.items[0]!);
    const otherId = await h.startTopic('继续学习的主题');
    const otherItem = h.db.select({ item: items }).from(items).innerJoin(knowledgePoints, eq(items.knowledgePointId, knowledgePoints.id))
      .where(eq(knowledgePoints.topicId, otherId)).get()!.item;
    h.db.insert(sessionItems).values({ sessionId: session.id, itemId: otherItem.id, position: session.items.length }).run();
    const mixed = await beginSession(h);
    await answer(h, mixed, mixed.items.at(-1)!);
    const thread = (await h.call('POST', '/api/ask-threads', { sessionId: session.id })).body;
    await h.call('POST', '/api/asks', { threadId: thread.id, itemId: session.items[0]!.id, question: '要删除的内容' });
    const keptAsk = (await h.call('POST', '/api/asks', { threadId: thread.id, itemId: otherItem.id, question: '要保留的内容' })).body;
    const sheets = [];
    for (const id of [targetId, otherId]) {
      const response = await h.call('POST', `/api/cheatsheets/${id}/refresh`);
      expect(response.status).toBe(200);
      sheets.push(response.body.topicId as string);
    }
    await h.worker.runUntilIdle();
    const detail = (await h.call('GET', `/api/points/${otherItem.knowledgePointId}`)).body;
    const state = loadStates(h.db).get(otherItem.knowledgePointId);
    const otherPoints = loadPoints(h.db).filter(point => point.topicId === otherId);
    const keptSheet = (await h.call('GET', `/api/cheatsheets/${sheets[1]}`)).body;

    expect((await remove(h, targetId)).status).toBe(200);
    expect((await h.call('GET', '/api/topics')).body.topics.map((topic: { id: string }) => topic.id)).toEqual([otherId]);
    expect(loadPoints(h.db)).toEqual(otherPoints);
    expect(loadStates(h.db).get(otherItem.knowledgePointId)).toEqual(state);
    expect((await h.call('GET', `/api/points/${otherItem.knowledgePointId}`)).body).toEqual(detail);
    const resumed = await beginSession(h);
    expect(resumed.id).toBe(session.id);
    expect(resumed.items.map(item => item.id)).toEqual([otherItem.id]);
    expect(h.db.select().from(sessions).where(eq(sessions.id, session.id)).get()!.newTopicId).toBeNull();
    expect((await h.call('GET', `/api/ask-threads?sessionId=${session.id}`)).body.threads[0].asks).toEqual([keptAsk]);
    expect((await h.call('GET', `/api/cheatsheets/${sheets[0]}`)).status).toBe(404);
    expect((await h.call('GET', `/api/cheatsheets/${sheets[1]}`)).body).toEqual(keptSheet);
    expect(h.db.$client.pragma('foreign_key_check')).toEqual([]);
  });

  it('不存在或已删除的主题返回 404，尚未生成知识点的主题也能删除', async () => {
    const h = createHarness();
    const keepId = await h.startTopic('保留的主题');
    const points = loadPoints(h.db);
    const targetId = (await h.call('POST', '/api/topics', { title: '刚创建的主题' })).body.topicId;
    expect((await remove(h, 'missing')).status).toBe(404);
    expect((await remove(h, targetId)).status).toBe(200);
    expect((await remove(h, targetId)).status).toBe(404);
    await h.worker.runUntilIdle();
    expect(loadPoints(h.db)).toEqual(points);
    expect((await h.call('GET', '/api/topics')).body.topics.map((topic: { id: string }) => topic.id)).toEqual([keepId]);
  });

  it('删除任一步失败时回滚整次操作，不留下半个主题', async () => {
    const h = createHarness();
    const topicId = await h.startTopic();
    const session = await beginSession(h);
    await answer(h, session, session.items[0]!);
    const before = { points: loadPoints(h.db), states: loadStates(h.db), items: h.db.select().from(items).all(), attempts: h.db.select().from(attempts).all() };
    h.db.$client.exec("CREATE TEMP TRIGGER refuse_topic_delete BEFORE DELETE ON topics BEGIN SELECT RAISE(ABORT, '模拟删除失败'); END;");
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await remove(h, topicId)).status).toBe(500);
    } finally {
      log.mockRestore();
    }
    expect(loadPoints(h.db)).toEqual(before.points);
    expect(loadStates(h.db)).toEqual(before.states);
    expect(h.db.select().from(items).all()).toEqual(before.items);
    expect(h.db.select().from(attempts).all()).toEqual(before.attempts);
    expect((await beginSession(h)).id).toBe(session.id);
    expect(h.db.$client.pragma('foreign_key_check')).toEqual([]);
  });

  it.each(['knowledge_graph', 'placement', 'domain_classification', 'lesson', 'cheatsheet'])('%s 生成途中删除主题，不写回已经删除的资料', async name => {
    const h = createHarness();
    let topicId: string;
    if (name === 'knowledge_graph' || name === 'domain_classification') {
      topicId = (await h.call('POST', '/api/topics', { title: '生成中的主题' })).body.topicId;
      if (name === 'domain_classification') await h.worker.runOnce();
    } else {
      topicId = await h.startTopic('生成中的主题', { skipPlacement: false });
      if (name === 'placement') await h.call('POST', `/api/topics/${topicId}/placement`, { background: '会写 JavaScript' });
      if (name === 'lesson') await h.call('POST', `/api/topics/${topicId}/placement/skip`);
      if (name === 'cheatsheet') {
        await h.call('POST', `/api/topics/${topicId}/placement/skip`);
        await h.worker.runUntilIdle();
        const session = await beginSession(h);
        await answer(h, session, session.items[0]!);
        await h.call('POST', `/api/cheatsheets/${topicId}/refresh`);
      }
    }
    const gate = pauseGeneration(h, name);
    const running = h.worker.runUntilIdle();
    await gate.started;
    expect((await remove(h, topicId)).status).toBe(200);
    gate.resume();
    await running;
    for (const table of [topics, knowledgePoints, memoryStates, items, placements, existingKnowledge, cheatsheets, topicCheatsheets]) {
      expect(h.db.select().from(table).all()).toEqual([]);
    }
    if (name === 'domain_classification') expect(h.db.select().from(domains).all()).toEqual([]);
    expect(h.db.$client.pragma('foreign_key_check')).toEqual([]);
  });

  it('课堂提问途中删除整个主题，不保存失去上下文的问答', async () => {
    const h = createHarness();
    const topicId = await h.startTopic();
    const session = await beginSession(h);
    const thread = (await h.call('POST', '/api/ask-threads', { sessionId: session.id })).body;
    const gate = pauseGeneration(h, 'answer');
    const pending = h.call('POST', '/api/asks', { threadId: thread.id, question: '这节课讲了什么' });
    await gate.started;
    expect((await remove(h, topicId)).status).toBe(200);
    gate.resume();
    expect((await pending).status).toBe(404);
    expect(h.db.select().from(asks).all()).toEqual([]);
    expect(h.db.select().from(askThreads).all()).toEqual([]);
  });
});
