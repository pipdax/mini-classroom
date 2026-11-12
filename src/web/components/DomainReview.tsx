import { useState } from 'react';
import { type MapPoint, api } from '../api';
import { useResource } from '../hooks';
import { AskPanel } from './AskPanel';
import { PointDomain, domainPath } from './DomainPanels';

/**
 * 一节结束时确认本节新学知识点的领域归属（最多 5 个）。
 * AI 已经归好了：可以一键全部同意，也可以逐条同意、换一个、新建，或和 AI 商量后采用；
 * 不占学习时间，可以跳过，跳过就沿用 AI 的归类但不锁定。
 */
export function DomainReview({ sessionId }: { sessionId: string }) {
  const review = useResource(() => api.domainReview(sessionId), [sessionId]);
  const map = useResource(() => api.map(), []);
  const [skipped, setSkipped] = useState(false);
  const [discussing, setDiscussing] = useState<MapPoint | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const ids = review.data?.pointIds ?? [];
  const points = ids.map((id) => map.data?.points.find((p) => p.id === id)).filter((p): p is MapPoint => p !== undefined);
  if (skipped || !map.data || points.length === 0) return null;
  const domains = map.data.domains;
  // 还能一键同意的：AI 已经归好、用户还没确认的
  const agreeable = points.filter((p) => p.domainId !== null && !p.domainLocked);
  const allConfirmed = points.every((p) => p.domainLocked);

  async function agreeAll() {
    setBusy(true);
    setError('');
    try {
      await api.assignDomains(agreeable.map((p) => ({ kind: 'point' as const, id: p.id, domainId: p.domainId! })));
      await map.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (discussing) {
    const path = domainPath(domains, discussing.domainId);
    const question = path.length > 0 ? `「${discussing.title}」现在归在「${path.join(' / ')}」，放在这里合适吗？` : `「${discussing.title}」应该归到哪个领域？`;
    return (
      <div className="domain-review-talk">
        <button type="button" className="secondary-link" onClick={() => setDiscussing(null)}>
          ← 回到归属确认
        </button>
        <AskPanel
          scope={{ pointId: discussing.id }}
          contextTitle={discussing.title}
          domainTalk={{
            pointId: discussing.id,
            question,
            onAdopted: () => {
              setDiscussing(null);
              void map.reload();
            },
          }}
        />
      </div>
    );
  }

  return (
    <section className="panel domain-review" aria-labelledby="domain-review-title">
      <header>
        <h2 id="domain-review-title">这节新学的知识放在哪？</h2>
      </header>
      <p className="muted small">AI 已经归好了领域，确认后就不会再变。不确认也没关系，跳过就沿用 AI 的归类。</p>
      {points.map((p) => (
        <PointDomain key={`${p.id}-${p.domainId}-${p.domainLocked}`} map={map.data!} point={p} onChanged={map.reload} heading={p.title} onDiscuss={() => setDiscussing(p)} />
      ))}
      <div className="actions-row" style={{ marginTop: 16 }}>
        {agreeable.length > 1 && (
          <button type="button" className="btn small" onClick={agreeAll} disabled={busy}>
            全部同意（{agreeable.length}）
          </button>
        )}
        <button type="button" className="btn small ghost" onClick={() => setSkipped(true)} disabled={busy}>
          {allConfirmed ? '收起' : '跳过'}
        </button>
      </div>
      {error && <p className="error-text small">{error}</p>}
    </section>
  );
}
