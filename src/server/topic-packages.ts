import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { illustrationPrompt } from '../ai/illustration-style';
import { MAX_DOMAIN_DEPTH } from '../domain/classification';
import { enqueue } from '../jobs/queue';
import type { Settings } from '../settings';
import { illustrationRefs, replaceIllustrationRefs, type LessonContent } from '../shared/content';
import {
  MAX_TOPIC_PACKAGE_BYTES, TOPIC_PACKAGE_FORMAT, TOPIC_PACKAGE_VERSION,
  TopicPackageImportSchema, TopicPackageSchema, TopicPackageSelectionSchema,
  type PackageLesson, type TopicPackage, type TopicPackagePreview,
} from '../shared/topic-package';
import type { Db } from '../store/db';
import { domains, illustrations, items, knowledgePoints, memoryStates, relations, topics } from '../store/schema';
import { LearningError } from './views';

/** 按主题分享知识结构与有效首讲，导入后建立独立的学习进度。 */
export function createTopicPackages({ db, settings }: { db: Db; settings: () => Settings }) {
  function buildPackage(topicIds: string[], now: Date): TopicPackage {
    const selected = [...new Set(TopicPackageSelectionSchema.parse({ topicIds }).topicIds)];
    const chosen = db.select().from(topics).where(inArray(topics.id, selected)).orderBy(asc(topics.createdAt), asc(topics.id)).all();
    if (chosen.length !== selected.length) throw new LearningError('所选学习主题已不存在，请重新选择', 404);
    if (chosen.some(topic => topic.graphStatus !== 'ready')) throw new LearningError('请等待所选主题的知识点准备完成后再导出', 409);
    const points = db.select().from(knowledgePoints).where(inArray(knowledgePoints.topicId, selected))
      .orderBy(asc(knowledgePoints.position), asc(knowledgePoints.id)).all();
    if (points.length === 0) throw new LearningError('所选主题没有可导出的知识点', 400);
    const pointIds = points.map(point => point.id);
    const pointSet = new Set(pointIds);
    const pointRelations = db.select().from(relations).where(inArray(relations.fromId, pointIds)).all()
      .filter(relation => pointSet.has(relation.toId));

    const allDomains = new Map(db.select().from(domains).all().map(domain => [domain.id, domain]));
    const selectedDomains = new Set<string>();
    for (const point of points) {
      let domainId = point.domainId;
      const ancestry = new Set<string>();
      while (domainId !== null) {
        if (ancestry.has(domainId)) throw new LearningError('主题的领域层级存在循环，暂时无法导出', 409);
        const domain = allDomains.get(domainId);
        if (!domain) throw new LearningError('主题的领域归类不完整，暂时无法导出', 409);
        ancestry.add(domainId);
        selectedDomains.add(domainId);
        domainId = domain.parentId;
      }
    }

    const candidates = db.select().from(items)
      .where(and(inArray(items.knowledgePointId, pointIds), eq(items.kind, 'lesson')))
      .orderBy(asc(items.createdAt), sql`items.rowid`).all();
    const itemById = new Map(candidates.map(item => [item.id, item]));
    const lessons: unknown[] = [];
    for (const point of points) {
      // 候选调度失效不代表讲解失效；已登记的首讲由重新生成、申诉等业务显式维护。
      const first = point.firstLessonId ? itemById.get(point.firstLessonId) : candidates.find(item => item.knowledgePointId === point.id && item.status !== 'void');
      if (point.firstLessonId && (!first || first.knowledgePointId !== point.id)) {
        throw new LearningError(`“${point.title}”的首讲已不可用，请重新生成后再导出`, 409);
      }
      if (!first) continue;
      let content = first.content as LessonContent;
      // 与课堂展示一致：旧题目未记录附加材料时按无材料处理，仍校验题干是否确实需要材料。
      if ((content.check.type === 'mcq' || content.check.type === 'short_answer') && content.check.material === undefined) {
        content = { ...content, check: { ...content.check, material: null } };
      }
      const refs = new Set(contentStrings(content).flatMap(illustrationRefs));
      const images: PackageLesson['images'] = [];
      for (const id of refs) {
        const image = db.select().from(illustrations).where(eq(illustrations.id, id)).get();
        if (image && image.itemId !== first.id) {
          throw new LearningError(`“${point.title}”引用了其他课程的配图，请重新生成课程后再导出`, 409);
        }
        if (!image || image.status !== 'ready' || !image.image?.length || !image.mediaType) {
          images.push({ id, dataUrl: null });
          continue;
        }
        images.push({ id, dataUrl: `data:${image.mediaType};base64,${image.image.toString('base64')}` });
      }
      lessons.push({ pointId: point.id, form: first.form, questionForm: first.questionForm, estSeconds: first.estSeconds, content, images });
    }

    return readPackage({
      format: TOPIC_PACKAGE_FORMAT,
      version: TOPIC_PACKAGE_VERSION,
      exportedAt: now.toISOString(),
      topics: chosen.map(topic => ({ id: topic.id, title: topic.title, goal: topic.learningBrief?.goal ?? null, scope: topic.learningBrief?.scope ?? [] })),
      points: points.map(point => ({ id: point.id, topicId: point.topicId, title: point.title, summary: point.summary, position: point.position, domainId: point.domainId })),
      domains: [...selectedDomains].map(id => {
        const domain = allDomains.get(id)!;
        return { id: domain.id, name: domain.name, parentId: domain.parentId };
      }),
      relations: pointRelations.map(relation => ({ fromId: relation.fromId, toId: relation.toId, type: relation.type })),
      lessons,
    });
  }

  function previewExport(topicIds: string[]): TopicPackagePreview {
    return previewOf(buildPackage(topicIds, new Date()));
  }

  function exportPackage(topicIds: string[], now: Date) {
    const topicPackage = buildPackage(topicIds, now);
    return { filename: `微课堂学习包-${now.toISOString().slice(0, 10)}.weiketang.json`, package: topicPackage };
  }

  function previewImport(input: unknown): TopicPackagePreview {
    return previewOf(readPackage(input));
  }

  function importPackage(input: unknown, topicNames: Record<string, string> = {}, now: Date) {
    const parsedInput = TopicPackageImportSchema.parse({ package: input, topicNames });
    const topicPackage = readPackage(parsedInput.package);
    const names = parsedInput.topicNames ?? {};
    const knownTopicIds = new Set(topicPackage.topics.map(topic => topic.id));
    if (Object.keys(names).some(id => !knownTopicIds.has(id))) throw new LearningError('改名的主题不在学习包中', 400);
    const topicIdOf = new Map(topicPackage.topics.map(topic => [topic.id, randomUUID()]));
    const pointIdOf = new Map(topicPackage.points.map(point => [point.id, randomUUID()]));
    const pointById = new Map(topicPackage.points.map(point => [point.id, point]));
    const domainIdOf = new Map(topicPackage.domains.map(domain => [domain.id, randomUUID()]));
    const figureGuidance = settings().contentGuidance.figureGuidance;

    return db.transaction(tx => {
      for (const domain of topicPackage.domains) {
        tx.insert(domains).values({
          id: domainIdOf.get(domain.id)!, parentId: domain.parentId === null ? null : domainIdOf.get(domain.parentId)!,
          name: domain.name, candidates: [domain.name], createdAt: now,
        }).run();
      }
      const importedTopics = topicPackage.topics.map(topic => {
        const id = topicIdOf.get(topic.id)!;
        const title = Object.hasOwn(names, topic.id) ? names[topic.id]! : topic.title;
        tx.insert(topics).values({
          id, title, graphStatus: 'ready', placementStatus: 'skipped', createdAt: now,
          learningBrief: topic.goal ? { goal: topic.goal, scope: topic.scope, background: '' } : null,
        }).run();
        return { id, title };
      });
      for (const point of topicPackage.points) {
        const id = pointIdOf.get(point.id)!;
        tx.insert(knowledgePoints).values({
          id, topicId: topicIdOf.get(point.topicId)!, title: point.title, summary: point.summary, position: point.position,
          domainId: point.domainId === null ? null : domainIdOf.get(point.domainId)!, domainLocked: point.domainId !== null,
        }).run();
        tx.insert(memoryStates).values({ knowledgePointId: id, stage: 'unlearned', updatedAt: now }).run();
      }
      for (const relation of topicPackage.relations) {
        tx.insert(relations).values({ fromId: pointIdOf.get(relation.fromId)!, toId: pointIdOf.get(relation.toId)!, type: relation.type }).run();
      }
      for (const lesson of topicPackage.lessons) {
        const id = randomUUID();
        const pointId = pointIdOf.get(lesson.pointId)!;
        const imageIdOf = new Map(lesson.images.map(image => [image.id, randomUUID()]));
        const content = mapContentStrings(lesson.content, text => replaceIllustrationRefs(text, key => imageIdOf.get(key))) as LessonContent;
        tx.insert(items).values({
          id, knowledgePointId: pointId, kind: 'lesson', form: lesson.form, questionForm: lesson.questionForm,
          estSeconds: lesson.estSeconds, content, status: 'pooled', imported: true, createdAt: now,
        }).run();
        tx.update(knowledgePoints).set({ firstLessonId: id }).where(eq(knowledgePoints.id, pointId)).run();
        for (const image of lesson.images) {
          const imageId = imageIdOf.get(image.id)!;
          if (image.dataUrl === null) {
            // 只用包内课程和接收者的配图偏好补图，不带走作者的私人绘图提示词。
            const prompt = illustrationPrompt({ key: imageId, prompt: [
              `知识点：${pointById.get(lesson.pointId)!.title}`,
              `请为下面课程中 illustration:${imageId} 对应的位置补画一张教学配图，以该位置的图片说明为主题。`,
              '结合课程中的概念、条件和示例组织画面；其他图片仅作上下文，不要合并重画。',
              JSON.stringify(content),
            ].join('\n\n') }, figureGuidance);
            tx.insert(illustrations).values({ id: imageId, itemId: id, prompt, status: 'failed', createdAt: now }).run();
            continue;
          }
          const separator = image.dataUrl.indexOf(',');
          const mediaType = image.dataUrl.slice(5, image.dataUrl.indexOf(';'));
          tx.insert(illustrations).values({
            id: imageId, itemId: id, prompt: '', status: 'ready', mediaType,
            image: Buffer.from(image.dataUrl.slice(separator + 1), 'base64'), createdAt: now,
          }).run();
        }
      }
      enqueue(tx, 'fill_pool', { now: now.toISOString() }, now, { dedupe: true });
      return { topics: importedTopics };
    });
  }

  return { previewExport, exportPackage, previewImport, importPackage };
}

/** 在写入前完整核对学习包，坏文件不会留下半份主题。 */
function readPackage(input: unknown): TopicPackage {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(input);
  } catch {
    throw new LearningError('学习包不是有效的 JSON 文件', 400);
  }
  if (!serialized) throw new LearningError('请选择有效的学习包文件', 400);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_TOPIC_PACKAGE_BYTES) throw new LearningError('学习包不能超过 64 MB，请分批导出主题', 413);
  const parsed = TopicPackageSchema.safeParse(input);
  if (!parsed.success) {
    const detail = parsed.error.issues.find(issue => issue.code === 'custom')?.message;
    throw new LearningError(detail ? `学习包内容无效：${detail}` : '学习包内容不完整或版本不受支持，请使用微课堂重新导出', 400);
  }
  const topicPackage = parsed.data;
  const topicIds = uniqueIds(topicPackage.topics, '主题');
  const pointIds = uniqueIds(topicPackage.points, '知识点');
  const domainIds = uniqueIds(topicPackage.domains, '领域');
  const lessonPointIds = new Set<string>();
  const imageIds = new Set<string>();

  for (const topic of topicPackage.topics) {
    if (!topicPackage.points.some(point => point.topicId === topic.id)) throw new LearningError('学习包中有缺少知识点的主题', 400);
    if (topic.goal !== null && topic.scope.length === 0) throw new LearningError('学习目标缺少对应的学习范围', 400);
  }
  for (const point of topicPackage.points) {
    if (!topicIds.has(point.topicId) || (point.domainId !== null && !domainIds.has(point.domainId))) throw new LearningError('知识点引用了学习包中不存在的主题或领域', 400);
  }
  for (const domain of topicPackage.domains) {
    if (domain.parentId !== null && !domainIds.has(domain.parentId)) throw new LearningError('学习包中的领域层级不完整', 400);
  }
  rejectCycles(topicPackage.domains.map(domain => ({ fromId: domain.id, toId: domain.parentId })).filter((edge): edge is { fromId: string; toId: string } => edge.toId !== null), '领域层级');
  const domainById = new Map(topicPackage.domains.map(domain => [domain.id, domain]));
  for (const domain of topicPackage.domains) {
    let current: typeof domain | undefined = domain;
    let depth = 0;
    while (current) {
      depth++;
      if (depth > MAX_DOMAIN_DEPTH) throw new LearningError(`学习包中的领域树最多 ${MAX_DOMAIN_DEPTH} 层`, 400);
      current = current.parentId === null ? undefined : domainById.get(current.parentId);
    }
  }
  const relationKeys = new Set<string>();
  for (const relation of topicPackage.relations) {
    if (!pointIds.has(relation.fromId) || !pointIds.has(relation.toId) || relation.fromId === relation.toId) throw new LearningError('知识关系引用了不存在的知识点或指向自身', 400);
    const pair = relation.type === 'confusable' ? [relation.fromId, relation.toId].sort() : [relation.fromId, relation.toId];
    const key = JSON.stringify([relation.type, ...pair]);
    if (relationKeys.has(key)) throw new LearningError('学习包中存在重复的知识关系', 400);
    relationKeys.add(key);
  }
  rejectCycles(topicPackage.relations.filter(relation => relation.type === 'prerequisite'), '前置关系');
  rejectCycles(topicPackage.relations.filter(relation => relation.type === 'composition'), '组成关系');
  for (const lesson of topicPackage.lessons) {
    if (!pointIds.has(lesson.pointId) || lessonPointIds.has(lesson.pointId)) throw new LearningError('课程引用了不存在或重复的知识点', 400);
    lessonPointIds.add(lesson.pointId);
    const ownImages = uniqueIds(lesson.images, '课程图片');
    for (const image of lesson.images) {
      if (imageIds.has(image.id)) throw new LearningError('学习包中的图片标识重复', 400);
      imageIds.add(image.id);
    }
    const texts = contentStrings(lesson.content);
    const refs = new Set(texts.flatMap(illustrationRefs));
    if ([...refs].some(id => !ownImages.has(id)) || [...ownImages].some(id => !refs.has(id))) throw new LearningError('课程引用的图片缺失，或图片未关联到对应课程', 400);
    for (const text of texts) rejectExternalImages(text);
  }
  return topicPackage;
}

function previewOf(topicPackage: TopicPackage): TopicPackagePreview {
  const hasLesson = new Set(topicPackage.lessons.map(lesson => lesson.pointId));
  return {
    topics: topicPackage.topics.map(topic => {
      const points = topicPackage.points.filter(point => point.topicId === topic.id);
      return { id: topic.id, title: topic.title, pointCount: points.length, lessonCount: points.filter(point => hasLesson.has(point.id)).length };
    }),
    pointCount: topicPackage.points.length,
    lessonCount: topicPackage.lessons.length,
    missingLessonCount: topicPackage.points.length - topicPackage.lessons.length,
    domainCount: topicPackage.domains.length,
    imageCount: topicPackage.lessons.reduce((count, lesson) => count + lesson.images.filter(image => image.dataUrl !== null).length, 0),
    missingImageCount: topicPackage.lessons.reduce((count, lesson) => count + lesson.images.filter(image => image.dataUrl === null).length, 0),
  };
}

function uniqueIds(rows: { id: string }[], name: string): Set<string> {
  const ids = new Set(rows.map(row => row.id));
  if (ids.size !== rows.length) throw new LearningError(`学习包中的${name}标识重复`, 400);
  return ids;
}

/** 逐层移除无前置节点，避免深层或恶意循环结构造成递归溢出。 */
function rejectCycles(edges: { fromId: string; toId: string }[], name: string): void {
  const incoming = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const edge of edges) {
    incoming.set(edge.fromId, incoming.get(edge.fromId) ?? 0);
    incoming.set(edge.toId, (incoming.get(edge.toId) ?? 0) + 1);
    const next = outgoing.get(edge.fromId) ?? [];
    next.push(edge.toId);
    outgoing.set(edge.fromId, next);
  }
  const ready = [...incoming].filter(([, count]) => count === 0).map(([id]) => id);
  for (let index = 0; index < ready.length; index++) {
    for (const next of outgoing.get(ready[index]!) ?? []) {
      const count = incoming.get(next)! - 1;
      incoming.set(next, count);
      if (count === 0) ready.push(next);
    }
  }
  if (ready.length !== incoming.size) throw new LearningError(`学习包中的${name}存在循环`, 400);
}

/** 课程的解释、步骤、预测和题目均可能含图片，统一保留并重写引用。 */
function mapContentStrings(value: unknown, transform: (text: string) => string): unknown {
  if (typeof value === 'string') return transform(value);
  if (Array.isArray(value)) return value.map(item => mapContentStrings(item, transform));
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapContentStrings(item, transform)]));
  return value;
}

function contentStrings(value: unknown): string[] {
  const strings: string[] = [];
  mapContentStrings(value, text => { strings.push(text); return text; });
  return strings;
}

/** 分享课程只加载包内配图；代码示例里的图片写法仍作为代码保留。 */
function rejectExternalImages(text: string): void {
  const markdown = text.replace(/```[\s\S]*?```|`[^`\n]*`/g, '');
  for (const match of markdown.matchAll(/!\[[^\]]*\]\(\s*([^)]*)\)/g)) {
    if (!/^illustration:[\w-]+$/.test(match[1]!.trim())) throw new LearningError('课程图片必须包含在学习包中，不能使用外部地址或文件路径', 400);
  }
  if (/!\[[^\]]*\]\s*\[[^\]]*\]/.test(markdown)) throw new LearningError('课程图片必须使用学习包内的配图引用', 400);
}
