import { asc, eq, inArray, sql } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { illustrationRefs, type LessonContent } from '../../src/shared/content';
import type { TopicPackage, TopicPackagePreview } from '../../src/shared/topic-package';
import { insertItem } from '../../src/store/repo';
import { attempts, domains, illustrations, items, jobs, knowledgePoints, memoryStates, relations, topics } from '../../src/store/schema';
import { createFakeIllustrator, FAKE_PNG, MCQ, SHORT } from '../fixtures/fake-model';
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

  it.each([MCQ, SHORT])('旧版 $type 题目未记录附加材料时，仍能导出和导入原题', async question => {
    const author = createHarness();
    const topicId = await author.startTopic();
    const original = author.db.select().from(items).where(eq(items.kind, 'lesson')).get()!;
    author.db.update(items).set({ questionForm: question.type, content: { ...(original.content as LessonContent), check: question } })
      .where(eq(items.id, original.id)).run();
    author.db.update(items).set({ content: sql`json_remove(${items.content}, '$.check.material')` }).where(eq(items.id, original.id)).run();
    const stored = author.db.select().from(items).where(eq(items.id, original.id)).get()!;

    const pack = await exportTopics(author, [topicId]);
    expect(pack.lessons.find(lesson => lesson.pointId === original.knowledgePointId)?.content.check).toEqual(question);
    expect(author.db.select().from(items).where(eq(items.id, original.id)).get()).toEqual(stored);
    const receiver = createHarness();
    expect((await receiver.call('POST', '/api/topic-packages/import', { package: pack })).status).toBe(201);

    const needsMaterial = question.type === 'mcq'
      ? { ...question, stem: '下面代码执行后输出什么？' }
      : { ...question, prompt: '解释下面代码为什么报错？' };
    author.db.update(items).set({ content: { ...(original.content as LessonContent), check: needsMaterial } })
      .where(eq(items.id, original.id)).run();
    author.db.update(items).set({ content: sql`json_remove(${items.content}, '$.check.material')` }).where(eq(items.id, original.id)).run();
    const invalid = await author.call('POST', '/api/topic-packages/export', { topicIds: [topicId] });
    expect(invalid.status).toBe(400);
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

  it.each(['high', 'low', 'none'] as const)('复习力度为 %s 时，明确关闭的导入题型换成选择题，讲解、配图和原记录保留', async intensity => {
    const author = createHarness();
    const topicId = await author.startTopic();
    const pack = await exportTopics(author, [topicId]);
    const lesson = pack.lessons[0]!;
    pack.points = pack.points.filter(point => point.id === lesson.pointId);
    pack.relations = [];
    pack.lessons = [{
      ...lesson, questionForm: 'short_answer',
      content: { explanation: '收到的原讲解\n\n![示意图](illustration:original-image)', check: SHORT },
      images: [{ id: 'original-image', dataUrl: `data:image/png;base64,${Buffer.from(FAKE_PNG).toString('base64')}` }],
    }];
    const receiver = createHarness();
    expect((await receiver.call('PUT', '/api/settings', { reviewIntensity: intensity, blockedForms: ['short_answer'] })).status).toBe(200);
    const imported = await receiver.call('POST', '/api/topic-packages/import', { package: pack });
    expect(imported.status).toBe(201);
    const original = receiver.db.select().from(items).get()!;
    await receiver.worker.runUntilIdle();
    const session = (await receiver.call('POST', '/api/sessions/next')).body.session;
    expect(session.items).toHaveLength(1);
    const replacement = session.items[0];
    expect(replacement.id).not.toBe(original.id);
    expect(replacement.explanation).toBe((original.content as LessonContent).explanation);
    expect(replacement.question.type).toBe('mcq');
    expect(receiver.db.select().from(items).where(eq(items.id, original.id)).get()?.content).toEqual(original.content);
    expect(receiver.calls).toEqual(['review']);
    const image = receiver.db.select().from(illustrations).get()!;
    expect(image.itemId).toBe(replacement.id);
    expect(image.image).toEqual(Buffer.from(FAKE_PNG));
    const shared = await exportTopics(receiver, [imported.body.topics[0].id]);
    expect(shared.lessons[0]!.content.explanation).toBe(replacement.explanation);
    expect(shared.lessons[0]!.questionForm).toBe('mcq');
    expect(shared.lessons[0]!.images[0]!.dataUrl).toBe(pack.lessons[0]!.images[0]!.dataUrl);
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

  it('导入小题替换失败时保留原课程，恢复生成后可重试，不能偷偷沿用已关闭题型', async () => {
    const author = createHarness();
    const topicId = await author.startTopic();
    const pack = await exportTopics(author, [topicId]);
    const lesson = pack.lessons[0]!;
    pack.points = pack.points.filter(point => point.id === lesson.pointId);
    pack.relations = [];
    pack.lessons = [{ ...lesson, questionForm: 'short_answer', content: { explanation: '收到的原讲解', check: SHORT } }];
    const options = { invalid: ['review'] };
    const receiver = createHarness(options);
    expect((await receiver.call('PUT', '/api/settings', { blockedForms: ['short_answer'] })).status).toBe(200);
    expect((await receiver.call('POST', '/api/topic-packages/import', { package: pack })).status).toBe(201);
    const before = receiver.db.select().from(items).all();
    const states = receiver.db.select().from(memoryStates).all();
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await receiver.worker.runUntilIdle();
    } finally {
      warning.mockRestore();
    }
    expect(receiver.db.select().from(items).all()).toEqual(before);
    expect(receiver.db.select().from(memoryStates).all()).toEqual(states);
    expect((await receiver.call('POST', '/api/sessions/next')).body.session).toBeNull();
    options.invalid = [];
    const session = (await receiver.call('POST', '/api/sessions/next', { fresh: true })).body.session;
    expect(session.items).toHaveLength(1);
    expect(session.items[0]).toMatchObject({ explanation: '收到的原讲解', question: { type: 'mcq' } });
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

  it('所选主题有配图失败时仍可查看导出概况', async () => {
    const author = createHarness({ illustrator: createFakeIllustrator().illustrator });
    const topicId = await author.startTopic('Claude Skill 创建、测试与发布');
    const image = author.db.select().from(illustrations).get()!;
    author.db.update(illustrations).set({ status: 'failed', image: null, mediaType: null }).where(eq(illustrations.id, image.id)).run();

    const result = await author.call('POST', '/api/topic-packages/export/preview', { topicIds: [topicId] });

    expect(result.status).toBe(200);
    expect(result.body.topics).toEqual([
      expect.objectContaining({ id: topicId, title: 'Claude Skill 创建、测试与发布', pointCount: 15 }),
    ]);
  });

  it.each(['pending', 'failed', 'empty', 'missing'] as const)('配图为 %s 时保留课程和明确占位，导出不触发绘图或修改原数据', async state => {
    const drawer = createFakeIllustrator();
    const author = createHarness({ illustrator: drawer.illustrator });
    const topicId = await author.startTopic();
    const original = await exportTopics(author, [topicId]);
    const image = author.db.select().from(illustrations).get()!;
    author.db.update(illustrations).set({ prompt: '不应分享的作者私人绘图提示词' }).where(eq(illustrations.id, image.id)).run();
    if (state === 'missing') {
      author.db.delete(illustrations).where(eq(illustrations.id, image.id)).run();
    } else {
      author.db.update(illustrations).set({ status: state === 'empty' ? 'ready' : state, image: null, mediaType: null })
        .where(eq(illustrations.id, image.id)).run();
    }
    const imagesBefore = author.db.select().from(illustrations).all();
    const jobsBefore = author.db.select().from(jobs).all();
    const callsBefore = [...author.calls];
    const promptsBefore = [...drawer.prompts];

    const preview = await author.call('POST', '/api/topic-packages/export/preview', { topicIds: [topicId] });
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ lessonCount: original.lessons.length, missingImageCount: 1 });
    expect(preview.body.imageCount).toBe(original.lessons.reduce((count, lesson) => count + lesson.images.length, 0) - 1);
    const pack = await exportTopics(author, [topicId]);
    expect(pack.lessons).toEqual(original.lessons.map(lesson => ({
      ...lesson, images: lesson.images.map(entry => entry.id === image.id ? { ...entry, dataUrl: null } : entry),
    })));
    expect(JSON.stringify(pack)).not.toContain('不应分享的作者私人绘图提示词');
    expect(author.db.select().from(illustrations).all()).toEqual(imagesBefore);
    expect(author.db.select().from(jobs).all()).toEqual(jobsBefore);
    expect(author.calls).toEqual(callsBefore);
    expect(drawer.prompts).toEqual(promptsBefore);
  });

  it('缺图占位随课程导入，可用接收者的图像模型单独补图后再次导出', async () => {
    const author = createHarness({ illustrator: createFakeIllustrator().illustrator });
    const topicId = await author.startTopic();
    const pack = await exportTopics(author, [topicId]);
    const lesson = pack.lessons[0]!;
    const originalImage = lesson.images[0]!;
    lesson.images = [{ id: originalImage.id, dataUrl: null }, { ...originalImage, id: 'available-image' }];
    lesson.questionForm = 'mcq';
    lesson.content.check = { ...MCQ, explanation: '原题解析与已有配图\n\n![现有配图](illustration:available-image)' };
    pack.points = pack.points.filter(point => point.id === lesson.pointId);
    pack.relations = [];
    pack.lessons = [lesson];
    const drawer = createFakeIllustrator();
    const receiver = createHarness({ illustrator: drawer.illustrator });

    const preview = await receiver.call('POST', '/api/topic-packages/import/preview', { package: pack });
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ lessonCount: 1, missingLessonCount: 0, imageCount: 1, missingImageCount: 1 });
    const imported = await receiver.call('POST', '/api/topic-packages/import', { package: pack });
    expect(imported.status).toBe(201);
    const importedLesson = receiver.db.select().from(items).get()!;
    const missing = receiver.db.select().from(illustrations).where(eq(illustrations.status, 'failed')).get()!;
    const ready = receiver.db.select().from(illustrations).where(eq(illustrations.status, 'ready')).get()!;
    expect(missing).toMatchObject({ itemId: importedLesson.id, image: null, mediaType: null });
    expect(missing.id).not.toBe(originalImage.id);
    expect(missing.prompt).toContain(pack.points[0]!.title);
    expect(missing.prompt).toContain(`illustration:${missing.id}`);
    expect(missing.prompt).toContain('原题解析与已有配图');
    expect(ready).toMatchObject({ itemId: importedLesson.id, image: Buffer.from(FAKE_PNG), prompt: '' });
    expect((importedLesson.content as LessonContent).explanation).toContain(`illustration:${missing.id}`);
    expect((importedLesson.content as LessonContent).check).toMatchObject({ explanation: `原题解析与已有配图\n\n![现有配图](illustration:${ready.id})` });
    expect(receiver.db.select().from(jobs).where(eq(jobs.type, 'generate_illustration')).all()).toEqual([]);
    expect(drawer.prompts).toEqual([]);
    const again = await exportTopics(receiver, [imported.body.topics[0].id]);
    expect(again.lessons[0]!.images.filter(image => image.dataUrl === null)).toHaveLength(1);

    expect((await receiver.app.request(`/api/illustrations/${missing.id}/image`)).status).toBe(404);
    expect(await receiver.call('POST', `/api/illustrations/${missing.id}/retry`)).toEqual({ status: 200, body: { status: 'pending' } });
    await receiver.worker.runUntilIdle();
    expect(drawer.prompts).toEqual([missing.prompt]);
    expect((await receiver.call('GET', `/api/illustrations/${missing.id}`)).body).toEqual({ status: 'ready' });
    expect(new Uint8Array(await (await receiver.app.request(`/api/illustrations/${missing.id}/image`)).arrayBuffer())).toEqual(FAKE_PNG);
    expect(receiver.db.select().from(items).where(eq(items.id, importedLesson.id)).get()?.content).toEqual(importedLesson.content);
    const completed = await exportTopics(receiver, [imported.body.topics[0].id]);
    expect(completed.lessons[0]!.images).toHaveLength(2);
    expect(completed.lessons[0]!.images.every(image => image.dataUrl !== null)).toBe(true);
    const session = (await receiver.call('POST', '/api/sessions/next', {})).body.session;
    expect(session.items[0].id).toBe(importedLesson.id);
    expect(receiver.calls).toEqual([]);
  });

  it('未选主题的缺图不影响导出，跨课程引用图片仍被拒绝', async () => {
    const author = createHarness({ illustrator: createFakeIllustrator().illustrator });
    const otherTopic = await author.startTopic('未选择的主题');
    const otherImage = author.db.select().from(illustrations).get()!;
    author.db.update(illustrations).set({ status: 'failed', image: null }).where(eq(illustrations.id, otherImage.id)).run();
    const topicId = await author.startTopic('只导出这个主题');
    const pack = await exportTopics(author, [topicId]);
    expect(pack.topics.map(topic => topic.id)).toEqual([topicId]);
    expect(pack.topics.map(topic => topic.id)).not.toContain(otherTopic);
    expect(pack.lessons.flatMap(lesson => lesson.images).every(image => image.dataUrl !== null)).toBe(true);
    const point = author.db.select().from(knowledgePoints).where(eq(knowledgePoints.id, pack.lessons[0]!.pointId)).get()!;
    author.db.update(items).set({ content: { ...pack.lessons[0]!.content, explanation: `![其他课程的配图](illustration:${otherImage.id})` } })
      .where(eq(items.id, point.firstLessonId!)).run();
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
      { ...pack, lessons: pack.lessons.map((lesson, index) => index === 0 ? { ...lesson, content: { ...lesson.content, explanation: '![未声明的占位](illustration:missing)' }, images: [{ id: 'missing' }] } : lesson) },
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
