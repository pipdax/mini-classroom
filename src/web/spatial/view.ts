import { LEAF_RADIUS, type Placed, type SpatialLayout } from './layout';

/**
 * 空间视图的视角与显示规则：平铺不变形；离屏幕中心越远，簇越早合拢到上层领域；
 * 边缘区的合拢簇画成小点，屏幕外的贴在取景框上，始终不消失。只在内容超出屏幕时生效。
 */

export interface Camera {
  /** 屏幕中心对应的世界坐标 */
  x: number;
  y: number;
  /** 缩放：世界单位 → 像素 */
  k: number;
}

export interface Viewport {
  w: number;
  h: number;
}

/** 簇在屏幕上半径超过它时展开 */
export const OPEN_PX = 150;
/** 叶子在屏幕上至少这么大才能看清；此时所有簇都展开 */
const LEAF_VISIBLE_PX = 4;
/** 归一化距离（屏幕中心到边缘为 1）小于它的中心区完全不受影响 */
export const CENTER_ZONE = 0.55;
/** 取景框外圈宽度（像素），屏幕外的小点贴在其中线上 */
export const FRAME_PX = 36;

export interface NodeView {
  x: number;
  y: number;
  /** 该处的显示缩放比例（中心区为 1，越往边缘越小） */
  scale: number;
  /** 归一化距离：对簇取簇上离屏幕中心最近的点 */
  distance: number;
  open: boolean;
  /** 父簇都展开、自己需要被画出 */
  visible: boolean;
  /** 边缘区的合拢簇：画成小点 */
  dot: boolean;
  /** 某个祖先已经画成小点，自己不再单独画 */
  underDot: boolean;
}

export interface Scene {
  camera: Camera;
  viewport: Viewport;
  /** 边缘效应强度：整张图放得下时为 0，超出越多越接近 1 */
  strength: number;
  views: Map<string, NodeView>;
}

const normalizedDistance = (dx: number, dy: number, vp: Viewport) => Math.max(Math.abs(dx) / (vp.w / 2), Math.abs(dy) / (vp.h / 2));

/** 离中心越远显示比例越小；中心区不受影响；强度为 0 时处处为 1 */
export function falloff(distance: number, strength: number): number {
  const raw = distance <= CENTER_ZONE ? 1 : Math.max(0.06, 1 - (distance - CENTER_ZONE) / 0.55) ** 2;
  return 1 - strength * (1 - raw);
}

/** 内容超出屏幕的程度 → 边缘效应强度 */
export function edgeStrength(bounds: SpatialLayout['bounds'], camera: Camera, vp: Viewport): number {
  const overflow = Math.max(((bounds.x1 - bounds.x0) * camera.k) / vp.w, ((bounds.y1 - bounds.y0) * camera.k) / vp.h);
  return Math.min(1, Math.max(0, (overflow - 1) / 0.6));
}

/** 屏幕外的点沿着从中心出发的方向，贴到取景框的中线上 */
export function clampToFrame(x: number, y: number, vp: Viewport): [number, number] {
  const inset = FRAME_PX / 2;
  const dx = x - vp.w / 2;
  const dy = y - vp.h / 2;
  const m = Math.max(Math.abs(dx) / (vp.w / 2 - inset), Math.abs(dy) / (vp.h / 2 - inset));
  return m > 1 ? [vp.w / 2 + dx / m, vp.h / 2 + dy / m] : [x, y];
}

const isOpen = (node: Placed, view: Pick<NodeView, 'scale'>, k: number) => {
  const local = k * view.scale;
  return node.r * local > OPEN_PX || LEAF_RADIUS * local >= LEAF_VISIBLE_PX;
};

/** 计算此刻每个簇和叶子的显示状态 */
export function sceneOf(layout: SpatialLayout, camera: Camera, vp: Viewport): Scene {
  const strength = edgeStrength(layout.bounds, camera, vp);
  const views = new Map<string, NodeView>();
  const toScreen = (n: Placed) => [vp.w / 2 + (n.x - camera.x) * camera.k, vp.h / 2 + (n.y - camera.y) * camera.k] as const;

  for (const c of layout.clusters) {
    const [x, y] = toScreen(c);
    const dx = x - vp.w / 2;
    const dy = y - vp.h / 2;
    const dist = Math.hypot(dx, dy);
    const shrink = dist > 1e-6 ? Math.max(0, dist - c.r * camera.k) / dist : 0;
    const distance = normalizedDistance(dx * shrink, dy * shrink, vp);
    const scale = falloff(distance, strength);
    const parent = c.parentId ? views.get(c.parentId) : undefined;
    const visible = !parent || (parent.visible && parent.open);
    const underDot = !!parent && (parent.dot || parent.underDot);
    const open = isOpen(c, { scale }, camera.k);
    const dot = strength > 0 && !underDot && !open && distance >= CENTER_ZONE;
    const [px, py] = dot ? clampToFrame(x, y, vp) : [x, y];
    views.set(c.id, { x: px, y: py, scale, distance, open, visible, dot, underDot });
  }
  for (const leaf of layout.leaves) {
    const [x, y] = toScreen(leaf);
    const distance = normalizedDistance(x - vp.w / 2, y - vp.h / 2, vp);
    const parent = leaf.parentId ? views.get(leaf.parentId) : undefined;
    views.set(leaf.id, {
      x,
      y,
      scale: falloff(distance, strength),
      distance,
      open: false,
      visible: !parent || (parent.visible && parent.open),
      dot: false,
      underDot: !!parent && (parent.dot || parent.underDot),
    });
  }
  return { camera, viewport: vp, strength, views };
}

/** 此刻代表一个叶子的显示单元：它所在的、已合拢的最外层簇，或它自己 */
export function representative(layout: SpatialLayout, scene: Scene, leafId: string): Placed {
  const leaf = layout.byId.get(leafId)!;
  for (const id of leaf.chain) {
    const view = scene.views.get(id)!;
    if (!view.open) return layout.byId.get(id)!;
  }
  return leaf;
}

/** 让一个外接框完整落在屏幕里 */
export function fitBox(box: { x0: number; y0: number; x1: number; y1: number }, vp: Viewport, pad = 0.88): Camera {
  const k = Math.min(vp.w / Math.max(40, box.x1 - box.x0), vp.h / Math.max(40, box.y1 - box.y0)) * pad;
  return { x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2, k };
}

/** 整张图比屏幕小时自动居中；放大时不能把视野拖离整张图太远 */
export function constrainCamera(camera: Camera, bounds: SpatialLayout['bounds'], vp: Viewport): Camera {
  const slack = 0.5;
  const axis = (value: number, lo: number, hi: number, half: number) => {
    const min = lo + half * (1 - slack);
    const max = hi - half * (1 - slack);
    return min > max ? (lo + hi) / 2 : Math.min(max, Math.max(min, value));
  };
  return {
    k: camera.k,
    x: axis(camera.x, bounds.x0, bounds.x1, vp.w / 2 / camera.k),
    y: axis(camera.y, bounds.y0, bounds.y1, vp.h / 2 / camera.k),
  };
}

export interface LabelCandidate {
  key: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** 越小越优先 */
  priority: number;
}

/** 标签：不重叠优先。按优先级逐个放，与已放的重叠或超出画面就放弃 */
export function placeLabels(candidates: LabelCandidate[], vp: Viewport): LabelCandidate[] {
  const placed: LabelCandidate[] = [];
  const boxes: Array<[number, number, number, number]> = [];
  for (const label of [...candidates].sort((a, b) => a.priority - b.priority)) {
    const box: [number, number, number, number] = [label.x - label.width / 2 - 3, label.y - label.height / 2, label.x + label.width / 2 + 3, label.y + label.height / 2];
    if (box[0] < 0 || box[1] < 0 || box[2] > vp.w || box[3] > vp.h) continue;
    if (boxes.some((b) => !(box[2] < b[0] || box[0] > b[2] || box[3] < b[1] || box[1] > b[3]))) continue;
    boxes.push(box);
    placed.push(label);
  }
  return placed;
}
