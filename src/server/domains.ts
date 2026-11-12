import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { MAX_DOMAIN_DEPTH, domainDepth } from '../domain/classification';
import { pendingClassification, requestClassification } from '../jobs/classify-domains';
import type { Db } from '../store/db';
import { domains, existingKnowledge, knowledgePoints } from '../store/schema';
import { LearningError } from './views';

export interface DomainAssignment {
  kind: 'point' | 'existing';
  id: string;
  domainId: string;
}

/**
 * 领域树的人工维护：改名（含改选候选名）、新建、删除空领域，以及确认或指定内容的归属。
 * 用户确认或指定过的归属会锁定，AI 归类不再改动。
 */
export function createDomains({ db }: { db: Db }) {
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

  return { rename, create, remove, assign, retryClassification };
}
