import { useLayoutEffect, useRef, useState } from 'react';
import { getTourExitGeometry, getTourLayout, TOUR_STEPS } from '../onboarding';
import { Icon, Mark } from './Icon';

const HELP_PULSE_ID = 'onboarding-help-pulse';

interface StepTransition {
  nextIndex: number;
  phase: 'leaving' | 'waiting' | 'entering';
  animations: Animation[];
}

/** 原生模态框隔离背景操作，聚光遮罩只展示当前步骤的真实入口。 */
export function OnboardingTour({ index, ready, closing, onChange, onClose, onDismiss }: {
  index: number;
  ready: boolean;
  closing: boolean;
  onChange: (index: number) => void;
  onClose: () => void;
  onDismiss: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const veilRef = useRef<HTMLDivElement>(null);
  const spotlightRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const stepTransition = useRef<StepTransition | null>(null);
  const [changing, setChanging] = useState(false);
  const [targetFound, setTargetFound] = useState(false);
  const [layout, setLayout] = useState<ReturnType<typeof getTourLayout>>({ spotlight: null, card: { left: 16, top: 16 } });
  const step = TOUR_STEPS[index]!;
  const welcome = step.target === null;
  const last = index === TOUR_STEPS.length - 1;

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const help = document.querySelector<HTMLElement>('[data-tour="help"]');
    for (const animation of help?.getAnimations() ?? []) {
      if (animation.id === HELP_PULSE_ID) animation.cancel();
    }
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.showModal();
    return () => {
      const transition = stepTransition.current;
      stepTransition.current = null;
      transition?.animations.forEach(animation => animation.cancel());
      dialog.close();
      document.body.style.overflow = previousOverflow;
      document.querySelector<HTMLElement>('[data-tour="help"]')?.focus({ preventScroll: true });
    };
  }, []);

  /** 先淡出旧说明和页面，定位完成后再展示新步骤，避免暴露中间跳动。 */
  function changeStep(nextIndex: number) {
    if (stepTransition.current || closing || !ready) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      onChange(nextIndex);
      return;
    }
    const transition: StepTransition = { nextIndex, phase: 'leaving', animations: [] };
    stepTransition.current = transition;
    setChanging(true);
    titleRef.current?.focus({ preventScroll: true });
    const timing: KeyframeAnimationOptions = { duration: 120, easing: 'ease-in', fill: 'forwards' };
    transition.animations.push(
      cardRef.current!.animate([{ opacity: 1, transform: 'translateY(0)' }, { opacity: 0, transform: 'translateY(-6px)' }], timing),
      spotlightRef.current!.animate([
        { backgroundColor: 'rgb(17 24 21 / 0%)', outlineColor: 'var(--accent)' },
        { backgroundColor: 'rgb(17 24 21 / 62%)', outlineColor: 'transparent' },
      ], timing),
    );
    const page = document.querySelector<HTMLElement>('.app, .starmap-page');
    if (page) transition.animations.push(page.animate([{ opacity: 1 }, { opacity: 0 }], timing));
    void Promise.allSettled(transition.animations.map(animation => animation.finished)).then(() => {
      if (stepTransition.current !== transition) return;
      transition.phase = 'waiting';
      onChange(nextIndex);
    });
  }

  function requestClose() {
    const transition = stepTransition.current;
    stepTransition.current = null;
    transition?.animations.forEach(animation => animation.cancel());
    setChanging(false);
    onClose();
  }

  useLayoutEffect(() => {
    if (closing) return;
    const card = cardRef.current!;
    const centerCard = () => setLayout(getTourLayout(null, { width: window.innerWidth, height: window.innerHeight }, card.getBoundingClientRect()));
    if (!ready) {
      setTargetFound(false);
      centerCard();
      return;
    }
    if (step.target === null) {
      centerCard();
      titleRef.current?.focus({ preventScroll: true });
      const observer = new ResizeObserver(centerCard);
      observer.observe(card);
      window.addEventListener('resize', centerCard);
      return () => {
        observer.disconnect();
        window.removeEventListener('resize', centerCard);
      };
    }
    let target: HTMLElement | null = null;
    let frame = 0;
    const observer = new ResizeObserver(scheduleUpdate);
    const measure = () => {
      const next = getTourLayout(target?.getBoundingClientRect() ?? null,
        { width: window.innerWidth, height: window.innerHeight }, card.getBoundingClientRect());
      setLayout(next);
      return next;
    };
    const overlapsTarget = (next: ReturnType<typeof getTourLayout>) => {
      const spot = next.spotlight;
      if (!spot) return false;
      return next.card.left < spot.left + spot.width && next.card.left + card.offsetWidth > spot.left
        && next.card.top < spot.top + spot.height && next.card.top + card.offsetHeight > spot.top;
    };
    const revealTarget = () => {
      target?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      const next = measure();
      if (!target || !overlapsTarget(next)) return;
      // 先在目标上方留出空间；页面已到顶时，改在下方留空间并避开手机顶栏。
      target.scrollIntoView({ block: 'end', inline: 'nearest', behavior: 'instant' });
      window.scrollBy({ top: 16, behavior: 'instant' });
      if (!overlapsTarget(measure())) return;
      target.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' });
      const topbarHeight = document.querySelector('.topbar')?.getBoundingClientRect().height ?? 0;
      window.scrollBy({ top: -(topbarHeight + 16), behavior: 'instant' });
      measure();
    };

    function updateTarget() {
      let next = document.querySelector<HTMLElement>(`[data-tour="${step.target}"]`);
      const rect = next?.getBoundingClientRect();
      if (!rect?.width || !rect.height) next = null;
      if (next !== target) {
        if (target) observer.unobserve(target);
        target = next;
        if (target) observer.observe(target);
        revealTarget();
      } else measure();
      setTargetFound(target !== null);
    }

    function scheduleUpdate() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(updateTarget);
    }

    updateTarget();
    titleRef.current?.focus({ preventScroll: true });
    observer.observe(card);
    observer.observe(document.body);
    // 设置区域在接口返回后才出现；只观察页面内容，不观察教程自身的定位变化。
    const content = document.querySelector('main.canvas, .starmap-page');
    const changes = new MutationObserver(scheduleUpdate);
    if (content) changes.observe(content, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
    window.addEventListener('resize', revealTarget);
    window.addEventListener('scroll', scheduleUpdate, true);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      changes.disconnect();
      window.removeEventListener('resize', revealTarget);
      window.removeEventListener('scroll', scheduleUpdate, true);
    };
  }, [step, ready, closing]);

  useLayoutEffect(() => {
    const transition = stepTransition.current;
    if (!transition || transition.phase !== 'waiting' || transition.nextIndex !== index || !ready || closing) return;
    transition.phase = 'entering';
    const outgoing = transition.animations;
    transition.animations = [];
    const page = document.querySelector<HTMLElement>('.app, .starmap-page');
    // 新页面可能是另一个全屏容器，绘制前先隐藏它，再逐渐展示。
    if (page) transition.animations.push(page.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: 'ease-out' }));
    const frame = requestAnimationFrame(() => {
      if (stepTransition.current !== transition) return;
      // 等本轮布局提交，让卡片与高亮在不可见时到达最终位置。
      const timing: KeyframeAnimationOptions = { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' };
      transition.animations.push(
        cardRef.current!.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'translateY(0)' }], timing),
        spotlightRef.current!.animate([
          { backgroundColor: 'rgb(17 24 21 / 62%)', outlineColor: 'transparent' },
          { backgroundColor: 'rgb(17 24 21 / 0%)', outlineColor: 'var(--accent)' },
        ], timing),
      );
      outgoing.forEach(animation => animation.cancel());
      void Promise.allSettled(transition.animations.map(animation => animation.finished)).then(() => {
        if (stepTransition.current !== transition) return;
        stepTransition.current = null;
        setChanging(false);
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      // rAF 尚未执行时，关闭或离页也不能遗留旧页面的透明状态。
      outgoing.forEach(animation => animation.cancel());
    };
  }, [index, ready, closing]);

  useLayoutEffect(() => {
    if (!closing || !ready) return;
    const help = document.querySelector<HTMLElement>('[data-tour="help"]');
    const card = cardRef.current!;
    const veil = veilRef.current!;
    titleRef.current?.focus({ preventScroll: true });
    // 手机菜单已收起；先把落点带回视野，退出后保持在这里，避免再次滚走。
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    const target = help?.getBoundingClientRect();
    const source = card.getBoundingClientRect();
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!help || !target?.width || !target.height || !source.width || !source.height || reducedMotion) {
      onDismiss();
      return;
    }

    const motion = getTourExitGeometry(source, target, { width: window.innerWidth, height: window.innerHeight });
    const timing: KeyframeAnimationOptions = { duration: 520, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'forwards' };
    const cardAnimation = card.animate([
      { transform: 'translate(0, 0) scale(1)', opacity: 1 },
      { offset: 0.75, opacity: 1 },
      { transform: `translate(${motion.translateX}px, ${motion.translateY}px) scale(${motion.scale})`, opacity: 0 },
    ], timing);
    const veilAnimation = veil.animate([
      { clipPath: `circle(${motion.radius}px at ${motion.centerX}px ${motion.centerY}px)`, opacity: 1 },
      { clipPath: `circle(${target.width / 2}px at ${motion.centerX}px ${motion.centerY}px)`, opacity: 0 },
    ], timing);
    let cancelled = false;
    // 动画被外部取消时也允许正常退出；组件卸载则只清理，不再回写状态。
    void Promise.allSettled([cardAnimation.finished, veilAnimation.finished]).then(() => {
      if (cancelled) return;
      const pulse = help.animate([
        { outline: '2px solid var(--accent)', outlineOffset: '2px' },
        { outline: '2px solid transparent', outlineOffset: '10px' },
      ], { duration: 500, easing: 'ease-out' });
      pulse.id = HELP_PULSE_ID;
      onDismiss();
    });
    return () => {
      cancelled = true;
      cardAnimation.cancel();
      veilAnimation.cancel();
    };
  }, [closing, ready, onDismiss]);

  return (
    <dialog ref={dialogRef} className="onboarding-tour" aria-labelledby="tour-title" aria-describedby="tour-description"
      onCancel={event => { event.preventDefault(); if (!closing) requestClose(); }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          if (!closing) requestClose();
          return;
        }
        if (event.key !== 'Tab') return;
        if (closing || changing) { event.preventDefault(); return; }
        const buttons = cardRef.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
        const firstButton = buttons[0]!;
        const lastButton = buttons[buttons.length - 1]!;
        if (event.shiftKey && (document.activeElement === firstButton || document.activeElement === titleRef.current)) {
          event.preventDefault();
          lastButton.focus();
        } else if (!event.shiftKey && document.activeElement === lastButton) {
          event.preventDefault();
          firstButton.focus();
        }
      }}>
      <div ref={veilRef} className="tour-veil" aria-hidden="true">
        <div ref={spotlightRef} className="tour-spotlight" style={layout.spotlight ?? { left: 0, top: 0, width: 0, height: 0, outline: 'none' }} />
      </div>
      <div ref={cardRef} className={`tour-card${welcome ? ' tour-welcome' : ''}`} style={layout.card} aria-busy={closing || changing || !ready}>
        <div className="tour-topline">
          {welcome ? <span className="tour-welcome-brand"><Mark />微课堂</span> : <span className="tour-progress">使用教程 · {index} / {TOUR_STEPS.length - 1}</span>}
          <button type="button" className="icon-btn" aria-label="关闭教程" disabled={closing} onClick={requestClose}><Icon name="close" /></button>
        </div>
        <h2 id="tour-title" ref={titleRef} tabIndex={-1}>{step.title}</h2>
        <p id="tour-description">{step.description}</p>
        {!welcome && !closing && (!ready || !targetFound) && <p className="tour-location-note" role="status">{ready ? '该区域尚未显示，内容载入后会自动定位。也可以继续或退出教程。' : '正在打开对应页面…'}</p>}
        <div className="tour-actions">
          <button type="button" className="btn ghost" disabled={closing} onClick={requestClose}>{welcome ? '暂时跳过' : '跳过教程'}</button>
          <div>
            {!welcome && <button type="button" className="btn" disabled={closing || changing || !ready} onClick={() => changeStep(index - 1)}>上一步</button>}
            <button type="button" className="btn primary" disabled={closing || changing || !ready} onClick={() => last ? requestClose() : changeStep(index + 1)}>{welcome ? '开始了解' : last ? '开始使用' : '下一步'}</button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
