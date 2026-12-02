import { useLayoutEffect, useRef, useState } from 'react';
import { getTourLayout, TOUR_STEPS } from '../onboarding';
import { Icon } from './Icon';

/** 原生模态框隔离背景操作，聚光遮罩只展示当前步骤的真实入口。 */
export function OnboardingTour({ index, onChange, onDismiss }: {
  index: number;
  onChange: (index: number) => void;
  onDismiss: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [layout, setLayout] = useState<ReturnType<typeof getTourLayout>>({ spotlight: null, card: { left: 16, top: 16 } });
  const step = TOUR_STEPS[index]!;
  const last = index === TOUR_STEPS.length - 1;

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const previousFocus = document.activeElement;
    const { scrollX, scrollY } = window;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.showModal();
    return () => {
      dialog.close();
      document.body.style.overflow = previousOverflow;
      window.scrollTo({ left: scrollX, top: scrollY, behavior: 'instant' });
      const returnFocus = previousFocus instanceof HTMLElement && previousFocus !== document.body && previousFocus.isConnected
        ? previousFocus : document.querySelector<HTMLElement>('[data-tour="help"]');
      returnFocus?.focus({ preventScroll: true });
    };
  }, []);

  useLayoutEffect(() => {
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
  }, [step]);

  return (
    <dialog ref={dialogRef} className="onboarding-tour" aria-labelledby="tour-title" aria-describedby="tour-description"
      onCancel={event => { event.preventDefault(); onDismiss(); }}
      onKeyDown={event => {
        if (event.key !== 'Tab') return;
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
      <div className="tour-spotlight" aria-hidden="true" style={layout.spotlight ?? { left: 0, top: 0, width: 0, height: 0, outline: 'none' }} />
      <div ref={cardRef} className="tour-card" style={layout.card}>
        <div className="tour-topline">
          <span className="tour-progress">使用教程 · {index + 1} / {TOUR_STEPS.length}</span>
          <button type="button" className="icon-btn" aria-label="关闭教程" onClick={onDismiss}><Icon name="close" /></button>
        </div>
        <h2 id="tour-title" ref={titleRef} tabIndex={-1}>{step.title}</h2>
        <p id="tour-description">{step.description}</p>
        <div className="tour-actions">
          <button type="button" className="btn ghost" onClick={onDismiss}>跳过教程</button>
          <div>
            <button type="button" className="btn" disabled={index === 0} onClick={() => onChange(index - 1)}>上一步</button>
            <button type="button" className="btn primary" onClick={() => last ? onDismiss() : onChange(index + 1)}>{last ? '开始使用' : '下一步'}</button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
