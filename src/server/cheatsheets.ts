import { and, asc, eq, inArray } from 'drizzle-orm';
import type { StructuredModel } from '../ai/gateway';
import { generateCheatsheet } from '../ai/generators';
import { enqueue } from '../jobs/queue';
import type { JobHandler } from '../jobs/worker';
import { type CheatsheetEntry, type CheatsheetOutlinePoint, type TopicCheatsheet, type TopicCheatsheetSummary, cheatsheetMarkdown } from '../shared/cheatsheets';
import type { Db, Executor } from '../store/db';
import { attempts, items, jobs, knowledgePoints, relations, topicCheatsheets, topics } from '../store/schema';
import { LearningError } from './views';

const POINTS_PER_REQUEST = 20;

/** 只读取实际作答过的知识点；掌握阶段、入池和导入都不作为学习证据。 */
function loadScope(db: Executor, topicId: string) {
  const topic = db.select().from(topics).where(eq(topics.id, topicId)).get();
  if (!topic) return null;
  const points = db.select().from(knowledgePoints).where(eq(knowledgePoints.topicId, topicId))
    .orderBy(asc(knowledgePoints.position), asc(knowledgePoints.id)).all();
  const learnedIds = new Set(db.selectDistinct({ id: items.knowledgePointId }).from(attempts)
    .innerJoin(items, eq(items.id, attempts.itemId))
    .innerJoin(knowledgePoints, eq(knowledgePoints.id, items.knowledgePointId))
    .where(eq(knowledgePoints.topicId, topicId)).all().map((row) => row.id));
  const ids = points.map((point) => point.id);
  const links = ids.length ? db.select().from(relations)
    .where(and(inArray(relations.fromId, ids), inArray(relations.toId, ids))).orderBy(asc(relations.id)).all() : [];
  const outline: CheatsheetOutlinePoint[] = points.map((point) => ({
    id: point.id,
    title: point.title,
    summary: point.summary,
    parentId: links.find((link) => link.type === 'composition' && link.fromId === point.id && link.toId !== point.id)?.toId ?? null,
    learned: learnedIds.has(point.id),
  }));
  return { topic, points, learnedIds, outline, links };
}

type Scope = NonNullable<ReturnType<typeof loadScope>>;
type SheetRow = typeof topicCheatsheets.$inferSelect;

/** 只保留当前仍存在且实际学过的知识点，每个知识点固定一条。 */
function validEntries(scope: Scope, entries: CheatsheetEntry[]): CheatsheetEntry[] {
  const byId = new Map<string, CheatsheetEntry>();
  for (const entry of entries) {
    if (scope.learnedIds.has(entry.pointId) && !byId.has(entry.pointId)) byId.set(entry.pointId, entry);
  }
  return scope.points.flatMap((point) => byId.has(point.id) ? [byId.get(point.id)!] : []);
}

function learnedPointIds(scope: Scope): string[] {
  return scope.points.filter((point) => scope.learnedIds.has(point.id)).map((point) => point.id);
}

function sameIds(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

/** 按主题去重，避免通用队列按任务类型去重时覆盖其他主题的负载。 */
function hasPendingJob(db: Executor, topicId: string): boolean {
  return db.select({ payload: jobs.payload }).from(jobs)
    .where(and(eq(jobs.type, 'generate_cheatsheet'), eq(jobs.status, 'pending'))).all()
    .some((row) => (row.payload as { topicId?: string } | null)?.topicId === topicId);
}

function enqueueTopic(db: Executor, topicId: string, now: Date): void {
  if (!hasPendingJob(db, topicId)) enqueue(db, 'generate_cheatsheet', { topicId }, now);
}

/**
 * 新学知识点后申请增量整理；普通复习不会重新请求失败或已完成的范围。
 *
 * Args:
 *   db: 数据库或当前业务事务。
 *   topicId: 需要检查的学习主题。
 *   now: 当前业务时间。
 *   retry: 用户主动重试时，允许再次整理已请求但尚未生成的要点。
 */
export function requestCheatsheetUpdate(db: Executor, topicId: string, now: Date, retry = false): void {
  db.transaction((tx) => requestUpdate(tx, topicId, now, retry));
}

/** 将整理范围与队列一起保存，避免进程中断后留下没有任务的“整理中”。 */
function requestUpdate(db: Executor, topicId: string, now: Date, retry: boolean): void {
  const scope = loadScope(db, topicId);
  if (!scope || scope.topic.graphStatus !== 'ready') return;
  const row = db.select().from(topicCheatsheets).where(eq(topicCheatsheets.topicId, topicId)).get();
  const ids = learnedPointIds(scope);
  if (!row && ids.length === 0) return;
  const entries = validEntries(scope, row?.entries ?? []);
  const entryIds = new Set(entries.map((entry) => entry.pointId));
  const requestedIds = new Set(row?.requestedPointIds ?? []);
  const missing = ids.some((id) => !entryIds.has(id));
  const added = ids.some((id) => !requestedIds.has(id));
  const shouldQueue = missing && (retry || added || !row);
  const entriesChanged = entries.length !== (row?.entries.length ?? 0);
  const scopeChanged = !sameIds(ids, row?.requestedPointIds ?? []);
  const status = !missing ? 'ready' : shouldQueue ? 'pending' : row?.status ?? 'pending';
  if (!row || entriesChanged || scopeChanged || shouldQueue || row.status !== status) {
    db.insert(topicCheatsheets).values({
      topicId, entries, requestedPointIds: ids, status,
      updatedAt: entriesChanged || !row ? now : row.updatedAt,
      lastError: status === 'failed' ? row?.lastError ?? null : null,
    }).onConflictDoUpdate({
      target: topicCheatsheets.topicId,
      set: {
        entries, requestedPointIds: ids, status,
        updatedAt: entriesChanged ? now : row?.updatedAt ?? now,
        lastError: status === 'failed' ? row?.lastError ?? null : null,
      },
    }).run();
  }
  if (shouldQueue) enqueueTopic(db, topicId, now);
}

/** 启动时补齐既有学习内容的速查表；已请求的范围不会反复生成。 */
export function requestAllCheatsheetUpdates(db: Executor, now: Date): void {
  const ready = db.select({ id: topics.id }).from(topics).where(eq(topics.graphStatus, 'ready')).all();
  for (const topic of ready) requestCheatsheetUpdate(db, topic.id, now);
}

function summary(scope: Scope, row: SheetRow | undefined, entries: CheatsheetEntry[]): TopicCheatsheetSummary {
  return {
    topicId: scope.topic.id,
    title: scope.topic.title,
    status: scope.learnedIds.size === 0 ? 'empty' : row?.status ?? 'empty',
    pointCount: scope.points.length,
    learnedCount: scope.learnedIds.size,
    entryCount: entries.length,
    updatedAt: entries.length > 0 && row ? row.updatedAt.toISOString() : null,
    error: row?.lastError ?? null,
  };
}

/** 速查表的只读展示与用户主动重试入口。 */
export function createCheatsheets({ db }: { db: Db }) {
  function get(topicId: string): TopicCheatsheet {
    const scope = loadScope(db, topicId);
    if (!scope) throw new LearningError('学习主题不存在', 404);
    const row = db.select().from(topicCheatsheets).where(eq(topicCheatsheets.topicId, topicId)).get();
    const entries = validEntries(scope, row?.entries ?? []);
    const result = { ...summary(scope, row, entries), outline: scope.outline, entries };
    return { ...result, markdown: cheatsheetMarkdown(result) };
  }

  function list(): TopicCheatsheetSummary[] {
    const ready = db.select({ id: topics.id }).from(topics).where(eq(topics.graphStatus, 'ready')).orderBy(asc(topics.createdAt)).all();
    return ready.map((topic) => {
      const { outline, entries, markdown, ...row } = get(topic.id);
      return row;
    });
  }

  function refresh(topicId: string, now: Date): TopicCheatsheet {
    get(topicId);
    requestCheatsheetUpdate(db, topicId, now, true);
    return get(topicId);
  }

  return { list, get, refresh };
}

/** 后台增量生成：模型只看缺少要点的知识信息，不读取学习者的课堂正文。 */
export function createCheatsheetHandler({ db, model, clock }: { db: Db; model: StructuredModel; clock: () => Date }): JobHandler {
  return {
    async run(payload) {
      const topicId = (payload as { topicId?: string } | null)?.topicId;
      if (!topicId) return;
      const scope = loadScope(db, topicId);
      const row = db.select().from(topicCheatsheets).where(eq(topicCheatsheets.topicId, topicId)).get();
      if (!scope || !row) return;
      const entries = validEntries(scope, row.entries);
      const entryIds = new Set(entries.map((entry) => entry.pointId));
      const missing = scope.points.filter((point) => scope.learnedIds.has(point.id) && !entryIds.has(point.id));
      if (missing.length === 0) {
        requestCheatsheetUpdate(db, topicId, clock());
        return;
      }
      const batch = missing.slice(0, POINTS_PER_REQUEST);
      const batchIds = new Set(batch.map((point) => point.id));
      const titles = new Map(scope.points.map((point) => [point.id, point.title]));
      const generated = await generateCheatsheet(model, {
        topicTitle: scope.topic.title,
        points: batch.map((point) => ({ pointId: point.id, title: point.title, summary: point.summary })),
        relations: scope.links.filter((link) => batchIds.has(link.fromId) || batchIds.has(link.toId))
          .map((link) => ({ from: titles.get(link.fromId)!, to: titles.get(link.toId)!, type: link.type })),
      });

      // 等待模型期间可能又学了新知识点，或删除了原来的知识点；只合并此刻仍有效的结果。
      db.transaction((tx) => {
        const current = loadScope(tx, topicId);
        const latest = tx.select().from(topicCheatsheets).where(eq(topicCheatsheets.topicId, topicId)).get();
        if (!current || !latest) return;
        const merged = validEntries(current, latest.entries);
        const mergedIds = new Set(merged.map((entry) => entry.pointId));
        for (const entry of generated) {
          if (!current.learnedIds.has(entry.pointId) || mergedIds.has(entry.pointId)) continue;
          merged.push(entry);
          mergedIds.add(entry.pointId);
        }
        const stillMissing = learnedPointIds(current).some((id) => !mergedIds.has(id));
        tx.update(topicCheatsheets).set({
          entries: validEntries(current, merged),
          requestedPointIds: learnedPointIds(current),
          status: stillMissing ? 'pending' : 'ready',
          updatedAt: clock(),
          lastError: null,
        }).where(eq(topicCheatsheets.topicId, topicId)).run();
        if (stillMissing) enqueueTopic(tx, topicId, clock());
      });
    },
    onGiveUp(payload) {
      const topicId = (payload as { topicId?: string } | null)?.topicId;
      if (!topicId) return;
      const scope = loadScope(db, topicId);
      const row = db.select().from(topicCheatsheets).where(eq(topicCheatsheets.topicId, topicId)).get();
      if (!scope || !row) return;
      const entries = validEntries(scope, row.entries);
      if (entries.length === scope.learnedIds.size) {
        requestCheatsheetUpdate(db, topicId, clock());
        return;
      }
      if (hasPendingJob(db, topicId)) return;
      db.update(topicCheatsheets).set({ status: 'failed', entries, lastError: '知识要点整理失败，请重试。' })
        .where(eq(topicCheatsheets.topicId, topicId)).run();
    },
  };
}
