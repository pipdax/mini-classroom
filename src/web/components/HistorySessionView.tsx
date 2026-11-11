import type { HistoryItem, HistorySession } from '../api';
import { formatTime } from '../labels';
import { RichMarkdown } from '../RichMarkdown';
import { routeHash } from '../router';
import { AnswerArea, QuestionStem, initialDraft } from './Questions';
import { RecordView, ReviewExplanation } from './RecordView';

/** 按原顺序回看一节完整课程，明确区分已作答和未作答内容。 */
export function HistorySessionView({ session, number, allTopics }: { session: HistorySession; number: number; allTopics: boolean }) {
  return (
    <section className="history-session" aria-labelledby={`session-${session.id}`}>
      <header className="history-session-heading">
        <div>
          <h2 id={`session-${session.id}`}>课程 {number}</h2>
          <p className="muted small"><time dateTime={session.startedAt}>{formatTime(session.startedAt)}</time> 开始 · {session.items.length} 项内容</p>
        </div>
        <div className="actions-row">
          <span className="pill">{session.finishedAt ? '已结束' : '未完成'}</span>
          {!session.finishedAt && <a className="card-link" href={routeHash({ name: 'learn' })}>继续这一节</a>}
        </div>
      </header>
      <div className="day-records">
        {session.items.map(item => (
          <div key={item.id} data-point-id={item.point.id}>
            <HistoryItemView item={item} label={allTopics ? `${item.topicTitle} · ${item.point.title}` : item.point.title} />
          </div>
        ))}
      </div>
      {session.items.length === 0 && <p className="muted">这节课程没有保留的学习内容。</p>}
    </section>
  );
}

function HistoryItemView({ item, label }: { item: HistoryItem; label: string }) {
  if (item.record) return <RecordView record={item.record} label={label} explanationOpen predict={item.predict} />;
  const question = item.question;
  return (
    <article className="record">
      <div className="record-head"><strong>{label}</strong><span>{item.formLabel}</span><span className="pill">未作答</span></div>
      <ReviewExplanation explanation={item.explanation} steps={item.steps} predict={item.predict} open />
      {item.connection && <div className="reading"><RichMarkdown>{item.connection.prompt}</RichMarkdown></div>}
      {question && <div className="question">
        <QuestionStem question={question} />
        {(question.type === 'mcq' || question.type === 'pick_line') && <AnswerArea question={question} draft={initialDraft(question)} onChange={() => {}} marks={null} disabled />}
        {question.type === 'complete' && <pre className="code-block">{question.template}</pre>}
        {question.type === 'fix' && <pre className="code-block">{question.flawed}</pre>}
      </div>}
    </article>
  );
}
