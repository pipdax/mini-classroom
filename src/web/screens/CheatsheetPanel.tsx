import { useState } from 'react';
import { orderedCheatsheetOutline } from '../../shared/cheatsheets';
import { type Cheatsheet, type CheatsheetSummary, api, downloadText } from '../api';
import { Icon } from '../components/Icon';
import { GenerationStatus } from '../components/GenerationStatus';
import { usePolling, useResource } from '../hooks';
import { formatTime } from '../labels';
import { cheatsheetFilename, filterCheatsheetSections } from '../library-content';
import { RichMarkdown } from '../RichMarkdown';

function sheetStatus(sheet: CheatsheetSummary): string {
  if (sheet.status === 'pending') return sheet.entryCount ? '正在补充新学要点，已有内容可继续查阅。' : '正在整理已学知识的要点…';
  if (sheet.status === 'failed') return sheet.entryCount ? '新要点暂时没有整理成功，已有内容已保留。' : '暂时没有整理成功，可以重试。';
  if (sheet.learnedCount === 0) return '还没有学过这个主题的知识点。学过后会自动整理要点。';
  if (sheet.entryCount === 0) return '已学知识还没有整理成要点。';
  return `已整理 ${sheet.entryCount} 个知识点${sheet.updatedAt ? ` · 更新于 ${formatTime(sheet.updatedAt)}` : ''}`;
}

/** 一个主题的一份资料：保留可查内容，更新失败只重试新增要点。 */
export function CheatsheetPanel({ topicId, onChanged }: { topicId: string; onChanged: () => void }) {
  const resource = useResource(() => api.cheatsheet(topicId), [topicId]);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<'retry' | 'html' | null>(null);
  const [error, setError] = useState('');
  const sheet = resource.data;
  usePolling(sheet?.status === 'pending', resource.reload);

  async function retry() {
    if (busy) return;
    setBusy('retry');
    setError('');
    try {
      await api.refreshCheatsheet(topicId);
    } catch (error) {
      setError(error instanceof Error ? error.message : '暂时无法整理，请稍后重试。');
    } finally {
      setBusy(null);
      void resource.reload();
      onChanged();
    }
  }

  async function downloadHtml() {
    if (!sheet || busy) return;
    setBusy('html');
    setError('');
    try {
      const { cheatsheetHtml } = await import('../cheatsheet-html');
      const html = await cheatsheetHtml(sheet.title, sheet.markdown);
      downloadText(cheatsheetFilename(sheet.title, 'html'), html, 'text/html;charset=utf-8');
    } catch {
      setError('HTML 文件暂时没能生成，请重试。');
    } finally {
      setBusy(null);
    }
  }

  if (!sheet) return resource.error
    ? <p className="error-text library-status" role="alert">{resource.error} <button type="button" className="card-link" onClick={resource.reload}>重新读取</button></p>
    : <p className="library-status" role="status">正在读取知识要点…</p>;

  return (
    <>
      <div className="library-sheet-header">
        <div><h2>{sheet.title}</h2><p className={`small ${sheet.status === 'failed' ? 'error-text' : 'muted'}`} role="status">{sheetStatus(sheet)}</p></div>
        <div className="library-actions" aria-label="下载当前速查表">
          <button type="button" className="btn" disabled={sheet.entryCount === 0 || Boolean(busy)}
            onClick={() => downloadText(cheatsheetFilename(sheet.title, 'md'), sheet.markdown)}><Icon name="download" />Markdown</button>
          <button type="button" className="btn" disabled={sheet.entryCount === 0 || Boolean(busy)} onClick={() => void downloadHtml()}>
            <Icon name="download" />{busy === 'html' ? '正在准备…' : 'HTML'}</button>
        </div>
      </div>
      {resource.error && <p className="error-text library-status" role="alert">{resource.error} <button type="button" className="card-link" onClick={resource.reload}>重新读取</button></p>}
      {error && <p className="error-text library-status" role="alert">{error}</p>}
      {sheet.status === 'pending' && !resource.error && <GenerationStatus compact title={sheet.entryCount ? '正在补充新学要点' : '正在整理知识要点'} description={sheet.entryCount ? '正在把新学的知识整理进速查表，已有内容可以继续查阅。' : '正在整理学过的知识点，完成后会自动显示在速查表中。'} />}
      {(sheet.status === 'failed' || (sheet.status === 'empty' && sheet.learnedCount > 0)) && <div className="library-status">
        {sheet.error && <p className="error-text">{sheet.error}</p>}
        <button type="button" className="btn" disabled={Boolean(busy)} onClick={() => void retry()}><Icon name="refresh" />{busy === 'retry' ? '正在提交…' : sheet.status === 'failed' ? '重试整理' : '整理已学知识'}</button>
      </div>}
      <CheatsheetContent sheet={sheet} query={query} onQueryChange={setQuery} />
    </>
  );
}

/** 目录保留知识位置，正文只展示已学知识的精简要点。 */
export function CheatsheetContent({ sheet, query, onQueryChange }: { sheet: Cheatsheet; query: string; onQueryChange: (value: string) => void }) {
  const sections = filterCheatsheetSections(sheet, query);
  const entries = new Set(sheet.entries.map(entry => entry.pointId));
  function locate(pointId: string) {
    onQueryChange('');
    requestAnimationFrame(() => {
      const element = document.getElementById(`cheatsheet-point-${pointId}`);
      element?.scrollIntoView({ block: 'start' });
      element?.focus({ preventScroll: true });
    });
  }
  return (
    <div className="library-sheet">
      <details className="library-outline" open>
        <summary>知识目录 <span className="muted small">{sheet.pointCount} 个知识点</span></summary>
        <nav aria-label="当前主题的知识目录"><ul>
          {orderedCheatsheetOutline(sheet.outline).map(point => <li key={point.id} style={{ paddingLeft: `${Math.min(point.depth, 5) * 12}px` }}>
            {point.learned && entries.has(point.id)
              ? <button type="button" onClick={() => locate(point.id)}>{point.title}</button>
              : <span className="muted">{point.title}<span className="small">{point.learned ? ' · 待整理' : ' · 未学'}</span></span>}
          </li>)}
        </ul></nav>
      </details>
      <div className="library-notes">
        <label className="library-search"><span className="visually-hidden">查找知识要点</span><Icon name="search" />
          <input type="search" placeholder="查找知识点或要点" value={query} onChange={event => onQueryChange(event.target.value)} />
        </label>
        {query.trim() && <p className="small muted library-match-count" role="status">找到 {sections.filter(section => section.markdown).length} 个知识点</p>}
        {sections.length === 0 && <p className="empty">{query.trim() ? '没有匹配的已学要点，换一个关键词试试。' : sheet.status === 'pending' ? '要点整理完成后会自动显示。' : sheet.learnedCount > 0 ? '要点整理好后会显示在这里。' : '先学习这个主题，回来就能查用学过的要点。'}</p>}
        {sections.map(section => {
          const Heading = `h${Math.min(section.depth + 3, 6)}` as 'h3' | 'h4' | 'h5' | 'h6';
          return <article className={`library-note ${section.depth === 0 ? 'library-note-root' : ''}`} id={`cheatsheet-point-${section.point.id}`} key={section.point.id} tabIndex={-1}>
            <Heading>{section.point.title}</Heading>
            {section.markdown && <div className="reading library-note-body"><RichMarkdown>{section.markdown}</RichMarkdown></div>}
          </article>;
        })}
      </div>
    </div>
  );
}
