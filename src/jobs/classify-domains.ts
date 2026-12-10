import { randomUUID } from 'node:crypto';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { AiOutputError, type StructuredModel } from '../ai/gateway';
import { classifyDomains } from '../ai/generators';
import { planClassification } from '../domain/classification';
import type { Db, Executor } from '../store/db';
import { describeLogError } from '../logging';
import type { LogWriter } from '../shared/logging';
import { loadPoints } from '../store/repo';
import { domains, existingKnowledge, knowledgePoints, topics } from '../store/schema';
import { enqueue } from './queue';

/** 每次请求最多归类多少项：太多时模型容易漏项 */
export const CLASSIFY_BATCH = 40;

/** 有新内容需要归类时调用。短时间内的多次请求合并成一个任务 */
export function requestClassification(db: Executor, now: Date): void {
  enqueue(db, 'classify_domains', {}, now, { dedupe: true });
}

interface Pending {
  kind: 'point' | 'existing';
  id: string;
  title: string;
  summary: string | null;
  topicTitle: string | null;
}

/** 还没有领域的知识点和已有知识：知识点按主题和学习顺序，已有知识按加入时间，让同一主题的内容在同一批 */
export function pendingClassification(db: Executor): Pending[] {
  const topicOrder = new Map(db.select({ id: topics.id }).from(topics).orderBy(asc(topics.createdAt)).all().map((t, i) => [t.id, i]));
  const titles = new Map(db.select({ id: topics.id, title: topics.title }).from(topics).all().map((t) => [t.id, t.title]));
  const points = loadPoints(db)
    .filter((p) => p.domainId === null)
    .sort((a, b) => (topicOrder.get(a.topicId) ?? 0) - (topicOrder.get(b.topicId) ?? 0) || a.position - b.position)
    .map((p): Pending => ({ kind: 'point', id: p.id, title: p.title, summary: p.summary, topicTitle: p.topicTitle }));
  const known = db
    .select()
    .from(existingKnowledge)
    .where(isNull(existingKnowledge.domainId))
    .orderBy(asc(existingKnowledge.createdAt))
    .all()
    .map((k): Pending => ({ kind: 'existing', id: k.id, title: k.text, summary: null, topicTitle: k.topicId ? (titles.get(k.topicId) ?? null) : null }));
  return [...points, ...known];
}

/**
 * 把所有还没有领域的内容分批归类。每批都带上最新的领域树，后一批能复用前一批新建的领域。
 * 模型始终给不出合法结果的一批留在“未归类”，下次触发时再试；网络等错误抛出，交给任务队列重试。
 */
export async function classifyPending(deps: { db: Db; model: StructuredModel; clock: () => Date; log?: LogWriter }): Promise<void> {
  const { db, model, clock, log } = deps;
  const skipped = new Set<string>();
  for (;;) {
    const batch = pendingClassification(db)
      .filter((item) => !skipped.has(item.id))
      .slice(0, CLASSIFY_BATCH);
    if (batch.length === 0) return;

    const tree = db.select().from(domains).orderBy(asc(domains.createdAt), asc(domains.id)).all();
    const domainRef = new Map(tree.map((d, i) => [d.id, `d${i + 1}`]));
    const itemRef = new Map(batch.map((item, i) => [`i${i + 1}`, item]));
    let proposal;
    try {
      proposal = await classifyDomains(model, {
        domains: tree.map((d) => ({ ref: domainRef.get(d.id)!, parentRef: d.parentId ? (domainRef.get(d.parentId) ?? null) : null, name: d.name })),
        items: [...itemRef].map(([ref, item]) => ({ ref, title: item.title, summary: item.summary, topicTitle: item.topicTitle, existing: item.kind === 'existing' })),
      });
    } catch (error) {
      if (!(error instanceof AiOutputError)) throw error;
      log?.({ level: 'warn', source: 'jobs', message: `领域归类失败，${batch.length} 项暂留未归类 · ${describeLogError(error)}` }, clock());
      for (const item of batch) skipped.add(item.id);
      continue;
    }

    // 生成期间整批内容可能已随主题删除，不再为它们新建空领域。
    const pendingIds = new Set(pendingClassification(db).map(item => item.id));
    if (!batch.some(item => pendingIds.has(item.id))) continue;
    const plan = planClassification(tree, new Map([...domainRef].map(([id, ref]) => [ref, id])), proposal, randomUUID);
    const now = clock();
    db.transaction((tx) => {
      plan.created.forEach((d, i) => {
        // 依次错开 1 毫秒：创建时间也是空间视图的排序依据
        tx.insert(domains).values({ ...d, createdAt: new Date(now.getTime() + i) }).run();
      });
      for (const [ref, domainId] of plan.assignments) {
        const item = itemRef.get(ref);
        if (!item) continue;
        // 只填还没有领域的：模型思考期间用户可能已经亲自指定
        if (item.kind === 'point') {
          tx.update(knowledgePoints).set({ domainId }).where(and(eq(knowledgePoints.id, item.id), isNull(knowledgePoints.domainId))).run();
        } else {
          tx.update(existingKnowledge).set({ domainId }).where(and(eq(existingKnowledge.id, item.id), isNull(existingKnowledge.domainId))).run();
        }
      }
    });
    // 模型漏掉或引用无效的项本轮不再重试，避免反复请求
    for (const [ref, item] of itemRef) if (!plan.assignments.has(ref)) skipped.add(item.id);
  }
}
