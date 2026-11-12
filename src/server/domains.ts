import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { AiOutputError, type StructuredModel } from '../ai/gateway';
import { classifyDomains } from '../ai/generators';
import { MAX_DOMAIN_DEPTH, type PlannedDomain, domainDepth, domainPathNames, planClassification } from '../domain/classification';
import { pendingClassification, requestClassification } from '../jobs/classify-domains';
import type { Db } from '../store/db';
import { loadPoints } from '../store/repo';
import { askThreads, asks, attempts, domains, existingKnowledge, items, knowledgePoints, sessionItems, sessions } from '../store/schema';
import { LearningError } from './views';

export interface DomainAssignment {
  kind: 'point' | 'existing';
  id: string;
  domainId: string;
}

/** 一节结束时最多请用户确认几个知识点的归属 */
export const MAX_REVIEW_POINTS = 5;

/**
 * AI 根据商量结果给出的归属：放进已有领域 domainId；create 不为空时，在 domainId 下（null 为顶层）
 * 从上到下依次新建这些领域，知识点放进最后一个。
 */
export interface DomainAdvice {
  domainId: string | null;
  create: { name: string; candidates: string[] }[];
  /** 完整路径，给用户看 */
  path: string[];
}

/**
 * 领域树的人工维护：改名（含改选候选名）、新建、删除空领域，以及确认或指定内容的归属。
 * 用户确认或指定过的归属会锁定，AI 归类不再改动。
 */
export function createDomains({ db, model }: { db: Db; model: StructuredModel }) {
  function get(id: string) {
    const domain = db.select().from(domains).where(eq(domains.id, id)).get();
    if (!domain) throw new LearningError('领域不存在', 404);
    return domain;
  }

  function rename(id: string, name: string) {
    get(id);
    db.update(domains).set({ name }).where(eq(domains.id, id)).run();
    return get(id);
  }

  /** 用户新建的领域：候选名就是用户起的名字 */
  function create(input: { name: string; parentId: string | null }, now: Date) {
    if (input.parentId) {
      get(input.parentId);
      const all = db.select().from(domains).all();
      if (domainDepth(all, input.parentId) >= MAX_DOMAIN_DEPTH) throw new LearningError(`领域树最多 ${MAX_DOMAIN_DEPTH} 层，不能再往下建`, 409);
    }
    const domain = { id: randomUUID(), parentId: input.parentId, name: input.name, candidates: [input.name], createdAt: now };
    db.insert(domains).values(domain).run();
    return domain;
  }

  /** 只能删除空领域：没有子领域，也没有知识点和已有知识 */
  function remove(id: string) {
    get(id);
    const child = db.select({ id: domains.id }).from(domains).where(eq(domains.parentId, id)).get();
    const point = db.select({ id: knowledgePoints.id }).from(knowledgePoints).where(eq(knowledgePoints.domainId, id)).get();
    const known = db.select({ id: existingKnowledge.id }).from(existingKnowledge).where(eq(existingKnowledge.domainId, id)).get();
    if (child || point || known) throw new LearningError('领域里还有内容，不能删除', 409);
    db.delete(domains).where(eq(domains.id, id)).run();
    return { ok: true };
  }

  /** 确认或指定归属（可一次多条），并锁定 */
  function assign(assignments: DomainAssignment[]) {
    const domainIds = [...new Set(assignments.map((a) => a.domainId))];
    const found = db.select({ id: domains.id }).from(domains).where(inArray(domains.id, domainIds)).all();
    if (found.length !== domainIds.length) throw new LearningError('领域不存在', 404);
    const pointIds = assignments.filter((a) => a.kind === 'point').map((a) => a.id);
    const knownIds = assignments.filter((a) => a.kind === 'existing').map((a) => a.id);
    const points = pointIds.length ? db.select({ id: knowledgePoints.id }).from(knowledgePoints).where(inArray(knowledgePoints.id, pointIds)).all() : [];
    const known = knownIds.length ? db.select({ id: existingKnowledge.id }).from(existingKnowledge).where(inArray(existingKnowledge.id, knownIds)).all() : [];
    if (points.length !== new Set(pointIds).size || known.length !== new Set(knownIds).size) throw new LearningError('知识点或已有知识不存在', 404);
    db.transaction((tx) => {
      for (const a of assignments) {
        if (a.kind === 'point') tx.update(knowledgePoints).set({ domainId: a.domainId, domainLocked: true }).where(eq(knowledgePoints.id, a.id)).run();
        else tx.update(existingKnowledge).set({ domainId: a.domainId, domainLocked: true }).where(eq(existingKnowledge.id, a.id)).run();
      }
    });
    return { assigned: assignments.length };
  }

  /** “未归类”区域的重试：还有未归类的内容时排队重新归类 */
  function retryClassification(now: Date) {
    const pending = pendingClassification(db).length;
    if (pending > 0) requestClassification(db, now);
    return { pending };
  }

  /**
   * 一节结束时请用户确认归属的知识点：本节新学（有作答）、仍在学、归属还没锁定的，按本节顺序最多 5 个。
   * 跳过就沿用 AI 的归类，不锁定。
   */
  function sessionReview(sessionId: string) {
    if (!db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, sessionId)).get()) throw new LearningError('这一节不存在', 404);
    const learned = db
      .selectDistinct({ pointId: items.knowledgePointId, position: sessionItems.position })
      .from(sessionItems)
      .innerJoin(items, eq(items.id, sessionItems.itemId))
      .innerJoin(attempts, and(eq(attempts.itemId, sessionItems.itemId), eq(attempts.sessionId, sessionId)))
      .where(and(eq(sessionItems.sessionId, sessionId), eq(sessionItems.purpose, 'new')))
      .orderBy(asc(sessionItems.position))
      .all();
    const points = new Map(loadPoints(db).map((p) => [p.id, p]));
    const open = learned.map((r) => r.pointId).filter((id) => {
      const point = points.get(id);
      return point !== undefined && !point.excluded && !point.domainLocked;
    });
    return { pointIds: [...new Set(open)].slice(0, MAX_REVIEW_POINTS) };
  }

  /**
   * 和 AI 商量后的归属建议：把商量的问答连同整棵领域树交给归类模型，只给这一个知识点归类。
   * 不写入；用户点“采用”后再调用 adopt。
   */
  async function advise(input: { pointId: string; threadId: string }): Promise<DomainAdvice> {
    const point = loadPoints(db).find((p) => p.id === input.pointId);
    if (!point) throw new LearningError('知识点不存在', 404);
    if (!db.select({ id: askThreads.id }).from(askThreads).where(eq(askThreads.id, input.threadId)).get()) throw new LearningError('会话不存在', 404);
    const discussion = db.select().from(asks).where(eq(asks.threadId, input.threadId)).orderBy(asc(asks.createdAt), asc(sql`rowid`)).all();
    if (discussion.length === 0) throw new LearningError('先和 AI 聊几句，再请它给出归属', 400);

    const tree = db.select().from(domains).orderBy(asc(domains.createdAt), asc(domains.id)).all();
    const domainRef = new Map(tree.map((d, i) => [d.id, `d${i + 1}`]));
    let proposal;
    try {
      proposal = await classifyDomains(model, {
        domains: tree.map((d) => ({ ref: domainRef.get(d.id)!, parentRef: d.parentId ? (domainRef.get(d.parentId) ?? null) : null, name: d.name })),
        items: [{ ref: 'i1', title: point.title, summary: point.summary, topicTitle: point.topicTitle, existing: false }],
        discussion: discussion.map((a) => ({ question: a.question, answer: a.answer })),
      });
    } catch (error) {
      if (error instanceof AiOutputError) throw new LearningError('AI 这次没给出可用的归属，可以再聊一句后重试', 502);
      throw error;
    }

    let seq = 0;
    const plan = planClassification(tree, new Map([...domainRef].map(([id, ref]) => [ref, id])), proposal, () => `new-${++seq}`);
    const target = plan.assignments.get('i1');
    if (!target) throw new LearningError('AI 这次没给出可用的归属，可以再聊一句后重试', 502);

    // 从目标往上收集要新建的领域，直到遇到已有领域（或顶层）
    const planned = new Map(plan.created.map((d) => [d.id, d]));
    const create: DomainAdvice['create'] = [];
    let anchor: string | null = target;
    while (anchor !== null && planned.has(anchor)) {
      const d: PlannedDomain = planned.get(anchor)!;
      create.unshift({ name: d.name, candidates: d.candidates });
      anchor = d.parentId;
    }
    return { domainId: anchor, create, path: [...(anchor ? domainPathNames(tree, anchor) : []), ...create.map((d) => d.name)] };
  }

  /** 采用建议：按需新建领域，把知识点放进去并锁定；全部在一个事务里完成 */
  function adopt(input: { pointId: string; domainId: string | null; create: { name: string; candidates: string[] }[] }, now: Date) {
    if (!db.select({ id: knowledgePoints.id }).from(knowledgePoints).where(eq(knowledgePoints.id, input.pointId)).get()) throw new LearningError('知识点不存在', 404);
    if (input.domainId === null && input.create.length === 0) throw new LearningError('需要指定领域', 400);
    let depth = 0;
    if (input.domainId) {
      get(input.domainId);
      depth = domainDepth(db.select().from(domains).all(), input.domainId);
    }
    if (depth + input.create.length > MAX_DOMAIN_DEPTH) throw new LearningError(`领域树最多 ${MAX_DOMAIN_DEPTH} 层，这个建议放不下`, 409);
    let domainId = input.domainId;
    db.transaction((tx) => {
      input.create.forEach((d, i) => {
        const id = randomUUID();
        const candidates = [...new Set([d.name, ...d.candidates])].slice(0, 3);
        tx.insert(domains).values({ id, parentId: domainId, name: d.name, candidates, createdAt: new Date(now.getTime() + i) }).run();
        domainId = id;
      });
      tx.update(knowledgePoints).set({ domainId, domainLocked: true }).where(eq(knowledgePoints.id, input.pointId)).run();
    });
    return { domainId: domainId! };
  }

  return { rename, create, remove, assign, retryClassification, sessionReview, advise, adopt };
}
