import { type LearningStatus, type SpatialItem, buildSpatialTree, importanceOf, learningStatus } from '../../domain/spatial';
import type { Stage } from '../../domain/memory';
import type { CognitiveMap } from '../api';
import { type SpatialLayout, layoutSpatial } from './layout';

/** 空间视图里一个叶子的显示信息 */
export interface LeafInfo {
  id: string;
  kind: 'point' | 'existing';
  title: string;
  topicId: string | null;
  stage: Stage | null;
  status: LearningStatus | null;
  mastery: number;
  /** 此刻还记得的概率；没有复习卡片时按阶段给一个保守值 */
  recall: number;
  due: boolean;
  onEdge: boolean;
  importance: number;
}

/** 一个簇的汇总：用于星云浓淡、小点大小、到期提示和名字优先级 */
export interface ClusterInfo {
  leafIds: string[];
  mastery: number;
  dueCount: number;
  importance: number;
}

export interface SpatialModel {
  layout: SpatialLayout;
  leaves: Map<string, LeafInfo>;
  clusters: Map<string, ClusterInfo>;
  /** 前置关系 [前置, 后续]，只含图上都存在的知识点 */
  prerequisites: Array<[string, string]>;
  prerequisitesOf: Map<string, string[]>;
  dependentsOf: Map<string, string[]>;
  confusablesOf: Map<string, string[]>;
}

const recallWithoutCard = (stage: Stage) => (stage === 'inferred' ? 0.6 : stage === 'understand' ? 0.45 : 0);

/**
 * 把认知地图数据组织成空间视图：选择不学的知识点不进图；
 * 知识点按主题形成先后、再按主题内顺序排列，已有知识按添加先后排在后面，保证布局稳定。
 */
export function buildSpatialModel(map: CognitiveMap): SpatialModel {
  const topicOrder = new Map(map.topics.map((t, i) => [t.id, i]));
  const points = map.points
    .map((p, index) => ({ p, index }))
    .filter(({ p }) => !p.excluded)
    .sort((a, b) => (topicOrder.get(a.p.topicId) ?? 0) - (topicOrder.get(b.p.topicId) ?? 0) || a.index - b.index)
    .map(({ p }) => p);
  const known = [...map.existingKnowledge].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const present = new Set(points.map((p) => p.id));

  const items: SpatialItem[] = [
    ...points.map((p) => ({ id: p.id, kind: 'point' as const, title: p.title, domainId: p.domainId, partOfIds: p.partOfIds })),
    ...known.map((k) => ({ id: k.id, kind: 'existing' as const, title: k.text, domainId: k.domainId })),
  ];
  const layout = layoutSpatial(buildSpatialTree(map.domains, items));

  const prerequisites: Array<[string, string]> = [];
  const prerequisitesOf = new Map<string, string[]>();
  const dependentsOf = new Map<string, string[]>();
  const confusablesOf = new Map<string, string[]>();
  for (const p of points) {
    const pres = p.prerequisiteIds.filter((id) => present.has(id));
    prerequisitesOf.set(p.id, pres);
    for (const pre of pres) {
      prerequisites.push([pre, p.id]);
      dependentsOf.set(pre, [...(dependentsOf.get(pre) ?? []), p.id]);
    }
    confusablesOf.set(p.id, p.confusableIds.filter((id) => present.has(id)));
  }

  const leaves = new Map<string, LeafInfo>();
  for (const p of points) {
    const status = learningStatus(p.stage);
    leaves.set(p.id, {
      id: p.id,
      kind: 'point',
      title: p.title,
      topicId: p.topicId,
      stage: p.stage,
      status,
      mastery: p.mastery,
      recall: p.retrievability ?? recallWithoutCard(p.stage),
      due: p.due,
      onEdge: p.onEdge,
      importance: importanceOf({ due: p.due, status, onEdge: p.onEdge, dependents: dependentsOf.get(p.id)?.length ?? 0 }),
    });
  }
  for (const k of known) {
    leaves.set(k.id, { id: k.id, kind: 'existing', title: k.text, topicId: null, stage: null, status: null, mastery: 0, recall: 0, due: false, onEdge: false, importance: 0 });
  }

  const clusters = new Map<string, ClusterInfo>();
  for (const c of layout.clusters) clusters.set(c.id, { leafIds: [], mastery: 0, dueCount: 0, importance: 0 });
  for (const leaf of layout.leaves) for (const id of leaf.chain) clusters.get(id)?.leafIds.push(leaf.id);
  for (const info of clusters.values()) {
    const members = info.leafIds.map((id) => leaves.get(id)!).filter((l) => l.kind === 'point');
    info.mastery = members.length > 0 ? members.reduce((sum, l) => sum + l.mastery, 0) / members.length : 0;
    info.dueCount = members.filter((l) => l.due).length;
    info.importance = Math.max(0, ...members.map((l) => l.importance));
  }
  return { layout, leaves, clusters, prerequisites, prerequisitesOf, dependentsOf, confusablesOf };
}
