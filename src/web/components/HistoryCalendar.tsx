import type { ReviewDay } from '../api';
import { adjacentMonth, calendarWeeks, isCalendarMonth, localDay } from '../history-calendar';
import { routeHash } from '../router';
import { Icon } from './Icon';

/** 有课程的日期直接进入回看，空白日期不提供无效操作。 */
export function HistoryCalendar({ days, month, topicId, onMonthChange }: {
  days: ReviewDay[];
  month: string;
  topicId?: string;
  onMonthChange: (month: string) => void;
}) {
  const today = localDay();
  const records = new Map(days.map(day => [day.day, day]));
  const previous = adjacentMonth(month, -1);
  const next = adjacentMonth(month, 1);
  const label = `${Number(month.slice(0, 4))}年${Number(month.slice(5))}月`;
  const hasRecords = days.some(day => day.day.startsWith(month));

  return (
    <div className="history-calendar">
      <div className="calendar-toolbar">
        <label className="calendar-month">
          <span className="visually-hidden">选择月份</span>
          <input className="input" type="month" min="0001-01" max="9999-12" value={month}
            onChange={event => { if (isCalendarMonth(event.target.value)) onMonthChange(event.target.value); }} />
        </label>
        <div className="calendar-navigation">
          <button type="button" className="icon-btn" aria-label="上个月" disabled={!previous} onClick={() => previous && onMonthChange(previous)}><Icon name="back" /></button>
          <button type="button" className="btn small" onClick={() => onMonthChange(today.slice(0, 7))}>本月</button>
          <button type="button" className="icon-btn" aria-label="下个月" disabled={!next} onClick={() => next && onMonthChange(next)}><Icon name="chevron" /></button>
        </div>
      </div>
      <table className="calendar-table">
        <caption className="visually-hidden">{label}学习日历</caption>
        <thead><tr>{['一', '二', '三', '四', '五', '六', '日'].map(day => <th key={day} scope="col">{day}</th>)}</tr></thead>
        <tbody>{calendarWeeks(month).map((week, index) => (
          <tr key={index}>{week.map((day, weekday) => {
            if (!day) return <td key={weekday} />;
            const record = records.get(day);
            const current = day === today ? 'date' : undefined;
            return (
              <td key={day}>
                {record ? (
                  <a className="calendar-day has-courses" href={routeHash({ name: 'review', day, topicId })} aria-current={current}
                    aria-label={`${day}，${record.sessionCount} 节课程，${record.pointCount} 个知识点，查看课程`}>
                    <time dateTime={day}>{Number(day.slice(8))}</time><span className="calendar-count">{record.sessionCount} 节</span>
                  </a>
                ) : <span className="calendar-day" aria-current={current}><time dateTime={day}>{Number(day.slice(8))}</time></span>}
              </td>
            );
          })}</tr>
        ))}</tbody>
      </table>
      <p className="calendar-hint muted small" aria-live="polite">{hasRecords ? '点击标有课程的日期即可回看。' : '这个月没有课程，可切换月份或从全部日期中查找。'}</p>
    </div>
  );
}
