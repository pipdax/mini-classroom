/** 日历月份必须是完整、有效的公历年月。 */
export function isCalendarMonth(value: string): boolean {
  return /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

/** 使用设备当地日期标记今天，不把 UTC 日期误当成本地日期。 */
export function localDay(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** 月历从周一开始，首尾用空格补齐整周。 */
export function calendarWeeks(month: string): (string | null)[][] {
  if (!isCalendarMonth(month)) throw new Error('月份格式应为 YYYY-MM');
  const first = new Date(`${month}-01T00:00:00Z`);
  const last = new Date(first);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const leading = (first.getUTCDay() + 6) % 7;
  const cells: (string | null)[] = Array.from({ length: leading }, () => null);
  for (let day = 1; day <= last.getUTCDate(); day++) cells.push(`${month}-${String(day).padStart(2, '0')}`);
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks: (string | null)[][] = [];
  for (let index = 0; index < cells.length; index += 7) weeks.push(cells.slice(index, index + 7));
  return weeks;
}

/** 切换相邻月份；超过可展示年份时不再前进。 */
export function adjacentMonth(month: string, offset: -1 | 1): string | null {
  if (!isCalendarMonth(month)) throw new Error('月份格式应为 YYYY-MM');
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + offset);
  if (date.getUTCFullYear() < 1 || date.getUTCFullYear() > 9999) return null;
  return date.toISOString().slice(0, 7);
}
