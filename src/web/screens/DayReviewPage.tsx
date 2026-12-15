import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { AskPanel, type AskPanelHandle } from '../components/AskPanel';
import { Icon } from '../components/Icon';
import { HistorySessionView } from '../components/HistorySessionView';
import { HistoryNavigation } from '../components/HistoryNavigation';
import { SelectionToAsk } from '../components/SelectionToAsk';
import { useResource } from '../hooks';
import { STAGE_LABEL, formatDay } from '../labels';
import { routeHash } from '../router';
import { useWindowDraft } from '../window-drafts';

const LEARNED = new Set(['inferred', 'recall', 'apply', 'retain']);

/** 按天回看：按当时的顺序重读那一天的讲解和题目；读完可把已学会的安排重新学习。 */
export function DayReviewPage({ day, topicId }: { day: string; topicId?: string }) {
  const review = useResource(() => api.dayReview(day, topicId), [day, topicId]);
  const [message, setMessage] = useState('');
  // 提问围绕哪个知识点：选中内容所在的那条记录的知识点，默认第一个
  const [askPointId, setAskPointId] = useWindowDraft<string | null>(`review-point:${day}:${topicId ?? ''}`, null);
  const [quote, setQuote] = useState('');
  const askRef = useRef<AskPanelHandle>(null);
  const [error, setError] = useState('');

  // 标签页标题写明回看哪一天
  useEffect(() => {
    const original = document.title;
    document.title = `回看 ${day} · 微课堂`;
    return () => {
      document.title = original;
    };
  }, [day]);

  const data = review.data;
  const points = data ? [...new Map(data.sessions.flatMap(session => session.items).map(item => [item.point.id, item.point])).values()] : [];
  const learned = points.filter((p) => LEARNED.has(p.stage));
  const allTopics = data?.topic === null;
  const activeAskPoint = points.find(point => point.id === askPointId) ?? points[0];

  // 引用其他知识点时，等目标提问框挂载后再填入，避免写到上一个知识点。
  useEffect(() => {
    if (!quote || !askRef.current) return;
    askRef.current.quote(quote);
    setQuote('');
  }, [quote, activeAskPoint?.id]);

  async function relearn() {
    if (!window.confirm('重新学习会把这些知识点退回"理解"阶段：下一节微课堂换一种讲法重讲，答对后复习安排从头开始。确定吗？')) return;
    setError('');
    try {
      const { relearned } = await api.relearn(learned.map((p) => p.id));
      setMessage(`已安排：下一节微课堂会重讲 ${relearned.length} 个知识点。`);
      void review.reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <>
      <a className="back-link" href={routeHash({ name: 'history', topicId, month: day.slice(0, 7) })}><Icon name="back" />返回历史课程</a>
      <div className="title-row">
        <div>
          <h1>{day.slice(0, 4)}年{formatDay(day)}的课程</h1>
          <p className="sub">{data ? `${data.topic?.title ?? '全部主题'} · ${data.sessions.length} 节课程 · 当天 ${data.entries.length} 次作答` : '正在读取…'}</p>
          {data && <p className="muted small">展示当天开始或作答过的课程，按原顺序保留完整内容。</p>}
        </div>
      </div>
      {review.error && <p className="error-text" role="alert">{review.error} <button type="button" className="card-link" onClick={review.reload}>重新加载</button></p>}
      {data && data.sessions.length === 0 && <div className="empty">这一天没有课程记录。</div>}
      {data && data.sessions.length > 0 && (
        <div className="grid top history-review-grid">
          <SelectionToAsk
            scope=".day-records"
            onQuote={(text, from) => {
              const id = from.closest<HTMLElement>('[data-point-id]')?.dataset.pointId;
              if (id) setAskPointId(id);
              setQuote(text);
            }}
          />
          <div className="span-8 history-sessions">
            {data.sessions.map((session, index) => <HistorySessionView key={session.id} session={session} number={index + 1} allTopics={allTopics} onDeleted={review.reload} />)}
          </div>
          <aside className="span-4 rail history-review-sidebar">
            <HistoryNavigation key={`${day}:${topicId ?? ''}`} sessions={data.sessions} pointCount={points.length}>
              <div className="rows">
                {points.map((p) => (
                  <a key={p.id} className="row-card" style={{ minHeight: 48 }} href={routeHash({ name: 'map', pointId: p.id })}>
                    <span className="row-main row-title">{p.title}</span>
                    <span className="pill">{STAGE_LABEL[p.stage]}</span>
                  </a>
                ))}
              </div>
              {learned.length > 0 ? (
                <div className="actions-row">
                  <button type="button" className="btn history-relearn" onClick={relearn}>
                    读完还没把握？重新学习其中已学会的 {learned.length} 个
                  </button>
                </div>
              ) : (
                <p className="muted" style={{ marginTop: 12 }}>
                  这些知识点都还没学会，下一节微课堂本来就会重讲。
                </p>
              )}
              {message && <p className="notice ok" style={{ marginTop: 12 }}>{message}</p>}
              {error && <p className="error-text" style={{ marginTop: 12 }}>{error}</p>}
            </HistoryNavigation>
            {activeAskPoint && (
              <AskPanel
                key={activeAskPoint.id}
                ref={askRef}
                scope={{ pointId: activeAskPoint.id }}
                contextTitle={activeAskPoint.title}
              />
            )}
          </aside>
        </div>
      )}
    </>
  );
}
