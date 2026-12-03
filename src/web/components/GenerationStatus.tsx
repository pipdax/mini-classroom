/** 持续展示正在生成的内容；动画只表达等待，不模拟完成比例。 */
export function GenerationStatus({ title, description, compact = false }: {
  title: string;
  description: string;
  compact?: boolean;
}) {
  return (
    <div className={`generation-status${compact ? ' compact' : ''}`} role="status" aria-live="polite" aria-atomic="true">
      <div className="generation-body">
        <span className="generation-spinner" aria-hidden="true"><span /></span>
        <div className="generation-copy">
          <p className="generation-title">{title}</p>
          <p className="generation-description">{description}</p>
        </div>
      </div>
      <div className="generation-track" aria-hidden="true"><span /></div>
    </div>
  );
}
