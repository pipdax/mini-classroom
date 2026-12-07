import { type PointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import type { CognitiveMap } from '../api';
import { blendLayout } from '../spatial/layout';
import { type SpatialModel, buildSpatialModel } from '../spatial/model';
import { type Palette, type RenderStats, readPalette, renderFrame } from '../spatial/render';
import { type Camera, type Scene, type Viewport, constrainCamera, fitBox, representative, sceneOf } from '../spatial/view';
import { UNASSIGNED_ID } from '../../domain/spatial';

/** 需要视角飞过去的目标：知识点或领域；nonce 变化时才触发，同一目标可以重复飞 */
export interface FocusRequest {
  id: string;
  nonce: number;
}

interface Props {
  map: CognitiveMap;
  /** 右侧正在查看的知识点或已有知识 */
  selectedLeafId?: string;
  /** 右侧正在查看的领域（或未归类区域） */
  selectedDomainId?: string;
  topicFilter: string | null;
  focus: FocusRequest | null;
  /** 点击知识点或已有知识时调用；点到空白处时为 null */
  onSelectLeaf: (leaf: { kind: 'point' | 'existing'; id: string } | null) => void;
  /** 点击领域（合拢的簇或展开领域的名字）时调用 */
  onSelectDomain: (domainId: string) => void;
}

const IDLE_MS = 4000;
const IDLE_FRAME_MS = 100;
/** 归属变化后知识点移到新簇的过渡时长 */
const MOVE_MS = 700;
const STATUS_TEXT = { future: '未来要学', learning: '在学', learned: '已学' } as const;

/**
 * 认知星图：领域是嵌套的星云，知识点是星。
 * 交互时满帧绘制，空闲 4 秒后降到约 10 帧，页面在后台时浏览器自动停止绘制；
 * 系统设置了“减少动态效果”时只在交互时重绘。
 */
export function SpatialMap({ map, selectedLeafId, selectedDomainId, topicFilter, focus, onSelectLeaf, onSelectDomain }: Props) {
  const model = useMemo(() => buildSpatialModel(map), [map]);
  const boxRef = useRef<HTMLDivElement>(null);
  const baseRef = useRef<HTMLCanvasElement>(null);
  const topRef = useRef<HTMLCanvasElement>(null);
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);

  // 绘制循环读取的可变状态放在 ref 里，避免每次交互都重建循环
  const state = useRef({
    camera: null as Camera | null,
    viewport: { w: 0, h: 0 } as Viewport,
    dpr: 1,
    scene: null as Scene | null,
    palette: null as Palette | null,
    tween: null as { from: Camera; to: Camera; start: number; duration: number } | null,
    hoveredId: null as string | null,
    hoveredClusterId: null as string | null,
    dirty: true,
    lastInteraction: 0,
    selectedId: selectedLeafId ?? null,
    selectedClusterId: selectedDomainId ?? null,
    topicFilter,
    /** 正在显示的模型：归属变化后的过渡期间是新旧布局之间的插值 */
    model,
    /** 最新的模型 */
    target: model,
    transition: null as { from: SpatialModel['layout']; start: number } | null,
    clusterLabels: [] as RenderStats['clusterLabels'],
  });
  const s = state.current;
  const motion = useMemo(() => !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches, []);
  s.selectedId = selectedLeafId ?? null;
  s.selectedClusterId = selectedDomainId ?? null;
  s.topicFilter = topicFilter;
  if (s.target !== model) {
    // 数据更新：有内容换了领域时，从当前显示的位置平滑移到新位置
    if (motion) s.transition = { from: s.model.layout, start: performance.now() };
    s.target = model;
    s.model = model;
  }
  s.dirty = true;

  const flyTo = (target: Camera) => {
    if (!s.camera) return;
    if (!motion) {
      s.camera = target;
      s.dirty = true;
      return;
    }
    s.tween = { from: { ...s.camera }, to: target, start: performance.now(), duration: 750 };
  };

  // 尺寸变化：重设画布像素尺寸；第一次拿到尺寸时取景整张图
  useEffect(() => {
    const box = boxRef.current!;
    const resize = () => {
      const rect = box.getBoundingClientRect();
      s.dpr = Math.min(2, window.devicePixelRatio || 1);
      s.viewport = { w: rect.width, h: rect.height };
      for (const canvas of [baseRef.current!, topRef.current!]) {
        canvas.width = Math.round(rect.width * s.dpr);
        canvas.height = Math.round(rect.height * s.dpr);
      }
      if (!s.camera && rect.width > 0) s.camera = fitBox(s.model.layout.bounds, s.viewport, 0.92);
      s.palette = readPalette(box);
      s.dirty = true;
    };
    const observer = new ResizeObserver(resize);
    observer.observe(box);
    // 外观切换也要重绘；减少动态效果时不能等待下一次鼠标操作。
    const themeObserver = new MutationObserver(() => {
      s.palette = readPalette(box);
      s.dirty = true;
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    resize();
    return () => {
      observer.disconnect();
      themeObserver.disconnect();
    };
  }, []);

  // 绘制循环
  useEffect(() => {
    let frame = 0;
    let lastDraw = 0;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      if (!s.camera || s.viewport.w === 0 || !s.palette) return;
      if (s.tween) {
        const t = Math.min(1, (now - s.tween.start) / s.tween.duration);
        const e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
        const { from, to } = s.tween;
        // 缩放按对数插值，过程更自然
        s.camera = { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, k: Math.exp(Math.log(from.k) + (Math.log(to.k) - Math.log(from.k)) * e) };
        if (t >= 1) s.tween = null;
        s.dirty = true;
        s.lastInteraction = now;
      }
      if (s.transition) {
        const t = Math.min(1, (now - s.transition.start) / MOVE_MS);
        const e = 1 - (1 - t) ** 3;
        s.model = t >= 1 ? s.target : { ...s.target, layout: blendLayout(s.transition.from, s.target.layout, e) };
        if (t >= 1) s.transition = null;
        s.dirty = true;
        s.lastInteraction = now;
      }
      const idle = now - s.lastInteraction > IDLE_MS;
      const interval = motion ? (idle ? IDLE_FRAME_MS : 0) : Number.POSITIVE_INFINITY;
      if (!s.dirty && now - lastDraw < interval) return;
      s.scene = sceneOf(s.model.layout, s.camera, s.viewport);
      const base = baseRef.current!.getContext('2d')!;
      const top = topRef.current!.getContext('2d')!;
      base.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
      top.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
      const stats = renderFrame(base, top, {
        model: s.model,
        scene: s.scene,
        palette: s.palette,
        time: now,
        motion,
        selectedId: s.selectedId,
        hoveredId: s.hoveredId,
        hoveredClusterId: s.hoveredClusterId,
        selectedClusterId: s.selectedClusterId,
        topicFilter: s.topicFilter,
      });
      s.clusterLabels = stats.clusterLabels;
      s.dirty = false;
      lastDraw = now;
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [motion]);

  // 主题筛选：视角缩放到该主题的全部知识点；取消时回到整张图
  const shownTopic = useRef(topicFilter);
  useEffect(() => {
    if (!s.camera || shownTopic.current === topicFilter) return;
    shownTopic.current = topicFilter;
    const leaves = model.layout.leaves.filter((l) => model.leaves.get(l.id)?.topicId === topicFilter);
    if (topicFilter && leaves.length > 0) {
      flyTo(fitBox({ x0: Math.min(...leaves.map((l) => l.x)) - 30, y0: Math.min(...leaves.map((l) => l.y)) - 30, x1: Math.max(...leaves.map((l) => l.x)) + 30, y1: Math.max(...leaves.map((l) => l.y)) + 30 }, s.viewport));
    } else if (!topicFilter) flyTo(fitBox(model.layout.bounds, s.viewport, 0.92));
  }, [topicFilter]);

  // 选中的领域没有展开在眼前时（如从子领域链接跳过来），飞过去
  useEffect(() => {
    if (!selectedDomainId || !s.camera) return;
    const c = model.layout.byId.get(selectedDomainId);
    const view = sceneOf(model.layout, s.camera, s.viewport).views.get(selectedDomainId);
    if (c && !view?.open) flyTo(fitBox({ x0: c.x - c.r, y0: c.y - c.r, x1: c.x + c.r, y1: c.y + c.r }, s.viewport));
  }, [selectedDomainId]);

  // 搜索：飞到知识点所在的领域并选中它，或飞到领域
  useEffect(() => {
    if (!focus || !s.camera) return;
    const node = model.layout.byId.get(focus.id);
    if (!node) return;
    if (node.kind === 'point' || node.kind === 'existing') {
      const parent = node.parentId ? model.layout.byId.get(node.parentId)! : node;
      const k = Math.min(3, Math.max(1, (Math.min(s.viewport.w, s.viewport.h) * 0.42) / parent.r));
      flyTo({ x: (parent.x + node.x) / 2, y: (parent.y + node.y) / 2, k });
      onSelectLeaf({ kind: node.kind, id: node.id });
    } else flyTo(fitBox({ x0: node.x - node.r, y0: node.y - node.r, x1: node.x + node.r, y1: node.y + node.r }, s.viewport));
  }, [focus?.nonce]);

  const touch = () => {
    s.lastInteraction = performance.now();
    s.dirty = true;
  };

  /** 鼠标下的知识点（看得见的），或合拢的簇（含边缘小点） */
  const hitTest = (mx: number, my: number): { pointId: string | null; clusterId: string | null } => {
    const scene = s.scene;
    if (!scene) return { pointId: null, clusterId: null };
    let best: string | null = null;
    let bestDistance = 12;
    for (const leaf of s.model.layout.leaves) {
      if (representative(s.model.layout, scene, leaf.id) !== leaf) continue;
      const view = scene.views.get(leaf.id)!;
      const d = Math.hypot(view.x - mx, view.y - my);
      if (d < bestDistance) {
        bestDistance = d;
        best = leaf.id;
      }
    }
    if (best) return { pointId: best, clusterId: null };
    // 展开着的领域通过名字选中
    const label = s.clusterLabels.find((l) => mx >= l.x0 && mx <= l.x1 && my >= l.y0 && my <= l.y1);
    if (label) return { pointId: null, clusterId: label.id };
    for (const c of s.model.layout.clusters) {
      const view = scene.views.get(c.id)!;
      if (!view.visible || view.underDot || view.open) continue;
      const radius = view.dot ? 10 : Math.max(10, c.r * scene.camera.k * view.scale);
      if (Math.hypot(view.x - mx, view.y - my) < radius) return { pointId: null, clusterId: c.id };
    }
    return { pointId: null, clusterId: null };
  };

  const drag = useRef<{ x: number; y: number; camera: Camera; moved: boolean } | null>(null);
  const local = (e: { clientX: number; clientY: number }) => {
    const rect = boxRef.current!.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top] as const;
  };

  const onPointerDown = (e: PointerEvent) => {
    if (!s.camera) return;
    drag.current = { x: e.clientX, y: e.clientY, camera: { ...s.camera }, moved: false };
    (e.target as Element).setPointerCapture(e.pointerId);
    s.tween = null;
  };
  const onPointerMove = (e: PointerEvent) => {
    const [mx, my] = local(e);
    const d = drag.current;
    if (d && s.camera) {
      const dx = e.clientX - d.x;
      const dy = e.clientY - d.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
      s.camera = constrainCamera({ x: d.camera.x - dx / s.camera.k, y: d.camera.y - dy / s.camera.k, k: s.camera.k }, s.model.layout.bounds, s.viewport);
      touch();
      return;
    }
    const hit = hitTest(mx, my);
    if (hit.pointId !== s.hoveredId || hit.clusterId !== s.hoveredClusterId) {
      s.hoveredId = hit.pointId;
      s.hoveredClusterId = hit.clusterId;
      touch();
    }
    setTip(tipFor(hit, mx, my));
  };
  const onPointerUp = (e: PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (d?.moved) return;
    const [mx, my] = local(e);
    const hit = hitTest(mx, my);
    if (hit.pointId) {
      const leaf = s.model.leaves.get(hit.pointId);
      if (leaf) onSelectLeaf({ kind: leaf.kind, id: leaf.id });
    } else if (hit.clusterId) {
      const c = s.model.layout.byId.get(hit.clusterId)!;
      // 合拢的簇先飞进去；领域和未归类区域同时在右侧显示详情，组成关系小簇只飞进去
      if (!s.scene?.views.get(c.id)?.open) flyTo(fitBox({ x0: c.x - c.r, y0: c.y - c.r, x1: c.x + c.r, y1: c.y + c.r }, s.viewport));
      if (c.kind === 'domain' || c.id === UNASSIGNED_ID) onSelectDomain(c.id);
    } else onSelectLeaf(null);
  };
  const onPointerLeave = () => {
    s.hoveredId = null;
    s.hoveredClusterId = null;
    setTip(null);
    touch();
  };

  // 滚轮缩放：以鼠标位置为锚点
  useEffect(() => {
    const box = boxRef.current!;
    const onWheel = (e: WheelEvent) => {
      if (!s.camera) return;
      e.preventDefault();
      s.tween = null;
      const [mx, my] = local(e);
      const fx = mx - s.viewport.w / 2;
      const fy = my - s.viewport.h / 2;
      const anchor = { x: s.camera.x + fx / s.camera.k, y: s.camera.y + fy / s.camera.k };
      const k = Math.min(40, Math.max(0.03, s.camera.k * Math.exp(-e.deltaY * 0.0015)));
      s.camera = constrainCamera({ x: anchor.x - fx / k, y: anchor.y - fy / k, k }, s.model.layout.bounds, s.viewport);
      touch();
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    return () => box.removeEventListener('wheel', onWheel);
  }, []);

  function tipFor(hit: { pointId: string | null; clusterId: string | null }, x: number, y: number) {
    if (hit.pointId) {
      const info = s.model.leaves.get(hit.pointId)!;
      if (info.kind === 'existing') return { x, y, text: `${info.title} · 已有知识 · 点击查看` };
      const parts = [info.title, info.status ? STATUS_TEXT[info.status] : ''];
      if (info.status !== 'future') parts.push(`此刻约记得 ${Math.round(info.recall * 100)}%`);
      if (info.due) parts.push('今天到期');
      if (info.onEdge) parts.push('下一步可学');
      return { x, y, text: parts.filter(Boolean).join(' · ') };
    }
    if (hit.clusterId) {
      const c = s.model.layout.byId.get(hit.clusterId)!;
      const info = s.model.clusters.get(hit.clusterId)!;
      const action = s.scene?.views.get(c.id)?.open ? '点击查看领域' : '点击展开';
      return { x, y, text: `${c.name} · ${info.leafIds.length} 项${info.dueCount ? ` · ${info.dueCount} 个到期` : ''} · ${action}` };
    }
    return null;
  }

  return (
    <div ref={boxRef} className="spatial-map" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerLeave={onPointerLeave}>
      <canvas ref={baseRef} aria-label="认知星图" role="img" />
      <canvas ref={topRef} aria-hidden="true" className="spatial-top" />
      {tip && (
        <div className="spatial-tip" style={{ left: tip.x + 14, top: tip.y + 14 }}>
          {tip.text}
        </div>
      )}
      <div className="spatial-legend" aria-hidden="true">
        <span><i className="lg-star" />在学 / 已学，越浓越记得</span>
        <span><i className="lg-star ring" />已学（保持阶段）</span>
        <span><i className="lg-due" />今天到期</span>
        <span><i className="lg-edge">✕</i>下一步可学</span>
        <span><i className="lg-dust" />未来要学</span>
        <span><i className="lg-hollow" />已有知识</span>
      </div>
    </div>
  );
}
