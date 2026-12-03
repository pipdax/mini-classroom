import { type KeyboardEvent, useEffect, useState } from 'react';
import { api } from '../api';
import { usePolling, useResource } from '../hooks';
import { navigate, routeHash } from '../router';
import { SelectField } from '../components/SelectField';
import { CheatsheetPanel } from './CheatsheetPanel';
import { TopicPackagePanel } from './TopicPackagePanel';
import { BackupPanel } from './BackupPanel';

type LibraryTab = 'cheatsheets' | 'packages' | 'backup';
const TABS: { id: LibraryTab; label: string }[] = [
  { id: 'cheatsheets', label: '速查表' },
  { id: 'packages', label: '主题学习包' },
  { id: 'backup', label: '备份与恢复' },
];

/** 速查表供自己查用，主题学习包供他人导入学习；两个入口分别承载各自的操作。 */
export function LibraryScreen({ cheatsheetId, onTopicsChanged, onRestored }: { cheatsheetId?: string; onTopicsChanged?: () => void; onRestored?: () => void }) {
  const [tab, setTab] = useState<LibraryTab>('cheatsheets');
  const [sheetRevision, setSheetRevision] = useState(0);
  const topics = useResource(() => api.listTopics().then(result => result.topics.filter(topic => topic.graphStatus === 'ready')), []);
  const sheets = useResource(() => api.cheatsheets().then(result => result.cheatsheets), []);
  usePolling((sheets.data ?? []).some(sheet => sheet.status === 'pending'), sheets.reload);
  useEffect(() => setTab('cheatsheets'), [cheatsheetId]);

  function moveTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next = index;
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') next = (index + (event.key === 'ArrowRight' ? 1 : -1) + TABS.length) % TABS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = TABS.length - 1;
    else return;
    event.preventDefault();
    const target = TABS[next]!;
    setTab(target.id);
    document.getElementById(`library-tab-${target.id}`)?.focus();
  }

  function imported() {
    void topics.reload();
    void sheets.reload();
    onTopicsChanged?.();
  }

  function restored() {
    imported();
    setSheetRevision(value => value + 1);
    onRestored?.();
  }

  const selectedTopicId = sheets.data?.some(sheet => sheet.topicId === cheatsheetId)
    ? cheatsheetId
    : sheets.data?.[0]?.topicId;

  return (
    <>
      <div className="title-row" data-tour="library"><div>
        <h1>速查表与导出</h1>
        <p className="sub">查用知识、分享主题，或备份自己的学习数据。</p>
      </div></div>
      <div className="personalization-tabs library-tabs" role="tablist" aria-label="资料用途">
        {TABS.map((entry, index) => (
          <button key={entry.id} type="button" role="tab" id={`library-tab-${entry.id}`}
            aria-selected={tab === entry.id} aria-controls={`library-panel-${entry.id}`} tabIndex={tab === entry.id ? 0 : -1}
            onClick={() => setTab(entry.id)} onKeyDown={event => moveTab(event, index)}>{entry.label}</button>
        ))}
      </div>
      <section id="library-panel-cheatsheets" role="tabpanel" aria-labelledby="library-tab-cheatsheets" hidden={tab !== 'cheatsheets'}>
        {sheets.error && <p className="error-text library-status" role="alert">{sheets.error} <button type="button" className="card-link" onClick={sheets.reload}>重新读取</button></p>}
        {!sheets.data && !sheets.error && <p className="library-status" role="status">正在读取速查表…</p>}
        {sheets.data?.length === 0 && <div className="empty">还没有学习主题。添加主题并学过知识点后，这里会自动整理要点。<a className="card-link" href={routeHash({ name: 'home' })}>添加学习主题</a></div>}
        {sheets.data && sheets.data.length > 0 && selectedTopicId && <>
          <div className="library-scope">
            <label className="field"><span className="label">学习主题</span>
              <SelectField label="速查表的学习主题" value={selectedTopicId}
                options={sheets.data.map(sheet => ({ value: sheet.topicId, label: sheet.title }))}
                onChange={topicId => navigate({ name: 'library', cheatsheetId: topicId })} />
            </label>
            <p className="muted">每个主题一份，新学的知识会自动补入。</p>
          </div>
          <CheatsheetPanel key={`${selectedTopicId}-${sheetRevision}`} topicId={selectedTopicId} onChanged={sheets.reload} />
        </>}
      </section>
      <section id="library-panel-packages" role="tabpanel" aria-labelledby="library-tab-packages" hidden={tab !== 'packages'}>
        <TopicPackagePanel topics={topics.data ?? []} loading={topics.loading} error={topics.error} onReload={topics.reload} onImported={imported} />
      </section>
      <section id="library-panel-backup" role="tabpanel" aria-labelledby="library-tab-backup" hidden={tab !== 'backup'}>
        <BackupPanel onRestored={restored} />
      </section>
    </>
  );
}
