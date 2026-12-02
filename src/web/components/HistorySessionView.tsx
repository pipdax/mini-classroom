import type { HistoryItem, HistorySession } from '../api';
import { formatTime } from '../labels';
import { routeHash } from '../router';
import { HistoryDeleteButton } from './HistoryDeleteButton';
import { AnswerArea, QuestionStem, initialDraft } from './Questions';
import { RecordView, ReviewExplanation } from './RecordView';

/** 同一个内容可能出现在不同课程中，定位标识同时包含课程和内容。 */
export function historyTargetId(sessionId: string, itemId?: string): string {
  const session = encodeURIComponent(sessionId);
  return itemId === undefined ? `session-${session}` : `session-${session}-item-${encodeURIComponent(itemId)}`;
}

/** 按原顺序回看一节完整课程，明确区分已作答和未作答内容。 */
export function HistorySessionView({ session, number, allTopics, onDeleted }: {
  session: HistorySession; number: number; allTopics: boolean; onDeleted: () => void | Promise<void>;
}) {
  return (
    <section className="history-session" aria-labelledby={historyTargetId(session.id)}>
      <header className="history-session-heading">
        <div>
          <h2 id={historyTargetId(session.id)} className="history-scroll-target" tabIndex={-1}>课程 {number}</h2>
          <p className="muted small"><time dateTime={session.startedAt}>{formatTime(session.startedAt)}</time> 开始 · {session.items.length} 项内容</p>
        </div>
        <div className="actions-row">
          <span className="pill">{session.finishedAt ? '已结束' : '未完成'}</span>
          {!session.finishedAt && <a className="card-link" href={routeHash({ name: 'learn' })}>继续这一节</a>}
        </div>
      </header>
      <div className="day-records">
        {session.items.map(item => (
          <div key={item.id} id={historyTargetId(session.id, item.id)} className="history-scroll-target" tabIndex={-1} data-point-id={item.point.id}>
            <HistoryItemView sessionId={session.id} item={item} label={allTopics ? `${item.topicTitle} · ${item.point.title}` : item.point.title} onDeleted={onDeleted} />
          </div>
        ))}
      </div>
      {session.items.length === 0 && <p className="muted">这节课程没有保留的学习内容。</p>}
    </section>
  );
}

function HistoryItemView({ sessionId, item, label, onDeleted }: {
  sessionId: string; item: HistoryItem; label: string; onDeleted: () => void | Promise<void>;
}) {
  const actions = <HistoryDeleteButton sessionId={sessionId} item={item} onDeleted={onDeleted} />;
  if (item.record) return <RecordView record={item.record} label={label} explanationOpen predict={item.predict} actions={actions} />;
  const question = item.question;
  return (
    <article className="record">
      <div className="record-header">
        <div className="record-head"><strong>{label}</strong><span>{item.formLabel}</span><span className="pill">未作答</span></div>
        {actions}
      </div>
      <ReviewExplanation explanation={item.explanation} steps={item.steps} predict={item.predict} open />
      {question && <div className="question">
        <QuestionStem question={question} />
        {(question.type === 'mcq' || question.type === 'pick_line') && <AnswerArea question={question} draft={initialDraft(question)} onChange={() => {}} marks={null} disabled />}
        {question.type === 'complete' && <pre className="code-block">{question.template}</pre>}
        {question.type === 'fix' && <pre className="code-block">{question.flawed}</pre>}
      </div>}
    </article>
  );
}
