/**
 * 领域归类：把模型给出的归类方案整理成可以直接写入的结果。
 * 模型只能引用编号（已有领域 d1…、新领域自己起的编号、待归类内容 i1…），这里负责：
 * 解析新领域的上下级、限制层数、复用同名领域、丢掉没有内容的新领域，并保证父领域先于子领域创建。
 */

/** 领域树最深 5 层 */
export const MAX_DOMAIN_DEPTH = 5;

export interface DomainNode {
  id: string;
  parentId: string | null;
  name: string;
}

export interface ProposedDomain {
  ref: string;
  /** 已有领域编号、本次新领域编号，或 null（顶层） */
  parent: string | null;
  /** 候选名称，按推荐程度排序 */
  names: string[];
}

export interface Proposal {
  newDomains: ProposedDomain[];
  assignments: { item: string; domain: string }[];
}

export interface PlannedDomain {
  id: string;
  parentId: string | null;
  name: string;
  candidates: string[];
}

export interface ClassificationPlan {
  /** 要新建的领域，父领域在前 */
  created: PlannedDomain[];
  /** 内容编号 → 领域 id */
  assignments: Map<string, string>;
}

/** 名称比较时忽略首尾空白和大小写 */
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** 已有领域的深度：顶层为 1；父领域丢失的当作顶层 */
export function domainDepth(domains: DomainNode[], id: string): number {
  const byId = new Map(domains.map((d) => [d.id, d]));
  let depth = 0;
  const seen = new Set<string>();
  for (let node = byId.get(id); node && !seen.has(node.id); node = node.parentId ? byId.get(node.parentId) : undefined) {
    seen.add(node.id);
    depth++;
  }
  return depth;
}

/** 从顶层到这个领域的名称路径；父领域丢失时从能找到的最上层开始 */
export function domainPathNames(domains: DomainNode[], id: string): string[] {
  const byId = new Map(domains.map((d) => [d.id, d]));
  const names: string[] = [];
  const seen = new Set<string>();
  for (let node = byId.get(id); node && !seen.has(node.id); node = node.parentId ? byId.get(node.parentId) : undefined) {
    seen.add(node.id);
    names.unshift(node.name);
  }
  return names;
}

/**
 * 把模型的方案整理成写入计划。
 *
 * Args:
 *   existing: 当前领域树。
 *   refs: 已有领域编号 → 领域 id。
 *   proposal: 模型给出的新领域和归属。
 *   newId: 生成新领域 id。
 *
 * Returns:
 *   要新建的领域（只含被用到的）和每项内容的归属。无法解析的归属被忽略，内容留在“未归类”。
 */
export function planClassification(existing: DomainNode[], refs: Map<string, string>, proposal: Proposal, newId: () => string): ClassificationPlan {
  const proposed = new Map(proposal.newDomains.map((d) => [d.ref, d]));
  // 新领域编号 → 解析结果：复用的已有领域 id、新建的计划，或 null（无效，归属退回到上级）
  const resolved = new Map<string, { id: string; depth: number; planned?: PlannedDomain } | null>();
  const planned: PlannedDomain[] = [];

  /** 解析一个领域引用；返回实际领域 id 和深度，无效时返回最近的有效上级（顶层之上为 null） */
  function resolve(ref: string | null, visiting: Set<string>): { id: string; depth: number } | null {
    if (ref === null) return null;
    const existingId = refs.get(ref);
    if (existingId) return { id: existingId, depth: domainDepth(existing, existingId) };
    if (resolved.has(ref)) return resolved.get(ref)!;
    const domain = proposed.get(ref);
    if (!domain || visiting.has(ref)) return null;
    visiting.add(ref);
    const parent = resolve(domain.parent, visiting);
    const parentValid = domain.parent === null || parent !== null;
    const names = [...new Set(domain.names.map((n) => n.trim()).filter(Boolean))].slice(0, 3);
    const depth = (parent?.depth ?? 0) + 1;
    let result: { id: string; depth: number; planned?: PlannedDomain } | null;
    if (!parentValid || names.length === 0 || depth > MAX_DOMAIN_DEPTH) {
      // 父领域无效、没有名字或太深：不建这个领域，内容归到最近的有效上级
      result = parent;
    } else {
      const parentId = parent?.id ?? null;
      // 同一位置已有同名领域（已有的或本次刚建的）时直接复用，优先放进已有领域
      const twin =
        existing.find((d) => d.parentId === parentId && sameName(d.name, names[0]!)) ??
        planned.find((d) => d.parentId === parentId && sameName(d.name, names[0]!));
      if (twin) result = { id: twin.id, depth };
      else {
        const created: PlannedDomain = { id: newId(), parentId, name: names[0]!, candidates: names };
        planned.push(created);
        result = { id: created.id, depth, planned: created };
      }
    }
    resolved.set(ref, result);
    return result;
  }

  const assignments = new Map<string, string>();
  for (const { item, domain } of proposal.assignments) {
    if (assignments.has(item)) continue;
    const target = resolve(domain, new Set());
    if (target) assignments.set(item, target.id);
  }

  // 只建被用到的新领域及其上级，没有内容的新领域不留
  const plannedById = new Map(planned.map((d) => [d.id, d]));
  const used = new Set<string>();
  for (const id of assignments.values()) {
    for (let d = plannedById.get(id); d && !used.has(d.id); d = d.parentId ? plannedById.get(d.parentId) : undefined) used.add(d.id);
  }
  // planned 按解析顺序排列，父领域总是先于子领域解析完成
  return { created: planned.filter((d) => used.has(d.id)), assignments };
}
