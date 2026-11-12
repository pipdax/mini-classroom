import type { Stage } from './memory';

/**
 * 认知地图空间视图的领域规则：学习状态、重要性、由领域树组成的嵌套簇、默认连线、解锁路径。
 * 只描述“显示什么”，不涉及画布和坐标。
 */

/** 学习状态：由掌握阶段归并出的三类（未来要学 / 在学 / 已学） */
export type LearningStatus = 'future' | 'learning' | 'learned';

export function learningStatus(stage: Stage): LearningStatus {
  if (stage === 'unlearned') return 'future';
  if (stage === 'retain') return 'learned';
  return 'learning';
}

export interface ImportanceInput {
  due: boolean;
  status: LearningStatus;
  onEdge: boolean;
  /** 有多少知识点把它当作前置 */
  dependents: number;
}

/**
 * 重要性：名字显示的优先级。今天到期 > 在学 > 认知边缘 > 已学 > 未来要学；
 * 同一档内，被越多知识点当作前置的越重要。
 */
export function importanceOf({ due, status, onEdge, dependents }: ImportanceInput): number {
  const tier = due ? 5 : status === 'learning' ? 4 : onEdge ? 3 : status === 'learned' ? 2 : 1;
  return tier * 1000 + Math.min(999, dependents);
}

// ---------- 嵌套簇：领域树 → 组成关系小簇 → 知识点 ----------

export const UNASSIGNED_ID = 'unassigned';

export interface SpatialDomain {
  id: string;
  parentId: string | null;
  name: string;
}

/** 放进空间视图的一项内容：知识点或已有知识，按稳定的先后顺序给出 */
export interface SpatialItem {
  id: string;
  kind: 'point' | 'existing';
  title: string;
  domainId: string | null;
  /** 组成关系中它是哪些知识点的一部分（只对知识点有意义） */
  partOfIds?: string[];
}

export type SpatialNodeKind = 'root' | 'domain' | 'unassigned' | 'group' | 'point' | 'existing';

export interface SpatialNode {
  id: string;
  kind: SpatialNodeKind;
  name: string;
  children: SpatialNode[];
}

/**
 * 组成空间视图的嵌套结构。
 * - 领域按给定顺序（形成先后）排列；父领域不存在的当作顶层领域；没有内容的领域也保留。
 * - 没有领域归属、或归属的领域不存在的内容，放进“未归类”区域；它不是领域，没有内容时不出现。
 * - 同一个领域内，整体和它的部分组成一个小簇；跨领域的组成关系不成簇。
 */
export function buildSpatialTree(domains: SpatialDomain[], items: SpatialItem[]): SpatialNode {
  const root: SpatialNode = { id: 'root', kind: 'root', name: '全部', children: [] };
  const domainNodes = new Map<string, SpatialNode>(domains.map((d) => [d.id, { id: d.id, kind: 'domain', name: d.name, children: [] }]));
  for (const d of domains) {
    const parent = d.parentId ? domainNodes.get(d.parentId) : undefined;
    (parent ?? root).children.push(domainNodes.get(d.id)!);
  }

  const leafOf = (item: SpatialItem) => (item.domainId && domainNodes.has(item.domainId) ? item.domainId : UNASSIGNED_ID);
  const byId = new Map(items.map((i) => [i.id, i]));
  // 部分 → 同一领域内的整体
  const wholeOf = new Map<string, string>();
  for (const item of items) {
    const whole = (item.partOfIds ?? []).find((id) => byId.has(id) && leafOf(byId.get(id)!) === leafOf(item));
    if (whole) wholeOf.set(item.id, whole);
  }
  const topWhole = (id: string) => {
    let current = id;
    for (let depth = 0; depth < 5 && wholeOf.has(current); depth++) current = wholeOf.get(current)!;
    return current;
  };
  const hasParts = new Set(wholeOf.values());

  const unassigned: SpatialNode = { id: UNASSIGNED_ID, kind: 'unassigned', name: '未归类', children: [] };
  const groups = new Map<string, SpatialNode>();
  for (const item of items) {
    const leafId = leafOf(item);
    const container = leafId === UNASSIGNED_ID ? unassigned : domainNodes.get(leafId)!;
    const leaf: SpatialNode = { id: item.id, kind: item.kind, name: item.title, children: [] };
    const whole = item.kind === 'point' ? topWhole(item.id) : item.id;
    if (item.kind === 'point' && (whole !== item.id || hasParts.has(item.id))) {
      const groupId = `group:${whole}`;
      if (!groups.has(groupId)) {
        const group: SpatialNode = { id: groupId, kind: 'group', name: byId.get(whole)!.title, children: [] };
        groups.set(groupId, group);
        container.children.push(group);
      }
      groups.get(groupId)!.children.push(leaf);
    } else container.children.push(leaf);
  }
  if (unassigned.children.length > 0) root.children.push(unassigned);
  return root;
}

// ---------- 连线 ----------

export interface EdgeRules<T extends { id: string }> {
  /** 内容所在的叶子领域（未归类也算一个） */
  leafOf: (id: string) => string;
  /** 此刻代表这项内容的显示单元：它自己，或它所在的、已合拢的最外层簇 */
  repOf: (id: string) => T;
  /** 这项内容所在的顶层领域（或未归类区域） */
  topOf: (id: string) => T;
  /** 显示单元是否落在边缘区 */
  isRim: (unit: T) => boolean;
  /** 只保留满足条件的关系，例如主题筛选时两端都在该主题内 */
  include?: (fromId: string, toId: string) => boolean;
}

export interface AggregatedEdge<T> {
  a: T;
  b: T;
  count: number;
}

/**
 * 默认连线：只画两端位于不同叶子领域的前置关系；端点按此刻的显示单元合并，同一对单元的线合成一条。
 * 任一端落在边缘区时，两端都提升到各自的顶层领域，所以边缘只有顶层领域之间的线。
 */
export function aggregateEdges<T extends { id: string }>(prerequisites: Array<[string, string]>, rules: EdgeRules<T>): AggregatedEdge<T>[] {
  const merged = new Map<string, AggregatedEdge<T>>();
  for (const [from, to] of prerequisites) {
    if (rules.include && !rules.include(from, to)) continue;
    if (rules.leafOf(from) === rules.leafOf(to)) continue;
    let a = rules.repOf(from);
    let b = rules.repOf(to);
    if (rules.isRim(a) || rules.isRim(b)) {
      a = rules.topOf(from);
      b = rules.topOf(to);
    }
    if (a.id === b.id) continue;
    const key = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
    const edge = merged.get(key);
    if (edge) edge.count++;
    else merged.set(key, { a, b, count: 1 });
  }
  return [...merged.values()];
}

/**
 * 解锁路径：选中一个还不能学的知识点时，从认知边缘沿“还没学的前置”走到它。
 * 返回路径上的前置关系 [前置, 后续]；已经能学（在边缘上）或已经学过的知识点没有解锁路径。
 */
export function unlockPath(
  targetId: string,
  prerequisitesOf: (id: string) => string[],
  isUnlearned: (id: string) => boolean,
  onEdge: (id: string) => boolean,
): Array<[string, string]> {
  if (!isUnlearned(targetId) || onEdge(targetId)) return [];
  const path: Array<[string, string]> = [];
  const seen = new Set([targetId]);
  const queue = [targetId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current !== targetId && onEdge(current)) continue;
    for (const pre of prerequisitesOf(current)) {
      if (!isUnlearned(pre)) continue;
      path.push([pre, current]);
      if (!seen.has(pre)) {
        seen.add(pre);
        queue.push(pre);
      }
    }
  }
  return path;
}
