import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import type { StructuredModel } from '../../src/ai/gateway';
import { createCheatsheets, createCheatsheetHandler, requestAllCheatsheetUpdates, requestCheatsheetUpdate } from '../../src/server/cheatsheets';
import { openDb } from '../../src/store/db';
import { attempts, items, jobs, knowledgePoints, memoryStates, sessions, topics } from '../../src/store/schema';
import { MCQ, createFakeModel } from '../fixtures/fake-model';
import { DAY1 } from '../fixtures/harness';

const databases: ReturnType<typeof openDb>[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.$client.close();
});

/** 构造知识与真实作答，讲解正文故意带有不应进入速查提示词的私有文字。 */
function setup() {
  const db = openDb(':memory:');
  databases.push(db);
  const fake = createFakeModel();
  const service = createCheatsheets({ db });
  const handler = createCheatsheetHandler({ db, model: fake.model, clock: () => DAY1 });
  function topic(id = 'topic') {
    db.insert(topics).values({ id, title: `主题 ${id}`, graphStatus: 'ready', placementStatus: 'skipped', createdAt: DAY1 }).run();
    for (let index = 1; index <= 3; index += 1) {
      db.insert(knowledgePoints).values({ id: `${id}-${index}`, topicId: id, title: `知识点 ${index}`, summary: `要点概要 ${index}`, position: index }).run();
      db.insert(memoryStates).values({ knowledgePointId: `${id}-${index}`, stage: 'unlearned', updatedAt: DAY1 }).run();
    }
    return id;
  }
  function learn(pointId: string, correct = false) {
    const itemId = randomUUID();
    const sessionId = randomUUID();
    db.insert(items).values({ id: itemId, knowledgePointId: pointId, kind: 'lesson', form: 'direct', questionForm: 'mcq', content: { explanation: '私人的课堂讲解', check: MCQ }, estSeconds: 120, status: 'used', createdAt: DAY1 }).run();
    db.insert(sessions).values({ id: sessionId, startedAt: DAY1, budgetSeconds: 600, device: 'desktop' }).run();
    db.insert(attempts).values({ id: randomUUID(), itemId, sessionId, answer: { text: '私人的答案' }, feedback: '私人的批改', correct, createdAt: DAY1 }).run();
    db.update(memoryStates).set({ stage: 'understand' }).where(eq(memoryStates.knowledgePointId, pointId)).run();
  }
  function removePoint(pointId: string) {
    for (const item of db.select().from(items).where(eq(items.knowledgePointId, pointId)).all()) {
      db.delete(attempts).where(eq(attempts.itemId, item.id)).run();
      db.delete(items).where(eq(items.id, item.id)).run();
    }
    db.delete(memoryStates).where(eq(memoryStates.knowledgePointId, pointId)).run();
    db.delete(knowledgePoints).where(eq(knowledgePoints.id, pointId)).run();
  }
  async function drain() {
    for (;;) {
      const job = db.select().from(jobs).where(eq(jobs.status, 'pending')).get();
      if (!job) break;
      db.update(jobs).set({ status: 'running' }).where(eq(jobs.id, job.id)).run();
      await handler.run(job.payload);
      db.update(jobs).set({ status: 'done' }).where(eq(jobs.id, job.id)).run();
    }
  }
  return { db, fake, service, handler, topic, learn, removePoint, drain };
}

describe('主题速查表', () => {
  it('导入、入池和推断掌握都不代表实际学过；空主题目录可查看且不调用 AI', () => {
    const h = setup();
    h.topic();
    h.db.update(memoryStates).set({ stage: 'inferred' }).where(eq(memoryStates.knowledgePointId, 'topic-1')).run();
    h.db.insert(items).values({ id: 'prepared', knowledgePointId: 'topic-2', kind: 'lesson', form: 'direct', questionForm: 'mcq', content: { explanation: '已经准备好的讲解', check: MCQ }, estSeconds: 120, createdAt: DAY1 }).run();
    h.service.refresh('topic', DAY1);
    const sheet = h.service.get('topic');
    expect(sheet.status).toBe('empty');
    expect(sheet.learnedCount).toBe(0);
    expect(sheet.outline).toHaveLength(3);
    expect(sheet.entries).toEqual([]);
    expect(h.db.select().from(jobs).all()).toHaveLength(0);
    expect(h.fake.calls).toEqual([]);
  });

  it('答错且仍处理解阶段也能收录；只依据知识点，不发送课堂和个人记录', async () => {
    const h = setup();
    h.topic();
    h.learn('topic-1', false);
    requestCheatsheetUpdate(h.db, 'topic', DAY1);
    await h.drain();
    const sheet = h.service.get('topic');
    expect(sheet).toMatchObject({ status: 'ready', pointCount: 3, learnedCount: 1, entryCount: 1 });
    expect(sheet.entries.map((entry) => entry.pointId)).toEqual(['topic-1']);
    expect(sheet.markdown).toContain('知识点 2（未学）');
    expect(sheet.markdown).not.toContain('### 知识点 2');
    expect(h.fake.prompts.join('\n')).toContain('要点概要 1');
    expect(h.fake.prompts.join('\n')).not.toMatch(/私人的课堂讲解|私人的答案|私人的批改/);
  });

  it('新学只补一条；普通复习不重写已有要点，也不再次调用 AI', async () => {
    const h = setup();
    h.topic();
    h.learn('topic-1');
    requestCheatsheetUpdate(h.db, 'topic', DAY1);
    await h.drain();
    const original = h.service.get('topic').entries[0];
    h.learn('topic-1', true);
    requestCheatsheetUpdate(h.db, 'topic', DAY1);
    await h.drain();
    expect(h.fake.calls).toEqual(['cheatsheet']);
    h.learn('topic-2');
    requestCheatsheetUpdate(h.db, 'topic', DAY1);
    await h.drain();
    const sheet = h.service.get('topic');
    expect(sheet.entries).toHaveLength(2);
    expect(sheet.entries[0]).toEqual(original);
    expect(h.fake.calls).toEqual(['cheatsheet', 'cheatsheet']);
    expect(h.fake.prompts[1]).toContain('"pointId":"topic-2"');
    expect(h.fake.prompts[1]).not.toContain('"pointId":"topic-1"');
    expect(h.service.list()).toHaveLength(1);
  });

  it('多个主题的自动整理各自排队，不会互相覆盖', async () => {
    const h = setup();
    h.topic('a');
    h.topic('b');
    h.learn('a-1');
    h.learn('b-1');
    requestAllCheatsheetUpdates(h.db, DAY1);
    requestAllCheatsheetUpdates(h.db, DAY1);
    expect(h.db.select().from(jobs).all()).toHaveLength(2);
    await h.drain();
    expect(h.service.get('a').entries.map((entry) => entry.pointId)).toEqual(['a-1']);
    expect(h.service.get('b').entries.map((entry) => entry.pointId)).toEqual(['b-1']);
  });

  it('更新失败保留已有内容，普通复习不反复重试，用户可以主动重试', async () => {
    const h = setup();
    h.topic();
    h.learn('topic-1');
    requestCheatsheetUpdate(h.db, 'topic', DAY1);
    await h.drain();
    const original = h.service.get('topic').entries;
    h.learn('topic-2');
    requestCheatsheetUpdate(h.db, 'topic', DAY1);
    const failed = createCheatsheetHandler({ db: h.db, model: createFakeModel({ invalid: ['cheatsheet'] }).model, clock: () => DAY1 });
    await expect(failed.run({ topicId: 'topic' })).rejects.toThrow();
    h.db.update(jobs).set({ status: 'failed' }).where(eq(jobs.status, 'pending')).run();
    failed.onGiveUp?.({ topicId: 'topic' }, new Error('fail'));
    expect(h.service.get('topic')).toMatchObject({ status: 'failed', entries: original });
    const count = h.db.select().from(jobs).all().length;
    h.learn('topic-1', true);
    requestCheatsheetUpdate(h.db, 'topic', DAY1);
    expect(h.db.select().from(jobs).all()).toHaveLength(count);
    h.service.refresh('topic', DAY1);
    await h.drain();
    expect(h.service.get('topic')).toMatchObject({ status: 'ready', entryCount: 2 });
    expect(h.service.get('topic').entries[0]).toEqual(original[0]);
  });

  it('生成期间删除知识点，晚到的结果不能把它放回速查表', async () => {
    const h = setup();
    h.topic();
    h.learn('topic-1');
    h.service.refresh('topic', DAY1);
    let release!: () => void;
    const pause = new Promise<void>((resolve) => { release = resolve; });
    const model: StructuredModel = { async generate(request) { await pause; return h.fake.model.generate(request); } };
    const handler = createCheatsheetHandler({ db: h.db, model, clock: () => DAY1 });
    const running = handler.run({ topicId: 'topic' });
    h.removePoint('topic-1');
    requestCheatsheetUpdate(h.db, 'topic', DAY1);
    release();
    await running;
    expect(h.service.get('topic')).toMatchObject({ status: 'empty', learnedCount: 0, entries: [] });
    expect(h.service.get('topic').markdown).not.toContain('知识点 1');
  });

  it('生成期间又学到新知识点，旧任务完成不会丢掉后来的整理需求', async () => {
    const h = setup();
    h.topic();
    h.learn('topic-1');
    h.service.refresh('topic', DAY1);
    h.db.update(jobs).set({ status: 'running' }).run();
    let release!: () => void;
    const pause = new Promise<void>((resolve) => { release = resolve; });
    const model: StructuredModel = { async generate(request) { await pause; return h.fake.model.generate(request); } };
    const handler = createCheatsheetHandler({ db: h.db, model, clock: () => DAY1 });
    const running = handler.run({ topicId: 'topic' });
    h.learn('topic-2');
    requestCheatsheetUpdate(h.db, 'topic', DAY1);
    release();
    await running;
    await h.drain();
    expect(h.service.get('topic')).toMatchObject({ status: 'ready', learnedCount: 2, entryCount: 2 });
    expect(h.service.get('topic').entries.map((entry) => entry.pointId)).toEqual(['topic-1', 'topic-2']);
  });
});
