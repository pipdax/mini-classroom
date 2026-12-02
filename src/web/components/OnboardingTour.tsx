import { useLayoutEffect, useRef, useState } from 'react';
import { getTourExitGeometry, getTourLayout, TOUR_STEPS } from '../onboarding';
import { Icon } from './Icon';

const HELP_PULSE_ID = 'onboarding-help-pulse';

/** 原生模态框隔离背景操作，聚光遮罩只展示当前步骤的真实入口。 */
export function OnboardingTour({ index, closing, onChange, onClose, onDismiss }: {
  index: number;
  closing: boolean;
  onChange: (index: number) => void;
  onClose: () => void;
  onDismiss: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const veilRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const exitStarted = useRef(false);
  const [layout, setLayout] = useState<ReturnType<typeof getTourLayout>>({ spotlight: null, card: { left: 16, top: 16 } });
  const step = TOUR_STEPS[index]!;
  const last = index === TOUR_STEPS.length - 1;

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const help = document.querySelector<HTMLElement>('[data-tour="help"]');
    for (const animation of help?.getAnimations() ?? []) {
      if (animation.id === HELP_PULSE_ID) animation.cancel();
    }
    const previousFocus = document.activeElement;
    const { scrollX, scrollY } = window;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.showModal();
    return () => {
      dialog.close();
      document.body.style.overflow = previousOverflow;
      if (!exitStarted.current) window.scrollTo({ left: scrollX, top: scrollY, behavior: 'instant' });
      const returnFocus = !exitStarted.current && previousFocus instanceof HTMLElement && previousFocus !== document.body && previousFocus.isConnected
        ? previousFocus : document.querySelector<HTMLElement>('[data-tour="help"]');
      returnFocus?.focus({ preventScroll: true });
    };
  }, []);

  useLayoutEffect(() => {
    if (closing) return;
    const target = document.querySelector<HTMLElement>(`[data-tour="${step.target}"]`);
    const card = cardRef.current!;
    let frame = 0;
    const measure = () => {
      const next = getTourLayout(target?.getBoundingClientRect() ?? null,
        { width: window.innerWidth, height: window.innerHeight }, card.getBoundingClientRect());
      setLayout(next);
      return next;
    };
    const scheduleMeasure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const revealTarget = () => {
      target?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      const next = measure();
      if (!target || step.sidebar || !next.spotlight) return;
      const spot = next.spotlight;
      const overlaps = next.card.left < spot.left + spot.width && next.card.left + card.offsetWidth > spot.left
        && next.card.top < spot.top + spot.height && next.card.top + card.offsetHeight > spot.top;
      if (overlaps) {
        // 窄屏居中后两侧都可能放不下提示，将目标靠近下缘，为提示留出上方空间。
        target.scrollIntoView({ block: 'end', inline: 'nearest', behavior: 'instant' });
        window.scrollBy({ top: 16, behavior: 'instant' });
        measure();
      }
    };
    revealTarget();
    titleRef.current?.focus({ preventScroll: true });
    const observer = new ResizeObserver(scheduleMeasure);
    observer.observe(card);
    observer.observe(document.body);
    if (target) observer.observe(target);
    window.addEventListener('resize', revealTarget);
    window.addEventListener('scroll', scheduleMeasure, true);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', revealTarget);
      window.removeEventListener('scroll', scheduleMeasure, true);
    };
  }, [step, closing]);

  useLayoutEffect(() => {
    if (!closing) return;
    exitStarted.current = true;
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
  }, [closing, onDismiss]);

  return (
    <dialog ref={dialogRef} className="onboarding-tour" aria-labelledby="tour-title" aria-describedby="tour-description"
      onCancel={event => { event.preventDefault(); if (!closing) onClose(); }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          if (!closing) onClose();
          return;
        }
        if (event.key !== 'Tab') return;
        if (closing) { event.preventDefault(); return; }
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
        <div className="tour-spotlight" style={layout.spotlight ?? { left: 0, top: 0, width: 0, height: 0, outline: 'none' }} />
      </div>
      <div ref={cardRef} className="tour-card" style={layout.card} aria-busy={closing}>
        <div className="tour-topline">
          <span className="tour-progress">使用教程 · {index + 1} / {TOUR_STEPS.length}</span>
          <button type="button" className="icon-btn" aria-label="关闭教程" disabled={closing} onClick={onClose}><Icon name="close" /></button>
        </div>
        <h2 id="tour-title" ref={titleRef} tabIndex={-1}>{step.title}</h2>
        <p id="tour-description">{step.description}</p>
        <div className="tour-actions">
          <button type="button" className="btn ghost" disabled={closing} onClick={onClose}>跳过教程</button>
          <div>
            <button type="button" className="btn" disabled={closing || index === 0} onClick={() => onChange(index - 1)}>上一步</button>
            <button type="button" className="btn primary" disabled={closing} onClick={() => last ? onClose() : onChange(index + 1)}>{last ? '开始使用' : '下一步'}</button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
