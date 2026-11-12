import { type AggregatedEdge, UNASSIGNED_ID, aggregateEdges, unlockPath } from '../../domain/spatial';
import type { Placed } from './layout';
import type { SpatialModel } from './model';
import { CENTER_ZONE, FRAME_PX, type LabelCandidate, type NodeView, type Scene, clampToFrame, placeLabels, representative } from './view';

/**
 * 星图画法：知识点是星（越浓越记得、已学带光环），领域是星云并画出领域圈，
 * 未来要学是漂浮的尘，认知边缘是缓慢旋转的星芒，今天到期是呼吸的光晕。
 * 颜色全部取自项目的色彩变量：只用主色的明暗，加一个提示色表示到期。
 */

type Rgb = [number, number, number];

export interface Palette {
  background: string;
  accent: Rgb;
  /** 星的核心色：主色压暗 */
  ink: Rgb;
  /** 今天到期 */
  due: Rgb;
  dust: Rgb;
  text: string;
  muted: string;
  /** 取景框外圈底色 */
  frame: Rgb;
  font: string;
}

const hexToRgb = (hex: string): Rgb => {
  const h = hex.trim().replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)];
};
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [Math.round(a[0] * (1 - t) + b[0] * t), Math.round(a[1] * (1 - t) + b[1] * t), Math.round(a[2] * (1 - t) + b[2] * t)];
const rgba = (c: Rgb, a: number) => `rgba(${c[0]},${c[1]},${c[2]},${Math.max(0, Math.min(1, a))})`;

/** 从页面的 CSS 变量读取配色，保证与项目整体基调一致 */
export function readPalette(el: Element): Palette {
  const css = getComputedStyle(el);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  const background = v('--surface', '#f2f5f2');
  const accent = hexToRgb(v('--accent', '#1b6e66'));
  const text = hexToRgb(v('--text', '#1f201d'));
  const bg = hexToRgb(background);
  return {
    background,
    accent,
    ink: mix(accent, text, 0.35),
    due: hexToRgb(v('--warning', '#92400e')),
    dust: mix(hexToRgb(v('--muted', '#5e605b')), bg, 0.15),
    text: v('--text', '#1f201d'),
    muted: v('--muted', '#5e605b'),
    frame: mix(bg, accent, 0.1),
    font: css.fontFamily,
  };
}

export interface RenderInput {
  model: SpatialModel;
  scene: Scene;
  palette: Palette;
  /** 毫秒时间戳，驱动动效 */
  time: number;
  /** 减少动态效果时为 false：只画静态状态 */
  motion: boolean;
  selectedId: string | null;
  hoveredId: string | null;
  hoveredClusterId: string | null;
  /** 右侧正在查看的领域（或未归类区域） */
  selectedClusterId: string | null;
  topicFilter: string | null;
}

export interface RenderStats {
  labels: number;
  edges: number;
  /** 画出来的簇名字及其范围：点名字可以选中展开着的领域 */
  clusterLabels: { id: string; x0: number; y0: number; x1: number; y1: number }[];
}

const wave = (input: RenderInput, speed: number, seed: number) => (input.motion ? 0.5 + 0.5 * Math.sin(input.time * speed + seed) : 0.6);
const seedOf = (id: string) => {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return ((h >>> 0) % 6283) / 1000;
};

/** 画一帧：底层画布画中心内容和取景框，顶层画布画浮在取景框上的边缘小点和它们的名字 */
export function renderFrame(base: CanvasRenderingContext2D, top: CanvasRenderingContext2D, input: RenderInput): RenderStats {
  const { scene, palette } = input;
  const { w, h } = scene.viewport;
  base.fillStyle = palette.background;
  base.fillRect(0, 0, w, h);
  top.clearRect(0, 0, w, h);

  const dots: Placed[] = [];
  for (const c of input.model.layout.clusters) {
    const view = scene.views.get(c.id)!;
    if (!view.visible || view.underDot) continue;
    if (view.dot) dots.push(c);
    else drawCluster(base, input, c, view);
  }
  const edges = drawDefaultEdges(base, input);
  drawFocusEdges(base, input);
  for (const leaf of input.model.layout.leaves) drawLeaf(base, input, leaf);
  drawFrame(base, input);
  for (const c of dots) drawDot(top, input, c, scene.views.get(c.id)!);
  const labels = drawLabels(base, top, input);
  const clusterLabels = labels
    .filter((l) => input.model.clusters.has(l.key))
    .map((l) => ({ id: l.key, x0: l.x - l.width / 2 - 4, y0: l.y - l.height / 2 - 2, x1: l.x + l.width / 2 + 4, y1: l.y + l.height / 2 + 2 }));
  return { labels: labels.length, edges, clusterLabels };
}

function inTopic(input: RenderInput, id: string): boolean {
  const leaf = input.model.leaves.get(id);
  return !input.topicFilter || leaf?.topicId === input.topicFilter;
}

function drawCluster(ctx: CanvasRenderingContext2D, input: RenderInput, c: Placed, view: NodeView) {
  const { palette, scene } = input;
  const r = c.r * scene.camera.k * view.scale;
  if (r < 3) return;
  const { x, y } = view;
  if (x + r < 0 || x - r > scene.viewport.w || y + r < 0 || y - r > scene.viewport.h) return;
  const info = input.model.clusters.get(c.id)!;
  const neutral = c.id === UNASSIGNED_ID;
  if (!neutral && (r >= 10 || c.depth === 1)) {
    // 星云：浓淡表示这个领域整体的掌握程度
    const a = (c.kind === 'group' ? 0.05 : 0.07) + 0.18 * info.mastery;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r * 1.06);
    g.addColorStop(0, rgba(palette.accent, a * 0.8));
    g.addColorStop(0.75, rgba(palette.accent, a * 0.35));
    g.addColorStop(1, rgba(palette.accent, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r * 1.06, 0, Math.PI * 2);
    ctx.fill();
  }
  // 领域圈：层级越高越清楚，外加一道淡光边
  const hovered = input.hoveredClusterId === c.id;
  const selected = input.selectedClusterId === c.id;
  const strength = selected ? 0.95 : hovered ? 0.6 : c.kind === 'group' ? 0.18 : c.depth === 1 ? 0.42 : c.depth === 2 ? 0.28 : 0.18;
  const color = neutral ? hexToRgb(palette.muted) : palette.accent;
  ctx.strokeStyle = rgba(color, strength * 0.25);
  ctx.lineWidth = c.depth === 1 ? 5 : 3;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = rgba(color, strength);
  ctx.lineWidth = selected ? 2 : c.depth === 1 ? 1.4 : 1;
  if (c.kind === 'group' || neutral) ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
}

/** 合拢在边缘区的簇：一颗带光晕的星，大小随包含的内容多少，有到期内容时外圈呼吸 */
function drawDot(ctx: CanvasRenderingContext2D, input: RenderInput, c: Placed, view: NodeView) {
  const { palette } = input;
  const info = input.model.clusters.get(c.id)!;
  const r = Math.min(7, 2.2 + 1.1 * Math.log2(1 + info.leafIds.length));
  const { x, y } = view;
  ctx.fillStyle = rgba(palette.accent, 0.12 + 0.12 * info.mastery);
  ctx.beginPath();
  ctx.arc(x, y, r * 2.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = rgba(palette.ink, 0.35 + 0.6 * info.mastery);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  const marked = input.hoveredClusterId === c.id || input.selectedClusterId === c.id;
  ctx.strokeStyle = marked ? rgba(palette.ink, 0.9) : rgba(palette.ink, 0.3);
  ctx.lineWidth = input.selectedClusterId === c.id ? 2 : 1;
  ctx.stroke();
  if (info.dueCount > 0) {
    const phase = input.motion ? (input.time * 0.00045 + seedOf(c.id)) % 1 : 0.35;
    ctx.strokeStyle = rgba(palette.due, (1 - phase) * 0.75);
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.arc(x, y, r + 1 + phase * 7, 0, Math.PI * 2);
    ctx.stroke();
  }
}

function drawLeaf(ctx: CanvasRenderingContext2D, input: RenderInput, leaf: Placed) {
  const { scene, palette, model } = input;
  const view = scene.views.get(leaf.id)!;
  if (view.underDot) return;
  const rep = representative(model.layout, scene, leaf.id);
  if (rep !== leaf && scene.views.get(rep.id)!.dot) return;
  const { x, y } = view;
  if (x < -20 || x > scene.viewport.w + 20 || y < -20 || y > scene.viewport.h + 20) return;
  const info = model.leaves.get(leaf.id)!;
  const base = leaf.r * scene.camera.k * view.scale;
  const dim = inTopic(input, leaf.id) ? 1 : 0.12;
  const seed = seedOf(leaf.id);

  if (info.kind === 'existing') {
    // 已有知识：空心点，不参与状态编码
    const r = Math.max(1.6, Math.min(6, base * 0.5));
    ctx.strokeStyle = rgba(palette.ink, 0.55 * dim);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
  } else if (info.status === 'future') {
    const dx = input.motion ? Math.sin(input.time * 0.0005 + seed) * 1.6 : 0;
    const dy = input.motion ? Math.cos(input.time * 0.0004 + seed * 1.3) * 1.6 : 0;
    // 未来要学：漂浮的尘，在真实页面尺寸下也要能看见
    const s = Math.max(1.8, Math.min(2.8, base * 0.32));
    ctx.fillStyle = rgba(palette.dust, (info.onEdge ? 0.7 : 0.5) * dim);
    ctx.fillRect(x + dx - s / 2, y + dy - s / 2, s, s);
    if (info.onEdge) {
      // 认知边缘：缓慢旋转的十字星芒
      const a = (0.25 + 0.5 * wave(input, 0.003, seed)) * dim;
      const len = Math.max(3, Math.min(8, base * 0.9));
      const angle = input.motion ? input.time * 0.0004 + seed : 0;
      ctx.strokeStyle = rgba(palette.accent, a);
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const q of [angle, angle + Math.PI / 2]) {
        ctx.moveTo(x - Math.cos(q) * len, y - Math.sin(q) * len);
        ctx.lineTo(x + Math.cos(q) * len, y + Math.sin(q) * len);
      }
      ctx.stroke();
    }
  } else {
    const r = Math.max(0.9, Math.min(7, base * (0.3 + 0.45 * info.mastery)));
    const a = (0.28 + 0.72 * info.recall) * dim;
    ctx.fillStyle = rgba(palette.accent, a * 0.14);
    ctx.beginPath();
    ctx.arc(x, y, r * 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = rgba(palette.ink, a);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    if (info.status === 'learned') {
      ctx.strokeStyle = rgba(palette.ink, a * 0.5);
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.arc(x, y, r + 2.2, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (info.due) {
      const phase = wave(input, 0.0025, seed);
      ctx.fillStyle = rgba(palette.due, (0.14 + 0.3 * phase) * dim);
      ctx.beginPath();
      ctx.arc(x, y, r * (2.2 + 2.2 * phase), 0, Math.PI * 2);
      ctx.fill();
    }
  }
  if (input.selectedId === leaf.id) {
    ctx.strokeStyle = palette.text;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(7, base), 0, Math.PI * 2);
    ctx.stroke();
  }
}

/** 一个显示单元在屏幕上的位置：屏幕外的贴到取景框上 */
function unitPosition(input: RenderInput, unit: Placed): [number, number] {
  const view = input.scene.views.get(unit.id)!;
  return view.dot ? [view.x, view.y] : clampToFrame(view.x, view.y, input.scene.viewport);
}

function curve(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, bend = 0.12) {
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  ctx.moveTo(x1, y1);
  ctx.quadraticCurveTo(mx - (y2 - y1) * bend, my + (x2 - x1) * bend, x2, y2);
}

function drawDefaultEdges(ctx: CanvasRenderingContext2D, input: RenderInput): number {
  const { model, scene, palette } = input;
  // 叶子领域：跳过组成关系小簇
  const leafDomainOf = (id: string) => [...model.layout.byId.get(id)!.chain].reverse().find((c) => model.layout.byId.get(c)!.kind !== 'group') ?? 'root';
  const edges: AggregatedEdge<Placed>[] = aggregateEdges(model.prerequisites, {
    leafOf: leafDomainOf,
    repOf: (id) => representative(model.layout, scene, id),
    topOf: (id) => model.layout.byId.get(model.layout.byId.get(id)!.chain[0] ?? id)!,
    isRim: (unit) => {
      const view = scene.views.get(unit.id)!;
      return scene.strength > 0 && (view.dot || view.distance >= CENTER_ZONE);
    },
    include: input.topicFilter ? (from, to) => inTopic(input, from) && inTopic(input, to) : undefined,
  });
  for (const { a, b, count } of edges) {
    const [x1, y1] = unitPosition(input, a);
    const [x2, y2] = unitPosition(input, b);
    const rim = Math.min(1, 0.35 + 0.65 * Math.min(scene.views.get(a.id)!.scale, scene.views.get(b.id)!.scale) * 1.5);
    ctx.strokeStyle = rgba(palette.accent, Math.min(0.5, 0.1 + 0.06 * count) * (input.selectedId ? 0.3 : 1) * rim);
    ctx.lineWidth = 0.6 + 0.8 * Math.log2(1 + count);
    ctx.beginPath();
    curve(ctx, x1, y1, x2, y2);
    ctx.stroke();
  }
  return edges.length;
}

/** 选中或悬停一个知识点：一跳以内的前置和后续；选中时再加易混关系和解锁路径 */
function drawFocusEdges(ctx: CanvasRenderingContext2D, input: RenderInput) {
  const { model, scene, palette } = input;
  const focus = input.selectedId ?? input.hoveredId;
  if (!focus || !model.leaves.has(focus) || model.leaves.get(focus)!.kind !== 'point') return;
  const preview = !input.selectedId;
  const line = (from: string, to: string, color: string, width: number, dash: number[], flow: boolean) => {
    const a = representative(model.layout, scene, from);
    const b = representative(model.layout, scene, to);
    if (a === b) return;
    const [x1, y1] = unitPosition(input, a);
    const [x2, y2] = unitPosition(input, b);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dash);
    ctx.lineDashOffset = flow && input.motion ? -input.time * 0.03 : 0;
    ctx.beginPath();
    curve(ctx, x1, y1, x2, y2, 0.08);
    ctx.stroke();
    ctx.setLineDash([]);
  };
  const strength = preview ? 0.35 : 0.85;
  for (const pre of model.prerequisitesOf.get(focus) ?? []) line(pre, focus, rgba(palette.accent, strength), preview ? 1 : 1.6, preview ? [] : [6, 5], !preview);
  for (const next of model.dependentsOf.get(focus) ?? []) line(focus, next, rgba(palette.accent, strength * 0.75), preview ? 1 : 1.3, preview ? [] : [6, 5], !preview);
  if (preview) return;
  for (const other of model.confusablesOf.get(focus) ?? []) line(focus, other, rgba(palette.accent, 0.7), 1.2, [1.5, 4], false);
  const path = unlockPath(
    focus,
    (id) => model.prerequisitesOf.get(id) ?? [],
    (id) => model.leaves.get(id)?.status === 'future',
    (id) => model.leaves.get(id)?.onEdge ?? false,
  );
  for (const [pre, next] of path) line(pre, next, rgba(palette.due, 0.95), 2, [8, 6], true);
}

/** 取景框：中心是一块完全清晰的圆角窗口，外圈是浅色边框区，边缘小点落在框上 */
function drawFrame(ctx: CanvasRenderingContext2D, input: RenderInput) {
  const strength = input.scene.strength;
  if (strength <= 0) return;
  const { w, h } = input.scene.viewport;
  const m = FRAME_PX;
  const radius = 18;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  ctx.roundRect(m, m, w - 2 * m, h - 2 * m, radius);
  ctx.fillStyle = rgba(input.palette.frame, 0.9 * strength);
  ctx.fill('evenodd');
  for (let i = 0; i < 4; i++) {
    ctx.strokeStyle = rgba(input.palette.accent, (0.07 - i * 0.015) * strength);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(m + i * 2, m + i * 2, w - 2 * (m + i * 2), h - 2 * (m + i * 2), radius);
    ctx.stroke();
  }
  ctx.strokeStyle = rgba(input.palette.accent, 0.35 * strength);
  ctx.beginPath();
  ctx.roundRect(m, m, w - 2 * m, h - 2 * m, radius);
  ctx.stroke();
  ctx.restore();
}

interface LabelSpec extends LabelCandidate {
  font: string;
  color: string;
  spacing: string;
  onTop: boolean;
}

const widthCache = new Map<string, number>();

function drawLabels(base: CanvasRenderingContext2D, top: CanvasRenderingContext2D, input: RenderInput): LabelSpec[] {
  const { model, scene, palette } = input;
  const measure = (text: string, font: string, spacing: string) => {
    const key = `${font}|${spacing}|${text}`;
    if (!widthCache.has(key)) {
      base.font = `${font} ${palette.font}`;
      base.letterSpacing = spacing;
      widthCache.set(key, base.measureText(text).width);
    }
    return widthCache.get(key)!;
  };
  const specs: LabelSpec[] = [];
  const add = (key: string, text: string, x: number, y: number, priority: number, font: string, color: string, spacing: string, onTop = false) =>
    specs.push({ key, text, x, y, priority, font, color, spacing, onTop, width: measure(text, font, spacing), height: Number.parseInt(font.match(/(\d+)px/)?.[1] ?? '12', 10) + 4 });

  for (const c of model.layout.clusters) {
    const view = scene.views.get(c.id)!;
    if (!view.visible || view.underDot) continue;
    const info = model.clusters.get(c.id)!;
    if (view.dot) {
      add(c.id, c.name, view.x, view.y + 13, 70 + c.depth * 5 - info.importance / 1e5, '12px', palette.text, '0px', true);
      continue;
    }
    const r = c.r * scene.camera.k * view.scale;
    if (r <= 18) continue;
    const parent = c.parentId ? scene.views.get(c.parentId) : undefined;
    if (parent && !parent.open) {
      // 父簇合拢时，子簇的名字作为第二层显示在父簇里
      if (r > 14) add(c.id, c.name, view.x, view.y + 2, 50 + c.depth * 10 - info.importance / 1e5, '12px', palette.muted, '0px');
      continue;
    }
    const atRim = view.open || r > 60;
    const isGroup = c.kind === 'group';
    add(c.id, c.name, view.x, atRim ? view.y - r + (isGroup ? 12 : 18) : view.y, c.depth * 10 - info.importance / 1e5, isGroup ? '12px' : '600 13px', isGroup ? palette.muted : palette.text, isGroup ? '0px' : '1.5px');
  }
  const pointLabels: LabelSpec[] = [];
  for (const leaf of model.layout.leaves) {
    const view = scene.views.get(leaf.id)!;
    if (representative(model.layout, scene, leaf.id) !== leaf || !inTopic(input, leaf.id)) continue;
    const size = leaf.r * scene.camera.k * view.scale;
    if (size < 3.2 || view.x < 0 || view.x > scene.viewport.w || view.y < 0 || view.y > scene.viewport.h) continue;
    const info = model.leaves.get(leaf.id)!;
    pointLabels.push({
      key: leaf.id,
      text: info.title,
      x: view.x,
      y: view.y + Math.max(9, size) + 9,
      priority: 100 - info.importance / 1e4,
      font: '11px',
      color: palette.muted,
      spacing: '0px',
      onTop: false,
      width: measure(info.title, '11px', '0px'),
      height: 15,
    });
  }
  pointLabels.sort((a, b) => a.priority - b.priority);
  specs.push(...pointLabels.slice(0, 60));
  const hovered = input.hoveredId ? model.leaves.get(input.hoveredId) : undefined;
  if (hovered) {
    const view = scene.views.get(hovered.id)!;
    const size = model.layout.byId.get(hovered.id)!.r * scene.camera.k * view.scale;
    add(`hover:${hovered.id}`, hovered.title, view.x, view.y + Math.max(9, size) + 9, -1, '11px', palette.text, '0px');
  }

  const placed = placeLabels(specs, scene.viewport) as LabelSpec[];
  for (const label of placed) {
    const ctx = label.onTop ? top : base;
    ctx.font = `${label.font} ${palette.font}`;
    ctx.letterSpacing = label.spacing;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = label.onTop ? rgba(palette.frame, 0.9) : palette.background;
    ctx.strokeText(label.text, label.x, label.y);
    ctx.fillStyle = label.color;
    ctx.fillText(label.text, label.x, label.y);
    ctx.letterSpacing = '0px';
  }
  return placed;
}
