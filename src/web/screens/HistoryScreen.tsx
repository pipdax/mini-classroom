import { type Topic, api } from '../api';
import { Icon } from '../components/Icon';
import { SelectField } from '../components/SelectField';
import { HistoryCalendar } from '../components/HistoryCalendar';
import { localDay } from '../history-calendar';
import { useResource } from '../hooks';
import { formatDay } from '../labels';
import { navigate, routeHash } from '../router';

/** 历史课程按学习日期汇总，保留主题筛选后进入当时的完整记录。 */
export function HistoryScreen({ topicId, month = localDay().slice(0, 7), topics, topicsError, onTopicsChanged }: {
  topicId?: string;
  month?: string;
  topics: Topic[] | null;
  topicsError: string;
  onTopicsChanged: () => void;
}) {
  const days = useResource(() => api.reviewDays(topicId).then(result => result.days), [topicId]);

  return (
    <>
      <div className="title-row" data-tour="history">
        <div>
          <h1>历史课程</h1>
          <p className="sub">从日历选择日期，回看全部已开始的课程，包含未完成课程和未作答内容。</p>
        </div>
        <a className="btn" href={routeHash({ name: 'today' })}>继续今天的学习<Icon name="chevron" /></a>
      </div>
      <section className="panel" aria-labelledby="history-records-title">
        <header className="history-toolbar">
          <h2 id="history-records-title">按天回看{!days.loading && !days.error && days.data && <span className="chip">{days.data.length} 天</span>}</h2>
          <label className="history-filter">
            <span>学习主题</span>
            <SelectField
              label="学习主题"
              value={topicId ?? ''}
              disabled={!topics || Boolean(topicsError)}
              onChange={(next) => navigate({ name: 'history', topicId: next || undefined, month })}
              options={[
                { value: '', label: '全部主题' },
                ...(topicId && !topics?.some(topic => topic.id === topicId) ? [{ value: topicId, label: '当前主题' }] : []),
                ...(topics ?? []).map(topic => ({ value: topic.id, label: topic.title })),
              ]}
            />
          </label>
        </header>
        {topicsError && <p className="error-text" role="alert">没能读取学习主题：{topicsError} <button type="button" className="card-link" onClick={onTopicsChanged}>重新加载主题</button></p>}
        {days.loading ? <p className="muted" role="status">正在读取历史课程…</p>
          : days.error ? <p className="error-text" role="alert">没能读取历史课程：{days.error} <button type="button" className="card-link" onClick={days.reload}>重新加载</button></p>
            : days.data?.length === 0 ? <div className="empty">{topicId ? '这个主题还没有学习记录。' : '还没有历史课程。'}开始一节课程后即可回看，完成作答后会一并保留回答和批改。</div>
              : <div className="history-browse">
                <HistoryCalendar days={days.data ?? []} month={month} topicId={topicId} onMonthChange={next => navigate({ name: 'history', topicId, month: next })} />
                <div className="history-all-days">
                  <h3>全部日期</h3>
                  <div className="rows">
                    {(days.data ?? []).map(day => (
                      <a key={day.day} className="row-card history-day" href={routeHash({ name: 'review', day: day.day, topicId })}>
                        <span className="row-main">
                          <time className="row-title" dateTime={day.day}>{day.day.slice(0, 4)}年{formatDay(day.day)}</time>
                          <span className="row-sub">{day.sessionCount} 节课程 · {day.pointCount} 个知识点</span>
                        </span>
                        <span className="row-end">查看课程<Icon name="chevron" /></span>
                      </a>
                    ))}
                  </div>
                </div>
              </div>}
      </section>
    </>
  );
}
