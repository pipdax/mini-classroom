import { Dialog } from '@base-ui/react/dialog';
import { useId, useRef, useState } from 'react';
import { api, type HistoryItem } from '../api';
import { Icon } from './Icon';

/** 删除历史内容前说明范围，知识点删除必须由用户另行勾选。 */
export function HistoryDeleteButton({ sessionId, item, onDeleted }: {
  sessionId: string;
  item: HistoryItem;
  onDeleted: () => void | Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [deleteKnowledgePoint, setDeleteKnowledgePoint] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const cancelRef = useRef<HTMLButtonElement>(null);
  const warningId = useId();

  async function remove() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api.deleteHistoryItem(sessionId, item.id, deleteKnowledgePoint);
      setOpen(false);
      await onDeleted();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={(next, details) => {
      if (busy) { details.cancel(); return; }
      if (next) { setDeleteKnowledgePoint(false); setError(''); }
      setOpen(next);
    }} disablePointerDismissal={busy}>
      <Dialog.Trigger className="btn small ghost danger history-delete-action" disabled={busy} aria-label={`删除历史课程内容：${item.point.title}`}>
        <Icon name="trash" /><span>删除</span>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="history-delete-backdrop" />
        <Dialog.Popup className="history-delete-dialog" initialFocus={cancelRef}>
          <Dialog.Title>删除这条历史课程内容？</Dialog.Title>
          <Dialog.Description className="muted">确认后，这条内容将不再出现在历史课程中。</Dialog.Description>
          <div className="history-delete-target">
            <strong>{item.point.title}</strong>
            <span className="muted small">{item.topicTitle} · {item.formLabel}</span>
          </div>
          <label className="history-delete-point">
            <input type="checkbox" checked={deleteKnowledgePoint} disabled={busy} aria-describedby={warningId}
              onChange={event => setDeleteKnowledgePoint(event.target.checked)} />
            <span><span>同时移除知识点</span><strong>{item.point.title}</strong></span>
          </label>
          <p id={warningId} className={deleteKnowledgePoint ? 'error-text small' : 'muted small'} aria-live="polite">
            {deleteKnowledgePoint
              ? '这个知识点在其他课程中的内容、掌握进度、作答记录和相关提问也会一起删除，无法恢复。'
              : '不勾选时，保留这个知识点的掌握进度、作答记录和正在进行的学习。'}
          </p>
          {error && <p className="error-text" role="alert">{error}</p>}
          <div className="history-delete-dialog-actions">
            <Dialog.Close ref={cancelRef} className="btn" disabled={busy}>取消</Dialog.Close>
            <button type="button" className="btn danger filled" disabled={busy} aria-busy={busy} onClick={() => void remove()}>
              {busy ? '删除中…' : deleteKnowledgePoint ? '删除内容并移除知识点' : '确认删除'}
            </button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
