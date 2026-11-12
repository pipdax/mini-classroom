import { type HierarchyCircularNode, hierarchy, pack } from 'd3-hierarchy';
import type { SpatialNode, SpatialNodeKind } from '../../domain/spatial';

/** 叶子（知识点、已有知识）固定半径：一个领域变大时不会让整张图跟着缩放 */
export const LEAF_RADIUS = 6;
/** 没有内容的领域也占一个小位置 */
const EMPTY_DOMAIN_RADIUS = 14;

export interface Placed {
  id: string;
  kind: SpatialNodeKind;
  name: string;
  x: number;
  y: number;
  r: number;
  /** 顶层领域为 1 */
  depth: number;
  parentId: string | null;
  /** 从顶层到直接父簇的簇 id（不含根和自己） */
  chain: string[];
}

export interface SpatialLayout {
  byId: Map<string, Placed>;
  /** 领域、未归类区域、组成关系小簇，按层级从浅到深 */
  clusters: Placed[];
  /** 知识点和已有知识 */
  leaves: Placed[];
  /** 全部顶层簇的外接框 */
  bounds: { x0: number; y0: number; x1: number; y1: number };
}

/**
 * 圆形嵌套布局。同样的结构每次算出同样的坐标，所以不保存坐标。
 * 簇之间的间距按子簇平均半径的比例给：顶层领域之间最宽，越往下越窄，大小领域都有相称的空隙。
 */
export function layoutSpatial(tree: SpatialNode): SpatialLayout {
  const root = hierarchy(tree, (node) => (node.children.length > 0 ? node.children : null));
  const packed = pack<SpatialNode>()
    .radius((node) => (node.data.kind === 'domain' ? EMPTY_DOMAIN_RADIUS : LEAF_RADIUS))
    .padding((node) => {
      if (node.data.kind === 'group') return 4;
      const children = (node.children ?? []) as HierarchyCircularNode<SpatialNode>[];
      const average = children.length > 0 ? children.reduce((sum, c) => sum + (c.r ?? 0), 0) / children.length : 0;
      if (node.depth === 0) return Math.max(110, average * 0.32);
      if (node.depth === 1) return Math.max(40, average * 0.22);
      return Math.max(22, average * 0.16);
    })(root.count());

  const byId = new Map<string, Placed>();
  const clusters: Placed[] = [];
  const leaves: Placed[] = [];
  packed.each((node) => {
    if (node.depth === 0) return;
    const chain = node
      .ancestors()
      .slice(1, -1)
      .map((a) => a.data.id)
      .reverse();
    const placed: Placed = {
      id: node.data.id,
      kind: node.data.kind,
      name: node.data.name,
      x: node.x,
      y: node.y,
      r: node.r,
      depth: node.depth,
      parentId: node.parent && node.parent.depth > 0 ? node.parent.data.id : null,
      chain,
    };
    byId.set(placed.id, placed);
    if (node.data.kind === 'point' || node.data.kind === 'existing') leaves.push(placed);
    else clusters.push(placed);
  });
  clusters.sort((a, b) => a.depth - b.depth);

  const tops = clusters.filter((c) => c.depth === 1);
  const all = tops.length > 0 ? tops : leaves;
  const bounds =
    all.length > 0
      ? {
          x0: Math.min(...all.map((c) => c.x - c.r)),
          y0: Math.min(...all.map((c) => c.y - c.r)),
          x1: Math.max(...all.map((c) => c.x + c.r)),
          y1: Math.max(...all.map((c) => c.y + c.r)),
        }
      : { x0: -100, y0: -100, x1: 100, y1: 100 };
  return { byId, clusters, leaves, bounds };
}

/**
 * 归属变化后的过渡：两次布局都有的节点按 t（0~1）从旧位置移到新位置，新出现的直接在新位置。
 * 知识点从原簇移到新簇，周围的簇随之轻微挪动。
 */
export function blendLayout(from: SpatialLayout, to: SpatialLayout, t: number): SpatialLayout {
  const lerp = (a: number, b: number) => a + (b - a) * t;
  const blend = (node: Placed): Placed => {
    const old = from.byId.get(node.id);
    return old ? { ...node, x: lerp(old.x, node.x), y: lerp(old.y, node.y), r: lerp(old.r, node.r) } : node;
  };
  const clusters = to.clusters.map(blend);
  const leaves = to.leaves.map(blend);
  return {
    byId: new Map([...clusters, ...leaves].map((n) => [n.id, n])),
    clusters,
    leaves,
    bounds: { x0: lerp(from.bounds.x0, to.bounds.x0), y0: lerp(from.bounds.y0, to.bounds.y0), x1: lerp(from.bounds.x1, to.bounds.x1), y1: lerp(from.bounds.y1, to.bounds.y1) },
  };
}
