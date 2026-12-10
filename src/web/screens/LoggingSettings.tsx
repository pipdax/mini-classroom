import { useEffect, useState } from 'react';
import { LOG_LEVEL_LABELS, LOG_LEVELS, LOG_PREVIEW_LIMIT, LOG_SOURCE_LABELS, MAX_LOG_ENTRIES, type LogLevel, type LoggingSettings as Settings } from '../../shared/logging';
import { api } from '../api';
import { Section } from '../components/SettingsSection';
import { SelectField } from '../components/SelectField';
import { usePolling, useResource } from '../hooks';

const RECORDING_OPTIONS = [
  { value: 'debug', label: 'DEBUG · 调试及以上（全部）' },
  { value: 'info', label: 'INFO · 信息及以上' },
  { value: 'warn', label: 'WARN · 警告及以上' },
  { value: 'error', label: 'ERROR · 仅错误' },
] as const;

/** 本机日志设置，保存成功后显示生效值。 */
export function LoggingSettings() {
  const resource = useResource(() => api.loggingSettings(), []);
  const [settings, setSettings] = useState<Settings | null>(null);
  useEffect(() => { if (resource.data) setSettings(resource.data); }, [resource.data]);

  return (
    <Section title="运行日志" description={`记录运行情况，帮助排查问题。日志仅保存在本机，最多保留最近 ${MAX_LOG_ENTRIES.toLocaleString('zh-CN')} 条；不记录密钥、提问正文或模型回复。`}>
      {resource.error && <div className="actions-row"><p className="error-text" role="alert">{resource.error}</p><button className="btn ghost" disabled={resource.loading} onClick={() => void resource.reload()}>重新加载日志设置</button></div>}
      {!settings && resource.loading && <p className="muted" role="status">正在加载日志设置…</p>}
      {settings && <LoggingControls settings={settings} onSaved={setSettings} />}
    </Section>
  );
}

/** 开关和最低记录级别分别保存，避免影响模型或学习偏好。 */
export function LoggingControls({ settings, onSaved }: { settings: Settings; onSaved: (value: Settings) => void }) {
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearRevision, setClearRevision] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const busy = saving || clearing;

  async function save(patch: Partial<Settings>) {
    if (busy) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      onSaved(await api.saveLoggingSettings(patch));
      setNotice('日志设置已保存');
    } catch (reason) {
      setError(`保存失败，原设置仍然生效。${(reason as Error).message}`);
    } finally {
      setSaving(false);
    }
  }

  async function clearLogs() {
    if (busy) return;
    if (!window.confirm('清除所有级别的已保存日志？清除后无法恢复，日志开关和记录级别保持不变。')) return;
    setClearing(true);
    setError('');
    setNotice('');
    try {
      const result = await api.clearLogs();
      setClearRevision(value => value + 1);
      setNotice(`已清除 ${result.deleted} 条日志。${settings.enabled ? '记录仍开启，后续操作会继续产生新日志。' : ''}`);
    } catch (reason) {
      setError(`清除失败，请重试。${(reason as Error).message}`);
    } finally {
      setClearing(false);
    }
  }

  return (
    <>
      <label className="switch-row">
        <span>
          <span className="sr-title">记录日志</span>
          <span className="sr-desc">{settings.enabled ? '已开启；关闭后停止新增，已记录的日志仍保留。' : '已关闭；开启后可以在下方预览日志。'}</span>
        </span>
        <input type="checkbox" role="switch" className="switch" aria-label="记录日志" checked={settings.enabled} disabled={busy} onChange={event => void save({ enabled: event.target.checked })} />
      </label>
      <div className="field log-recording-level">
        <span className="label">最低记录级别</span>
        <SelectField label="最低记录级别" value={settings.level} options={RECORDING_OPTIONS} disabled={busy} onChange={level => void save({ level })} />
        <span className="hint">记录所选级别及以上的事件。修改立即生效，不会补记之前的日志。</span>
      </div>
      <div className="log-actions">
        <button type="button" className="btn ghost danger" disabled={busy} aria-busy={clearing} onClick={() => void clearLogs()}>{clearing ? '正在清除…' : '清除日志'}</button>
        <p className="hint">清除所有级别的已保存日志。</p>
      </div>
      {saving && <p className="muted" role="status">正在保存日志设置…</p>}
      {notice && !busy && <p className="muted" role="status">{notice}</p>}
      {error && <p className="error-text" role="alert">{error}</p>}
      {settings.enabled && <LogPreview clearRevision={clearRevision} clearing={clearing} />}
    </>
  );
}

/** 预览筛选只改变显示结果，不改变正在记录的级别。 */
function LogPreview({ clearRevision, clearing }: { clearRevision: number; clearing: boolean }) {
  const [level, setLevel] = useState<LogLevel | 'all'>('all');
  const [raw, setRaw] = useState(false);
  const resource = useResource(async () => ({ level, clearRevision, preview: await api.logs(level === 'all' ? undefined : level) }), [level, clearRevision]);
  usePolling(!resource.loading && !clearing, resource.reload, 5000);
  // 清除前已经发出的请求不能把已删除的记录重新显示出来。
  const preview = resource.data?.level === level && resource.data.clearRevision === clearRevision ? resource.data.preview : null;

  return (
    <div className="log-preview">
      <div className="log-preview-heading">
        <div><h3>日志预览</h3><p className="hint">最新记录在前，每 5 秒刷新；筛选只影响显示。</p></div>
        <button type="button" className="btn ghost" disabled={resource.loading || clearing} onClick={() => void resource.reload()}>{resource.loading ? '正在刷新…' : '刷新日志'}</button>
      </div>
      <div className="segmented" role="group" aria-label="日志显示方式">
        <button type="button" aria-pressed={!raw} onClick={() => setRaw(false)}>解析视图</button>
        <button type="button" aria-pressed={raw} onClick={() => setRaw(true)}>原始内容</button>
      </div>
      {raw && <p className="hint">按保存原值显示的 JSON，每行一条，可选中复制；与解析视图使用相同的级别筛选。</p>}
      <div className="log-filter">
        <SelectField label="预览日志级别" value={level} onChange={setLevel} options={[
          { value: 'all', label: '全部级别' },
          ...LOG_LEVELS.map(value => ({ value, label: LOG_LEVEL_LABELS[value] })),
        ]} />
        {preview && <p className="hint">显示 {preview.entries.length} / {preview.matched} 条{preview.matched > LOG_PREVIEW_LIMIT ? `（最近 ${LOG_PREVIEW_LIMIT} 条）` : ''} · 共保留 {preview.retained} 条</p>}
      </div>
      {resource.error && <p className="error-text" role="alert">日志加载失败：{resource.error} 点击“刷新日志”重试。{preview ? '下方保留上次结果。' : ''}</p>}
      {!preview && resource.loading && <p className="muted" role="status">正在读取日志…</p>}
      {preview && preview.entries.length === 0 && <p className="log-empty">{level === 'all' ? '暂无日志。进行学习或测试模型连接后，可以在这里查看运行记录。' : `暂无 ${level.toUpperCase()} 级别的日志。可以查看全部级别，或调整最低记录级别后再操作。`}</p>}
      {preview && preview.entries.length > 0 && raw && (
        <pre className="log-list log-raw" role="region" aria-label="日志原始内容" tabIndex={0} aria-busy={resource.loading || clearing}>
          <code>{preview.entries.map(entry => JSON.stringify(entry)).join('\n')}</code>
        </pre>
      )}
      {preview && preview.entries.length > 0 && !raw && (
        <div className="log-list" role="region" aria-label="运行日志列表" tabIndex={0} aria-busy={resource.loading}>
          <ol>
            {preview.entries.map(entry => (
              <li key={entry.id} className="log-entry">
                <div className="log-entry-meta">
                  <time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString('zh-CN', { hour12: false })}</time>
                  <span className={`log-level log-level-${entry.level}`}>{LOG_LEVEL_LABELS[entry.level]}</span>
                  <span>{LOG_SOURCE_LABELS[entry.source]}</span>
                </div>
                <p>{entry.message}</p>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
