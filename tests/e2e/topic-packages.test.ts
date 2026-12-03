import { asc, eq, inArray, sql } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { illustrationRefs, type LessonContent } from '../../src/shared/content';
import type { TopicPackage, TopicPackagePreview } from '../../src/shared/topic-package';
import { insertItem } from '../../src/store/repo';
import { attempts, domains, illustrations, items, jobs, knowledgePoints, memoryStates, relations, topics } from '../../src/store/schema';
import { createFakeIllustrator, MCQ, SHORT } from '../fixtures/fake-model';
import { DAY1, createHarness } from '../fixtures/harness';

type Harness = ReturnType<typeof createHarness>;

async function exportTopics(harness: Harness, topicIds: string[]): Promise<TopicPackage> {
  const result = await harness.call('POST', '/api/topic-packages/export', { topicIds });
  expect(result.status).toBe(200);
  expect(result.body.filename).toMatch(/\.weiketang\.json$/);
  return result.body.package;
}

function rowCounts(harness: Harness) {
  return [topics, knowledgePoints, memoryStates, items, domains, relations, illustrations, attempts, jobs]
    .map(table => harness.db.select({ count: sql<number>`count(*)` }).from(table).get()!.count);
}

describe('主题学习包导出与导入', () => {
  it('多选主题带走全部知识点和领域祖先；不混入其它主题或个人信息', async () => {
    const author = createHarness();
    const first = await author.startTopic('类型基础');
    const second = await author.startTopic('工程实践');
    const omitted = await author.startTopic('私人主题');
    author.db.update(topics).set({ learningBrief: { goal: '理解类型', scope: ['联合类型'], background: '不应分享的背景自述' } }).where(eq(topics.id, first)).run();
    await author.call('POST', '/api/existing-knowledge', { text: '不应分享的已有知识' });
    const root = (await author.call('POST', '/api/domains', { name: '编程', parentId: null })).body;
    const child = (await author.call('POST', '/api/domains', { name: '类型', parentId: root.id })).body;
    const selectedPoints = author.db.select().from(knowledgePoints).where(inArray(knowledgePoints.topicId, [first, second])).all();
    await author.call('POST', '/api/domain-assignments', { assignments: [{ kind: 'point', id: selectedPoints[0]!.id, domainId: child.id }] });
    const unrelatedDomain = (await author.call('POST', '/api/domains', { name: '无关领域', parentId: null })).body;
    const callsBefore = author.calls.length;
    const preview = await author.call<TopicPackagePreview>('POST', '/api/topic-packages/export/preview', { topicIds: [first, second] });
    expect(preview.status).toBe(200);
    expect(preview.body.pointCount).toBe(30);
    expect(preview.body.topics).toHaveLength(2);
    const pack = await exportTopics(author, [first, second]);
    expect(author.calls).toHaveLength(callsBefore);
    expect(new Set(pack.points.map(point => point.id))).toEqual(new Set(selectedPoints.map(point => point.id)));
    expect(pack.topics.map(topic => topic.id)).not.toContain(omitted);
    expect(pack.topics.find(topic => topic.id === first)).toMatchObject({ goal: '理解类型', scope: ['联合类型'] });
    expect(pack.domains).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: root.id, name: '编程' }),
      expect.objectContaining({ id: child.id, parentId: root.id }),
    ]));
    expect(pack.domains.map(domain => domain.id)).not.toContain(unrelatedDomain.id);
    expect(pack.relations.length).toBeGreaterThan(0);
    for (const relation of pack.relations) {
      expect(selectedPoints.some(point => point.id === relation.fromId)).toBe(true);
      expect(selectedPoints.some(point => point.id === relation.toId)).toBe(true);
    }
    expect(JSON.stringify(pack)).not.toMatch(/不应分享|私人主题|background|selfRating|lastMisconception|feedback|apiKey/);
    expect(preview.body.missingLessonCount).toBe(pack.points.length - pack.lessons.length);
  });

  it('首讲重新生成后只导出替换版，忽略作废版、后续讲解和复习题', async () => {
    const author = createHarness();
    const topicId = await author.startTopic();
    const session = (await author.call('POST', '/api/sessions/next', {})).body.session;
    const first = session.items[0];
    const original = author.db.select().from(items).where(eq(items.id, first.id)).get()!;
    author.db.update(items).set({ content: { ...(original.content as LessonContent), explanation: '这份旧讲解应被替换' } }).where(eq(items.id, first.id)).run();
    const regenerated = await author.call('POST', `/api/sessions/${session.id}/items/${first.id}/regenerate`, {});
    expect(regenerated.status).toBe(200);
    const currentId = regenerated.body.item.id;
    const current = author.db.select().from(items).where(eq(items.id, currentId)).get()!;
    author.db.update(items).set({ content: { ...(current.content as LessonContent), explanation: '有效的新首讲' } }).where(eq(items.id, currentId)).run();
    insertItem(author.db, {
      knowledgePointId: current.knowledgePointId, kind: 'lesson', form: 'explain_direct', questionForm: 'mcq', estSeconds: 120,
      content: { explanation: '后续重讲不应分享', check: MCQ },
    }, new Date(DAY1.getTime() + 1000));
    insertItem(author.db, {
      knowledgePointId: current.knowledgePointId, kind: 'review', form: 'mcq', questionForm: 'mcq', estSeconds: 60,
      content: { question: { ...MCQ, explanation: '后续复习不应分享' } },
    }, new Date(DAY1.getTime() + 2000));
    const pack = await exportTopics(author, [topicId]);
    expect(pack.lessons.filter(lesson => lesson.pointId === current.knowledgePointId)).toHaveLength(1);
    expect(pack.lessons.find(lesson => lesson.pointId === current.knowledgePointId)?.content.explanation).toBe('有效的新首讲');
    expect(JSON.stringify(pack)).not.toMatch(/旧讲解|后续重讲|后续复习/);
  });

  it('暂停主题并改变复习设置后，仍能分享已准备好的首讲', async () => {
    const author = createHarness();
    const topicId = await author.startTopic('暂停后仍可分享');
    const before = await exportTopics(author, [topicId]);
    expect(before.lessons.length).toBeGreaterThan(0);
    await author.call('PATCH', `/api/topics/${topicId}`, { status: 'paused' });
    await author.call('PUT', '/api/settings', { reviewIntensity: 'low' });
    await author.worker.runUntilIdle();
    const after = await exportTopics(author, [topicId]);
    expect(after.lessons).toEqual(before.lessons);
  });

  it('导入为同名独立主题，保留已有数据，首讲直接进入正常学习并形成自己的进度', async () => {
    const author = createHarness();
    const sourceId = await author.startTopic('同名主题');
    const sourceSession = (await author.call('POST', '/api/sessions/next', {})).body.session;
    const sourceItem = sourceSession.items.find((item: { question: { type: string } }) => item.question.type === 'mcq');
    const sourceAttempt = await author.call('POST', '/api/attempts', { sessionId: sourceSession.id, itemId: sourceItem.id, answer: { choice: MCQ.answerIndex } });
    await author.call('POST', `/api/attempts/${sourceAttempt.body.attemptId}/rating`, { selfRating: 'good' });
    const authorRecords = author.db.select().from(attempts).all();
    expect(authorRecords).toHaveLength(1);
    expect(author.db.select().from(memoryStates).where(eq(memoryStates.knowledgePointId, sourceItem.knowledgePointId)).get()?.stage).not.toBe('unlearned');
    const pack = await exportTopics(author, [sourceId]);
    pack.lessons.forEach(lesson => { lesson.content.explanation = '来自分享包的首讲'; });
    const receiver = createHarness();
    const existingId = await receiver.startTopic('同名主题');
    await receiver.call('PATCH', `/api/topics/${existingId}`, { status: 'paused' });
    const oldTopic = receiver.db.select().from(topics).where(eq(topics.id, existingId)).get();
    const oldPoints = receiver.db.select().from(knowledgePoints).where(eq(knowledgePoints.topicId, existingId)).all();
    const oldStates = receiver.db.select().from(memoryStates).orderBy(asc(memoryStates.knowledgePointId)).all();
    const callsBefore = receiver.calls.length;
    const preview = await receiver.call('POST', '/api/topic-packages/import/preview', { package: pack });
    expect(preview.status).toBe(200);
    const imported = await receiver.call('POST', '/api/topic-packages/import', { package: pack });
    expect(imported.status).toBe(201);
    const importedId = imported.body.topics[0].id;
    expect(importedId).not.toBe(sourceId);
    expect(importedId).not.toBe(existingId);
    expect(imported.body.topics[0].title).toBe('同名主题');
    expect(receiver.calls).toHaveLength(callsBefore);
    expect(receiver.db.select().from(topics).where(eq(topics.id, existingId)).get()).toEqual(oldTopic);
    expect(receiver.db.select().from(knowledgePoints).where(eq(knowledgePoints.topicId, existingId)).all()).toEqual(oldPoints);
    expect(receiver.db.select().from(memoryStates).where(inArray(memoryStates.knowledgePointId, oldPoints.map(point => point.id))).orderBy(asc(memoryStates.knowledgePointId)).all()).toEqual(oldStates);
    const importedPoints = receiver.db.select().from(knowledgePoints).where(eq(knowledgePoints.topicId, importedId)).all();
    const newStates = receiver.db.select().from(memoryStates).where(inArray(memoryStates.knowledgePointId, importedPoints.map(point => point.id))).all();
    expect(newStates).toHaveLength(pack.points.length);
    expect(newStates.every(state => state.stage === 'unlearned' && state.card === null)).toBe(true);
    expect(receiver.db.select().from(attempts).all()).toEqual([]);
    const map = (await receiver.call('GET', '/api/map')).body;
    expect(map.topics.some((topic: { id: string }) => topic.id === importedId)).toBe(true);
    expect(receiver.db.select().from(relations).where(inArray(relations.fromId, importedPoints.map(point => point.id))).all()).toHaveLength(pack.relations.length);
    const opened = await receiver.call('POST', '/api/sessions/next', {});
    expect(opened.status).toBe(200);
    expect(opened.body.session.items.length).toBeGreaterThan(0);
    const item = opened.body.session.items[0];
    expect(item.explanation).toBe('来自分享包的首讲');
    expect(receiver.calls).toHaveLength(callsBefore);
    const answered = await receiver.call('POST', '/api/attempts', { sessionId: opened.body.session.id, itemId: item.id, answer: { choice: MCQ.answerIndex } });
    expect(answered.status).toBe(201);
    if (answered.body.needsRating) await receiver.call('POST', `/api/attempts/${answered.body.attemptId}/rating`, { selfRating: 'good' });
    expect(receiver.db.select().from(attempts).all()).toHaveLength(1);
    expect(receiver.db.select().from(memoryStates).where(eq(memoryStates.knowledgePointId, item.knowledgePointId)).get()?.stage).not.toBe('unlearned');
    expect(author.db.select().from(attempts).all()).toEqual(authorRecords);
  });

  it.each(['low', 'none'] as const)('接收者复习力度为 %s 时也直接复用收到的首讲及原题', async intensity => {
    const author = createHarness();
    const topicId = await author.startTopic();
    const pack = await exportTopics(author, [topicId]);
    const lesson = pack.lessons[0]!;
    pack.points = pack.points.filter(point => point.id === lesson.pointId);
    pack.relations = [];
    pack.lessons = [{ ...lesson, form: 'explain_contrast', questionForm: 'short_answer', content: { explanation: '收到的对比首讲', check: SHORT } }];
    const receiver = createHarness();
    await receiver.call('PUT', '/api/settings', { reviewIntensity: intensity });
    expect((await receiver.call('POST', '/api/topic-packages/import', { package: pack })).status).toBe(201);
    await receiver.worker.runUntilIdle();
    expect(receiver.calls).toEqual([]);
    const session = (await receiver.call('POST', '/api/sessions/next', {})).body.session;
    expect(session.items).toHaveLength(1);
    expect(session.items[0]).toMatchObject({ explanation: '收到的对比首讲', question: { type: 'short_answer' } });
  });

  it('提前结束未作答课程后，收到的首讲仍可继续学习而不重新生成', async () => {
    const author = createHarness();
    const sourceId = await author.startTopic();
    const pack = await exportTopics(author, [sourceId]);
    const lesson = pack.lessons[0]!;
    lesson.content.explanation = '稍后继续学习的原首讲';
    pack.points = pack.points.filter(point => point.id === lesson.pointId);
    pack.relations = [];
    pack.lessons = [lesson];
    const receiver = createHarness();
    expect((await receiver.call('POST', '/api/topic-packages/import', { package: pack })).status).toBe(201);
    await receiver.worker.runUntilIdle();
    const first = (await receiver.call('POST', '/api/sessions/next', {})).body.session;
    expect(first.items[0].explanation).toBe('稍后继续学习的原首讲');
    await receiver.call('POST', `/api/sessions/${first.id}/finish`, {});
    await receiver.worker.runUntilIdle();
    expect(receiver.calls.filter(call => call === 'lesson')).toEqual([]);
    const next = (await receiver.call('POST', '/api/sessions/next', {})).body.session;
    expect(next.id).not.toBe(first.id);
    expect(next.items[0].explanation).toBe('稍后继续学习的原首讲');
  });

  it('课程配图随包携带并重写引用，导入后的图片不依赖作者服务或个人绘图提示词', async () => {
    const author = createHarness({ illustrator: createFakeIllustrator().illustrator });
    const sourceId = await author.startTopic();
    const pack = await exportTopics(author, [sourceId]);
    expect(pack.lessons.some(lesson => lesson.images.length > 0)).toBe(true);
    const receiver = createHarness();
    const imported = await receiver.call('POST', '/api/topic-packages/import', { package: pack, topicNames: { [sourceId]: '收到的类型课' } });
    expect(imported.status).toBe(201);
    expect(imported.body.topics[0].title).toBe('收到的类型课');
    const pointIds = receiver.db.select().from(knowledgePoints).all().map(point => point.id);
    const importedItems = receiver.db.select().from(items).where(inArray(items.knowledgePointId, pointIds)).all();
    expect(importedItems).toHaveLength(pack.lessons.length);
    for (const item of importedItems) {
      const refs = illustrationRefs((item.content as LessonContent).explanation);
      expect(refs.length).toBeGreaterThan(0);
      for (const id of refs) {
        expect(pack.lessons.flatMap(lesson => lesson.images.map(image => image.id))).not.toContain(id);
        const image = receiver.db.select().from(illustrations).where(eq(illustrations.id, id)).get()!;
        expect(image.itemId).toBe(item.id);
        expect(image.status).toBe('ready');
        expect(image.prompt).toBe('');
        const response = await receiver.app.request(`/api/illustrations/${id}/image`);
        expect(response.status).toBe(200);
        expect(response.headers.get('Content-Type')).toBe(image.mediaType);
        expect(Buffer.from(await response.arrayBuffer())).toEqual(image.image);
      }
    }
  });

  it('没有课程的主题也能分享，接收者按正常备课流程生成首讲', async () => {
    const author = createHarness();
    const topicId = await author.startTopic('只有知识结构', { skipPlacement: false });
    const callsBefore = author.calls.length;
    const pack = await exportTopics(author, [topicId]);
    expect(pack.points).toHaveLength(15);
    expect(pack.lessons).toHaveLength(0);
    expect(author.calls).toHaveLength(callsBefore);
    const receiver = createHarness();
    const imported = await receiver.call('POST', '/api/topic-packages/import', { package: pack });
    expect(imported.status).toBe(201);
    expect(receiver.calls).toEqual([]);
    await receiver.worker.runUntilIdle();
    expect(receiver.calls).toContain('lesson');
    expect(receiver.calls).not.toContain('knowledge_graph');
    expect((await receiver.call('POST', '/api/sessions/next', {})).body.session.items.length).toBeGreaterThan(0);
  });

  it('配图未完成时说明原因，避免导出缺图课程', async () => {
    const author = createHarness({ illustrator: createFakeIllustrator().illustrator });
    const topicId = await author.startTopic();
    const image = author.db.select().from(illustrations).get()!;
    author.db.update(illustrations).set({ status: 'pending', image: null }).where(eq(illustrations.id, image.id)).run();
    const result = await author.call('POST', '/api/topic-packages/export', { topicIds: [topicId] });
    expect(result.status).toBe(409);
    expect(result.body.error).toContain('配图');
  });

  it('损坏版本、重复知识点、缺失图片和循环关系在写入前被拒绝', async () => {
    const author = createHarness();
    const sourceId = await author.startTopic();
    const pack = await exportTopics(author, [sourceId]);
    const receiver = createHarness();
    await receiver.startTopic('已有主题');
    const before = rowCounts(receiver);
    const invalid: unknown[] = [
      { ...pack, version: 999 },
      { ...pack, points: [...pack.points, pack.points[0]] },
      { ...pack, points: pack.points.map((point, index) => index === 0 ? { ...point, topicId: 'missing' } : point) },
      { ...pack, relations: [...pack.relations, { fromId: pack.points[0]!.id, toId: pack.points[1]!.id, type: 'prerequisite' }, { fromId: pack.points[1]!.id, toId: pack.points[0]!.id, type: 'prerequisite' }] },
      { ...pack, domains: [{ id: 'loop-a', name: '甲', parentId: 'loop-b' }, { id: 'loop-b', name: '乙', parentId: 'loop-a' }], points: pack.points.map(point => ({ ...point, domainId: 'loop-a' })) },
      { ...pack, domains: Array.from({ length: 6 }, (_, index) => ({ id: `depth-${index}`, name: `领域 ${index}`, parentId: index === 0 ? null : `depth-${index - 1}` })), points: pack.points.map(point => ({ ...point, domainId: 'depth-5' })) },
      { ...pack, lessons: pack.lessons.map((lesson, index) => index === 0 ? { ...lesson, content: { ...lesson.content, explanation: '![缺失图片](illustration:missing)' } } : lesson) },
      { ...pack, lessons: pack.lessons.map((lesson, index) => index === 0 ? { ...lesson, content: { ...lesson.content, explanation: '![远程图片](https://example.com/private.png)' } } : lesson) },
      { ...pack, lessons: pack.lessons.map((lesson, index) => index === 0 ? { ...lesson, content: { ...lesson.content, check: { ...MCQ, answerIndex: 99 } } } : lesson) },
    ];
    for (const candidate of invalid) {
      const result = await receiver.call('POST', '/api/topic-packages/import', { package: candidate });
      expect(result.status).toBe(400);
      expect(rowCounts(receiver)).toEqual(before);
    }
  });

  it('伪装成图片的内容与未知改名目标被拒绝', async () => {
    const author = createHarness({ illustrator: createFakeIllustrator().illustrator });
    const topicId = await author.startTopic();
    const pack = await exportTopics(author, [topicId]);
    const receiver = createHarness();
    const broken = structuredClone(pack);
    broken.lessons[0]!.images[0]!.dataUrl = `data:image/png;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`;
    expect((await receiver.call('POST', '/api/topic-packages/import', { package: broken })).status).toBe(400);
    expect((await receiver.call('POST', '/api/topic-packages/import', { package: pack, topicNames: { missing: '错误改名' } })).status).toBe(400);
    expect(receiver.db.select().from(topics).all()).toEqual([]);
  });

  it('写入课程中途失败时回滚全部导入内容', async () => {
    const author = createHarness();
    const topicId = await author.startTopic();
    const pack = await exportTopics(author, [topicId]);
    const receiver = createHarness();
    await receiver.startTopic('已有内容');
    const before = rowCounts(receiver);
    receiver.db.run(sql`CREATE TEMP TRIGGER reject_shared_lesson BEFORE INSERT ON items BEGIN SELECT RAISE(ABORT, '模拟写入失败'); END`);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await receiver.call('POST', '/api/topic-packages/import', { package: pack })).status).toBe(500);
      expect(rowCounts(receiver)).toEqual(before);
    } finally {
      receiver.db.run(sql`DROP TRIGGER reject_shared_lesson`);
      log.mockRestore();
    }
  });
});
