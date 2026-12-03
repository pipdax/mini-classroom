import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import { type Topic, type TopicPackagePreview, api, downloadText } from '../api';
import { Icon } from '../components/Icon';
import { readTopicPackage } from '../library-content';
import { routeHash } from '../router';

/** 分享与导入使用同一种学习包，预览后再执行。 */
export function TopicPackagePanel({ topics, loading, error, onReload, onImported }: {
  topics: Topic[];
  loading: boolean;
  error: string;
  onReload: () => void;
  onImported: () => void;
}) {
  return <div className="library-packages">
    <PackageExport topics={topics} loading={loading} topicsError={error} onReload={onReload} />
    <PackageImport onImported={onImported} />
  </div>;
}

/** 展示真实的内容数量；没有首讲的知识点将在接收者学到时补充。 */
export function PackageSummary({ preview }: { preview: TopicPackagePreview }) {
  return <div className="library-package-preview">
    <ul className="library-package-topics">
      {preview.topics.map(topic => <li key={topic.id}><strong>{topic.title}</strong><span className="small muted num">{topic.pointCount} 个知识点 · {topic.lessonCount} 份首讲</span></li>)}
    </ul>
    <p className="small muted">共 {preview.pointCount} 个知识点、{preview.lessonCount} 份首讲、{preview.domainCount} 个领域、{preview.imageCount} 张图片。</p>
    {preview.missingImageCount > 0 && <p className="notice small library-status" role="status">另有 {preview.missingImageCount} 张图片暂缺，课程文字和题目仍保留。导入后可在占位处点击“重新生成图片”，需先配置画图模型。</p>}
    {preview.missingLessonCount > 0 && <p className="small muted">其中 {preview.missingLessonCount} 个知识点尚无讲解，接收者学到时再生成。</p>}
  </div>;
}

function PackageExport({ topics, loading, topicsError, onReload }: { topics: Topic[]; loading: boolean; topicsError: string; onReload: () => void }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [preview, setPreview] = useState<TopicPackagePreview | null>(null);
  const [busy, setBusy] = useState<'preview' | 'download' | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const revision = useRef(0);
  useEffect(() => () => { revision.current += 1; }, []);
  const chosen = picked.filter(id => topics.some(topic => topic.id === id));

  function choose(ids: string[]) {
    revision.current += 1;
    setPicked(ids);
    setPreview(null);
    setError('');
    setMessage('');
    setBusy(null);
  }

  async function inspect() {
    if (chosen.length === 0 || busy) return;
    const ticket = ++revision.current;
    setBusy('preview');
    setError('');
    setMessage('');
    try {
      const result = await api.previewTopicExport(chosen);
      if (ticket === revision.current) setPreview(result);
    } catch (error) {
      if (ticket === revision.current) setError(error instanceof Error ? error.message : '暂时无法读取导出内容。');
    } finally {
      if (ticket === revision.current) setBusy(null);
    }
  }

  async function exportPackage() {
    if (!preview || busy || chosen.length === 0) return;
    const ticket = ++revision.current;
    setBusy('download');
    setError('');
    try {
      const result = await api.exportTopicPackage(chosen);
      if (ticket !== revision.current) return;
      downloadText(result.filename, JSON.stringify(result.package), 'application/json;charset=utf-8');
      setMessage('学习包已准备好，可把下载的文件发送给对方。');
    } catch (error) {
      if (ticket === revision.current) setError(error instanceof Error ? error.message : '导出失败，请重试。');
    } finally {
      if (ticket === revision.current) setBusy(null);
    }
  }

  return <section className="panel library-package-panel" aria-labelledby="package-export-title">
    <header><h2 id="package-export-title">把主题分享给别人</h2></header>
    <p className="muted">选择要分享的主题，带上知识结构和已有首讲。对方导入后按自己的进度学习。</p>
    {topicsError && <p className="error-text library-status" role="alert">{topicsError} <button type="button" className="card-link" onClick={onReload}>重新读取</button></p>}
    {loading && topics.length === 0 && !topicsError && <p className="library-status" role="status">正在读取学习主题…</p>}
    {!loading && topics.length === 0 && !topicsError && <p className="library-status muted">还没有可分享的主题。</p>}
    {topics.length > 0 && <fieldset className="library-topic-selection" disabled={busy === 'download'}>
      <legend className="label">要分享的主题</legend>
      <div className="library-selection-actions"><span className="small muted">已选 {chosen.length} 个</span>
        <button type="button" className="card-link" onClick={() => choose(chosen.length === topics.length ? [] : topics.map(topic => topic.id))}>{chosen.length === topics.length ? '清空选择' : '全选'}</button>
      </div>
      {topics.map(topic => <label key={topic.id} className="check library-topic-check">
        <input type="checkbox" checked={chosen.includes(topic.id)} onChange={event => choose(event.target.checked ? [...chosen, topic.id] : chosen.filter(id => id !== topic.id))} />
        <span>{topic.title}</span>
      </label>)}
    </fieldset>}
    {preview && <PackageSummary preview={preview} />}
    <div className="library-actions">
      {preview
        ? <button type="button" className="btn primary" disabled={Boolean(busy) || chosen.length === 0} onClick={() => void exportPackage()}><Icon name="download" />{busy === 'download' ? '正在打包…' : '下载学习包'}</button>
        : <button type="button" className="btn" disabled={Boolean(busy) || chosen.length === 0} onClick={() => void inspect()}>{busy === 'preview' ? '正在读取…' : '查看导出内容'}</button>}
    </div>
    {message && <p className="notice ok library-status" role="status">{message}</p>}
    {error && <p className="error-text library-status" role="alert">{error}</p>}
  </section>;
}

function PackageImport({ onImported }: { onImported: () => void }) {
  const [fileName, setFileName] = useState('');
  const [content, setContent] = useState<unknown>();
  const [preview, setPreview] = useState<TopicPackagePreview | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [imported, setImported] = useState<{ id: string; title: string }[] | null>(null);
  const [busy, setBusy] = useState<'preview' | 'import' | null>(null);
  const [error, setError] = useState('');
  const revision = useRef(0);
  useEffect(() => () => { revision.current += 1; }, []);

  async function selectFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const ticket = ++revision.current;
    setFileName(file.name);
    setPreview(null);
    setContent(undefined);
    setImported(null);
    setNames({});
    setError('');
    setBusy('preview');
    try {
      const packageContent = await readTopicPackage(file);
      const result = await api.previewTopicImport(packageContent);
      if (ticket !== revision.current) return;
      setPreview(result);
      setContent(packageContent);
      setNames(Object.fromEntries(result.topics.map(topic => [topic.id, topic.title])));
    } catch (error) {
      if (ticket === revision.current) setError(error instanceof Error ? error.message : '无法读取学习包，请重新选择。');
    } finally {
      if (ticket === revision.current) setBusy(null);
    }
  }

  async function importPackage() {
    if (!preview || busy || content === undefined || imported) return;
    const ticket = ++revision.current;
    setBusy('import');
    setError('');
    try {
      const result = await api.importTopicPackage(content, Object.fromEntries(Object.entries(names).map(([id, name]) => [id, name.trim()])));
      if (ticket !== revision.current) return;
      setImported(result.topics);
      onImported();
    } catch (error) {
      if (ticket === revision.current) setError(error instanceof Error ? error.message : '导入失败，请重试。');
    } finally {
      if (ticket === revision.current) setBusy(null);
    }
  }

  const namesValid = preview?.topics.every(topic => names[topic.id]?.trim() && names[topic.id]!.trim().length <= 100) ?? false;
  return <section className="panel library-package-panel" aria-labelledby="package-import-title">
    <header><h2 id="package-import-title">导入收到的学习包</h2></header>
    <p className="muted">先查看内容，再加入自己的微课堂。同名主题会分别保留，学习进度从自己开始。</p>
    <label className="field library-file-field"><span className="label">选择学习包文件</span>
      <input type="file" accept=".weiketang.json,.json,application/json" disabled={Boolean(busy)} onChange={event => void selectFile(event)} />
      {fileName && <span className="small muted library-filename">{fileName}</span>}
    </label>
    {busy === 'preview' && <p className="library-status" role="status">正在检查学习包…</p>}
    {preview && !imported && <>
      <PackageSummary preview={preview} />
      <fieldset className="library-import-names" disabled={busy === 'import'}>
        <legend className="label">导入后的主题名称</legend>
        {preview.topics.map((topic, index) => <label className="field" key={topic.id}>
          <span className="small muted">{preview.topics.length > 1 ? `${index + 1}. ` : ''}{topic.title}</span>
          <input type="text" className="input" aria-label={`导入主题名称：${topic.title}`} value={names[topic.id] ?? ''} maxLength={100}
            onChange={event => setNames(current => ({ ...current, [topic.id]: event.target.value }))} />
        </label>)}
      </fieldset>
      {!namesValid && <p className="error-text small">请为每个主题填写 1～100 字的名称。</p>}
      <div className="library-actions"><button type="button" className="btn primary" disabled={Boolean(busy) || !namesValid} onClick={() => void importPackage()}>{busy === 'import' ? '正在导入…' : `导入 ${preview.topics.length} 个主题`}</button></div>
    </>}
    {imported && <div className="library-import-success" role="status">
      <p>已导入 {imported.length} 个主题，可以开始学习了。</p>
      <ul>{imported.map(topic => <li key={topic.id}><a className="card-link" href={routeHash({ name: 'topic', topicId: topic.id })}>{topic.title}</a></li>)}</ul>
      <div className="library-actions"><a className="btn primary" href={routeHash({ name: 'today' })}>去“今天”开始学习</a><a className="btn" href={routeHash({ name: 'starmap' })}>查看认知星图</a></div>
    </div>}
    {error && <p className="error-text library-status" role="alert">{error}</p>}
  </section>;
}
