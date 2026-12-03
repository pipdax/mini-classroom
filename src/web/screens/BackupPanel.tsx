import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import type { BackupPreview, BackupRestoreResult } from '../../shared/backup';
import { downloadBlob } from '../api';
import { backupApi } from '../backup-api';
import { Icon } from '../components/Icon';
import { formatTime } from '../labels';

/** 全量学习资料备份，与供别人从头学习的主题包分别操作。 */
export function BackupPanel({ onRestored }: { onRestored: () => void }) {
  return <div className="library-packages">
    <BackupDownload />
    <BackupRestore onRestored={onRestored} />
  </div>;
}

function BackupDownload() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function download() {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const { filename, data } = await backupApi.download();
      downloadBlob(filename, data);
      setMessage('已开始下载备份，请保存好这个文件。');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '暂时无法备份，请重试。');
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel library-package-panel" aria-labelledby="backup-download-title">
    <header><h2 id="backup-download-title">备份全部学习数据</h2></header>
    <p className="muted">将主题、知识点、课程、学习进度、作答和讨论记录、配图、速查表及学习偏好打包下载。</p>
    <p className="small muted library-status">备份包含个人学习记录，请妥善保存。模型连接设置和 API 密钥不包含在内。</p>
    <div className="library-actions">
      <button type="button" className="btn primary" disabled={busy} onClick={() => void download()}>
        <Icon name="download" />{busy ? '正在打包…' : '打包并下载备份'}
      </button>
    </div>
    {error && <p className="error-text library-status" role="alert">{error}</p>}
    {message && <p className="notice ok library-status" role="status">{message}</p>}
  </section>;
}

/** 在用户执行覆盖前，展示备份范围和与当前资料的重合数量。 */
export function BackupSummary({ preview }: { preview: BackupPreview }) {
  return <div className="library-package-preview">
    <p>备份时间：{formatTime(preview.createdAt)}</p>
    <p className="small muted">{preview.topics} 个主题 · {preview.knowledgePoints} 个知识点 · {preview.courses} 项课程内容</p>
    <p className="small muted">{preview.sessions} 节历史课程 · {preview.attempts} 次作答 · {preview.images} 张配图</p>
    <p>预计新增 {preview.addedRecords} 条记录，覆盖 {preview.overwrittenRecords} 条已有记录。</p>
  </div>;
}

function BackupRestore({ onRestored }: { onRestored: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [result, setResult] = useState<BackupRestoreResult | null>(null);
  const [busy, setBusy] = useState<'preview' | 'restore' | null>(null);
  const [error, setError] = useState('');
  const revision = useRef(0);
  useEffect(() => () => { revision.current++; }, []);

  async function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.target.files?.[0];
    event.target.value = '';
    if (!selected) return;
    const ticket = ++revision.current;
    setFile(selected);
    setPreview(null);
    setResult(null);
    setError('');
    setBusy('preview');
    try {
      const inspected = await backupApi.preview(selected);
      if (ticket === revision.current) setPreview(inspected);
    } catch (cause) {
      if (ticket === revision.current) setError(cause instanceof Error ? cause.message : '无法读取备份，请重新选择。');
    } finally {
      if (ticket === revision.current) setBusy(null);
    }
  }

  async function restore() {
    if (!file || !preview || busy || result) return;
    const ticket = ++revision.current;
    setError('');
    setBusy('restore');
    try {
      const restored = await backupApi.restore(file);
      // 即使用户已经切换页面，也要清除应用缓存中的旧课堂和主题。
      onRestored();
      if (ticket === revision.current) setResult(restored);
    } catch (cause) {
      if (ticket === revision.current) setError(cause instanceof Error ? cause.message : '恢复失败，请重试。');
    } finally {
      if (ticket === revision.current) setBusy(null);
    }
  }

  return <section className="panel library-package-panel" aria-labelledby="backup-restore-title">
    <header><h2 id="backup-restore-title">从备份恢复</h2></header>
    <p className="muted">已有的同一条记录以备份内容为准，新记录会加入，当前独有的记录保留。同名但不同的主题仍分别保留。</p>
    <label className="field library-file-field"><span className="label">选择备份文件</span>
      <input type="file" accept=".weiketang-backup.gz,.gz,application/gzip" disabled={Boolean(busy)} onChange={event => void chooseFile(event)} />
      {file && <span className="small muted library-filename">{file.name}</span>}
    </label>
    {busy === 'preview' && <p className="library-status" role="status">正在检查备份…</p>}
    {preview && !result && <>
      <BackupSummary preview={preview} />
      <p className="small muted library-status">导入会同时恢复备份中的学习进度和学习偏好。有多节未结束课程时，优先继续备份中的课程，其余保留在历史中。</p>
      <div className="library-actions"><button type="button" className="btn primary" disabled={Boolean(busy)} onClick={() => void restore()}>
        {busy === 'restore' ? '正在恢复…' : '导入并覆盖相同记录'}
      </button></div>
    </>}
    {result && <div className="notice ok library-status" role="status">
      备份已恢复：新增 {result.addedRecords} 条记录，覆盖 {result.overwrittenRecords} 条记录。可以继续学习了。
      {result.archivedSessions > 0 && <p>{result.archivedSessions} 节未结束课程已保留到历史中。</p>}
    </div>}
    {error && <p className="error-text library-status" role="alert">{error}</p>}
  </section>;
}
