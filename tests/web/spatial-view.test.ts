import { describe, expect, it } from 'vitest';
import { buildSpatialTree } from '../../src/domain/spatial';
import { LEAF_RADIUS, blendLayout, layoutSpatial } from '../../src/web/spatial/layout';
import {
  CENTER_ZONE,
  FRAME_PX,
  clampToFrame,
  constrainCamera,
  edgeStrength,
  falloff,
  fitBox,
  placeLabels,
  representative,
  sceneOf,
} from '../../src/web/spatial/view';

/** 三个顶层领域，各有两个子领域，每个子领域 8 个知识点 */
function sampleLayout() {
  const domains = [] as Array<{ id: string; parentId: string | null; name: string }>;
  const items = [] as Array<{ id: string; kind: 'point'; title: string; domainId: string }>;
  for (const top of ['T1', 'T2', 'T3']) {
    domains.push({ id: top, parentId: null, name: top });
    for (const sub of ['a', 'b']) {
      const id = `${top}${sub}`;
      domains.push({ id, parentId: top, name: id });
      for (let i = 0; i < 8; i++) items.push({ id: `${id}-${i}`, kind: 'point', title: `${id}-${i}`, domainId: id });
    }
  }
  return layoutSpatial(buildSpatialTree(domains, items));
}

const VP = { w: 1200, h: 800 };

describe('布局', () => {
  it('同样的结构每次得到同样的坐标（不需要保存坐标）', () => {
    const a = sampleLayout();
    const b = sampleLayout();
    expect([...a.byId.values()].map((n) => [n.id, n.x, n.y, n.r])).toEqual([...b.byId.values()].map((n) => [n.id, n.x, n.y, n.r]));
  });

  it('叶子半径固定，簇包含它的全部子节点，顶层领域之间互不重叠', () => {
    const layout = sampleLayout();
    for (const leaf of layout.leaves) expect(leaf.r).toBe(LEAF_RADIUS);
    for (const node of layout.byId.values()) {
      if (!node.parentId) continue;
      const parent = layout.byId.get(node.parentId)!;
      expect(Math.hypot(node.x - parent.x, node.y - parent.y) + node.r).toBeLessThanOrEqual(parent.r + 1e-6);
    }
    const tops = layout.clusters.filter((c) => c.depth === 1);
    tops.forEach((a, i) => tops.slice(i + 1).forEach((b) => expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.r + b.r)));
  });

  it('叶子记录从顶层到父簇的完整链条', () => {
    expect(sampleLayout().byId.get('T2b-3')!.chain).toEqual(['T2', 'T2b']);
  });

  it('归属变化的过渡：开始时在旧位置，结束时在新位置，中途在两者之间；新出现的节点直接在新位置', () => {
    const domains = [
      { id: 'A', parentId: null, name: 'A' },
      { id: 'B', parentId: null, name: 'B' },
    ];
    const items = (pDomain: string) => [
      { id: 'p', kind: 'point' as const, title: 'p', domainId: pDomain },
      { id: 'a1', kind: 'point' as const, title: 'a1', domainId: 'A' },
      { id: 'b1', kind: 'point' as const, title: 'b1', domainId: 'B' },
    ];
    const before = layoutSpatial(buildSpatialTree(domains, items('A')));
    const after = layoutSpatial(buildSpatialTree([...domains, { id: 'C', parentId: null, name: 'C' }], items('B')));
    const at = (t: number) => blendLayout(before, after, t).byId.get('p')!;
    expect([at(0).x, at(0).y]).toEqual([before.byId.get('p')!.x, before.byId.get('p')!.y]);
    expect([at(1).x, at(1).y]).toEqual([after.byId.get('p')!.x, after.byId.get('p')!.y]);
    expect(at(0.5).x).toBeCloseTo((before.byId.get('p')!.x + after.byId.get('p')!.x) / 2);
    expect(blendLayout(before, after, 0.3).byId.get('C')).toEqual(after.byId.get('C'));
    expect(at(1).chain).toEqual(['B']);
  });
});

describe('边缘效应', () => {
  it('整张图放得下时强度为 0，处处不缩小、不合并成小点', () => {
    const layout = sampleLayout();
    const camera = fitBox(layout.bounds, VP);
    expect(edgeStrength(layout.bounds, camera, VP)).toBe(0);
    const scene = sceneOf(layout, camera, VP);
    expect([...scene.views.values()].every((v) => v.scale === 1 && !v.dot)).toBe(true);
  });

  it('中心区不受影响，越往外显示比例越小，且不会降到 0（内容不消失）', () => {
    expect(falloff(0, 1)).toBe(1);
    expect(falloff(CENTER_ZONE, 1)).toBe(1);
    expect(falloff(0.8, 1)).toBeLessThan(falloff(0.7, 1));
    expect(falloff(5, 1)).toBeGreaterThan(0);
  });

  it('放大到一个领域后，屏幕外的顶层领域合拢成小点并贴在取景框上', () => {
    const layout = sampleLayout();
    const t1 = layout.byId.get('T1')!;
    const camera = fitBox({ x0: t1.x - t1.r, y0: t1.y - t1.r, x1: t1.x + t1.r, y1: t1.y + t1.r }, VP);
    const scene = sceneOf(layout, camera, VP);
    expect(scene.strength).toBeGreaterThan(0);
    expect(scene.views.get('T1')!.open).toBe(true);
    for (const id of ['T2', 'T3']) {
      const view = scene.views.get(id)!;
      expect(view.dot).toBe(true);
      expect(view.x).toBeGreaterThanOrEqual(FRAME_PX / 2 - 1e-6);
      expect(view.x).toBeLessThanOrEqual(VP.w - FRAME_PX / 2 + 1e-6);
      expect(view.y).toBeGreaterThanOrEqual(FRAME_PX / 2 - 1e-6);
      expect(view.y).toBeLessThanOrEqual(VP.h - FRAME_PX / 2 + 1e-6);
      // 小点里的子领域不再单独画
      expect(scene.views.get(`${id}a`)!.underDot).toBe(true);
    }
    // 远处领域里的知识点由小点代表
    expect(representative(layout, scene, 'T2a-0').id).toBe('T2');
  });

  it('屏幕中心落在一个大簇里时，这个簇不会因为圆心在屏幕外而被合拢', () => {
    const layout = sampleLayout();
    const t1 = layout.byId.get('T1')!;
    // 把视野移到 T1 右边缘附近并放大，T1 的圆心在屏幕外
    const camera = { x: t1.x + t1.r * 0.85, y: t1.y, k: 6 };
    const scene = sceneOf(layout, camera, VP);
    expect(scene.views.get('T1')!.distance).toBe(0);
    expect(scene.views.get('T1')!.open).toBe(true);
  });

  it('取景框只改变屏幕外的点，屏幕内的保持原位', () => {
    expect(clampToFrame(600, 400, VP)).toEqual([600, 400]);
    const [x, y] = clampToFrame(5000, 400, VP);
    expect(x).toBeCloseTo(VP.w - FRAME_PX / 2);
    expect(y).toBeCloseTo(400);
  });
});

describe('视角约束', () => {
  const bounds = { x0: 0, y0: 0, x1: 1000, y1: 600 };
  it('整张图比屏幕小时回到中心，缩小后总能恢复总览', () => {
    expect(constrainCamera({ x: 5000, y: -3000, k: 0.5 }, bounds, VP)).toEqual({ x: 500, y: 300, k: 0.5 });
  });
  it('放大时可以平移，但视野中心不能离开整张图太远', () => {
    const moved = constrainCamera({ x: 5000, y: 300, k: 4 }, bounds, VP);
    expect(moved.x).toBeLessThanOrEqual(1000);
    expect(constrainCamera({ x: 400, y: 300, k: 4 }, bounds, VP)).toEqual({ x: 400, y: 300, k: 4 });
  });
});

describe('标签', () => {
  const label = (key: string, x: number, y: number, priority: number) => ({ key, text: key, x, y, width: 60, height: 14, priority });
  it('不重叠优先：重叠时只保留优先级高的', () => {
    const placed = placeLabels([label('低', 100, 100, 5), label('高', 110, 102, 1), label('远处', 400, 400, 9)], VP);
    expect(placed.map((l) => l.key)).toEqual(['高', '远处']);
  });
  it('超出画面的标签不画', () => {
    expect(placeLabels([label('边上', 10, 100, 1)], VP)).toEqual([]);
  });
});
