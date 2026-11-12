import { describe, expect, it } from 'vitest';
import {
  type SpatialNode,
  UNASSIGNED_ID,
  aggregateEdges,
  buildSpatialTree,
  importanceOf,
  learningStatus,
  unlockPath,
} from '../../src/domain/spatial';

/** 把嵌套结构压成“路径 → 子节点名”便于断言 */
function outline(node: SpatialNode, prefix = ''): string[] {
  return node.children.flatMap((child) => [`${prefix}${child.kind}:${child.name}`, ...outline(child, `${prefix}  `)]);
}

describe('学习状态', () => {
  it('未学是未来要学，保持是已学，其余（含推断掌握）都是在学', () => {
    expect(learningStatus('unlearned')).toBe('future');
    expect(learningStatus('retain')).toBe('learned');
    for (const stage of ['inferred', 'understand', 'recall', 'apply'] as const) expect(learningStatus(stage)).toBe('learning');
  });
});

describe('重要性', () => {
  const base = { due: false, status: 'future' as const, onEdge: false, dependents: 0 };
  it('今天到期 > 在学 > 认知边缘 > 已学 > 未来要学', () => {
    const due = importanceOf({ ...base, status: 'learned', due: true });
    const learning = importanceOf({ ...base, status: 'learning' });
    const edge = importanceOf({ ...base, onEdge: true });
    const learned = importanceOf({ ...base, status: 'learned' });
    const future = importanceOf(base);
    expect([due, learning, edge, learned, future]).toEqual([...[due, learning, edge, learned, future]].sort((a, b) => b - a));
    expect(new Set([due, learning, edge, learned, future]).size).toBe(5);
  });

  it('同一档内被越多知识点当作前置越重要，但不会越过上一档', () => {
    expect(importanceOf({ ...base, dependents: 3 })).toBeGreaterThan(importanceOf({ ...base, dependents: 1 }));
    expect(importanceOf({ ...base, dependents: 5000 })).toBeLessThan(importanceOf({ ...base, status: 'learned' }));
  });
});

describe('嵌套簇', () => {
  const domains = [
    { id: 'web', parentId: null, name: 'Web 与网络' },
    { id: 'http', parentId: 'web', name: 'HTTP 协议' },
    { id: 'ai', parentId: null, name: 'AI 智能体' },
    { id: 'empty', parentId: 'ai', name: '空领域' },
    { id: 'orphan', parentId: 'missing', name: '父领域丢失' },
  ];

  it('领域按树形嵌套；父领域不存在的当作顶层；没有内容的领域也保留', () => {
    const tree = buildSpatialTree(domains, [{ id: 'p1', kind: 'point', title: '状态码', domainId: 'http' }]);
    expect(outline(tree)).toEqual(['domain:Web 与网络', '  domain:HTTP 协议', '    point:状态码', 'domain:AI 智能体', '  domain:空领域', 'domain:父领域丢失']);
  });

  it('没有归属或归属的领域不存在时放进“未归类”；全部有归属时不出现“未归类”', () => {
    const tree = buildSpatialTree(domains, [
      { id: 'p1', kind: 'point', title: 'A', domainId: null },
      { id: 'p2', kind: 'point', title: 'B', domainId: 'gone' },
      { id: 'k1', kind: 'existing', title: '会写 HTML', domainId: null },
    ]);
    const unassigned = tree.children.find((c) => c.id === UNASSIGNED_ID)!;
    expect(unassigned.kind).toBe('unassigned');
    expect(unassigned.children.map((c) => c.name)).toEqual(['A', 'B', '会写 HTML']);
    expect(buildSpatialTree(domains, [{ id: 'p1', kind: 'point', title: 'A', domainId: 'web' }]).children.some((c) => c.id === UNASSIGNED_ID)).toBe(false);
  });

  it('同一领域内整体和部分组成小簇（含多级部分），跨领域的组成关系不成簇', () => {
    const tree = buildSpatialTree(domains, [
      { id: 'whole', kind: 'point', title: 'HTTP 报文', domainId: 'http' },
      { id: 'part', kind: 'point', title: '请求头', domainId: 'http', partOfIds: ['whole'] },
      { id: 'sub', kind: 'point', title: 'Cookie 头', domainId: 'http', partOfIds: ['part'] },
      { id: 'far', kind: 'point', title: '远处的部分', domainId: 'ai', partOfIds: ['whole'] },
      { id: 'alone', kind: 'point', title: '状态码', domainId: 'http' },
    ]);
    expect(outline(tree)).toEqual([
      'domain:Web 与网络',
      '  domain:HTTP 协议',
      '    group:HTTP 报文',
      '      point:HTTP 报文',
      '      point:请求头',
      '      point:Cookie 头',
      '    point:状态码',
      'domain:AI 智能体',
      '  domain:空领域',
      '  point:远处的部分',
      'domain:父领域丢失',
    ]);
  });
});

describe('默认连线', () => {
  // 四个知识点：a1、a2 在领域 A（顶层 TA），b1 在领域 B（顶层 TA），c1 在领域 C（顶层 TC）
  const leaf: Record<string, string> = { a1: 'A', a2: 'A', b1: 'B', c1: 'C' };
  const top: Record<string, string> = { a1: 'TA', a2: 'TA', b1: 'TA', c1: 'TC' };
  const unit = (id: string) => ({ id });
  const rules = (rep: (id: string) => string, rim: Set<string> = new Set()) => ({
    leafOf: (id: string) => leaf[id]!,
    repOf: (id: string) => unit(rep(id)),
    topOf: (id: string) => unit(top[id]!),
    isRim: (u: { id: string }) => rim.has(u.id),
  });

  it('同一叶子领域内的前置关系不画', () => {
    expect(aggregateEdges([['a1', 'a2']], rules((id) => id))).toEqual([]);
  });

  it('跨领域的前置关系画线；同一对显示单元的线合并计数，方向不同也合并', () => {
    const edges = aggregateEdges(
      [['a1', 'c1'], ['a2', 'c1'], ['c1', 'b1']],
      rules((id) => (id === 'c1' ? 'c1' : 'A')),
    );
    // a1、a2、b1 都由合拢的 A 代表，三条线都是 A—c1 这一对
    expect(edges).toHaveLength(1);
    expect(new Set([edges[0]!.a.id, edges[0]!.b.id])).toEqual(new Set(['A', 'c1']));
    expect(edges[0]!.count).toBe(3);
  });

  it('两端被同一个合拢的簇代表时不画', () => {
    expect(aggregateEdges([['a1', 'b1']], rules(() => 'TA'))).toEqual([]);
  });

  it('任一端落在边缘区时，两端都提升到顶层领域；同一顶层领域内的就不画了', () => {
    const rim = new Set(['c1']);
    const edges = aggregateEdges([['a1', 'c1'], ['b1', 'c1']], rules((id) => id, rim));
    expect(edges.map((e) => [e.a.id, e.b.id, e.count])).toEqual([['TA', 'TC', 2]]);
    expect(aggregateEdges([['a1', 'b1']], rules((id) => id, new Set(['b1'])))).toEqual([]);
  });

  it('主题筛选等条件不满足的关系不画', () => {
    expect(aggregateEdges([['a1', 'c1']], { ...rules((id) => id), include: () => false })).toEqual([]);
  });
});

describe('解锁路径', () => {
  // 已学 L → 边缘 E → 未学 U1 → 未学 U2（目标）；另有未学 X 也是目标的前置，X 的前置 L 已学，所以 X 在边缘
  const pre: Record<string, string[]> = { E: ['L'], U1: ['E'], U2: ['U1', 'X'], X: ['L'] };
  const unlearned = new Set(['E', 'U1', 'U2', 'X']);
  const edge = new Set(['E', 'X']);
  const path = (target: string) => unlockPath(target, (id) => pre[id] ?? [], (id) => unlearned.has(id), (id) => edge.has(id));

  it('从认知边缘沿未学的前置走到目标，不越过边缘继续往回走', () => {
    expect(path('U2')).toEqual([['U1', 'U2'], ['X', 'U2'], ['E', 'U1']]);
  });

  it('已经能学（在边缘上）或已经学过的知识点没有解锁路径', () => {
    expect(path('E')).toEqual([]);
    expect(path('L')).toEqual([]);
  });
});
