import { ContextMenu } from '@base-ui/react/context-menu';
import { Dialog } from '@base-ui/react/dialog';
import { useEffect, useRef, useState } from 'react';
import { api, type Topic } from '../api';
import { routeHash } from '../router';
import { Icon } from './Icon';

const PLACEMENT_STATE: Record<string, string> = { pending: '待摸底', preparing: '准备摸底', testing: '摸底中' };

/** 普通点击进入主题；右键或长按打开删除菜单，确认后才删除全部内容。 */
export function TopicNavItem({ topic, current, onDeleted, onActionsOpenChange }: {
  topic: Topic;
  current: boolean;
  onDeleted: () => void;
  onActionsOpenChange?: (open: boolean) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const linkRef = useRef<HTMLAnchorElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const suppressClick = useRef(false);

  useEffect(() => {
    onActionsOpenChange?.(menuOpen || confirmOpen);
    return () => onActionsOpenChange?.(false);
  }, [menuOpen, confirmOpen, onActionsOpenChange]);

  async function remove() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api.deleteTopic(topic.id);
      setConfirmOpen(false);
      onDeleted();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  let state = PLACEMENT_STATE[topic.placementStatus] ?? '';
  if (topic.graphStatus === 'pending') state = '生成中';
  else if (topic.graphStatus === 'failed') state = '生成失败';
  else if (topic.status === 'paused') state = '暂停';

  return (
    <>
      <ContextMenu.Root open={menuOpen} onOpenChange={(open, details) => {
        if (open && (details.event.type.startsWith('touch') || ('pointerType' in details.event && details.event.pointerType === 'touch'))) {
          suppressClick.current = true;
        }
        setMenuOpen(open);
      }}>
        <ContextMenu.Trigger render={<a ref={linkRef} href={routeHash({ name: 'topic', topicId: topic.id })} />}
          className="nav-item topic-nav-item" aria-current={current ? 'page' : undefined}
          onTouchStart={() => { suppressClick.current = false; }}
          onClick={event => {
            // 长按后的抬手不应被当作进入主题的普通点击。
            if (suppressClick.current) {
              event.preventDefault();
              suppressClick.current = false;
            }
          }}>
          <Icon name="topic" />
          <span className="topic-name">{topic.title}</span>
          <span className="count">{state}</span>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Positioner className="topic-menu-positioner" sideOffset={4}>
            <ContextMenu.Popup className="topic-menu" aria-label={`${topic.title}的操作`} finalFocus={confirmOpen ? false : linkRef}>
              <ContextMenu.Item className="topic-menu-delete" onClick={() => { setError(''); setConfirmOpen(true); }}>
                <Icon name="trash" />删除
              </ContextMenu.Item>
            </ContextMenu.Popup>
          </ContextMenu.Positioner>
        </ContextMenu.Portal>
      </ContextMenu.Root>
      <Dialog.Root open={confirmOpen} onOpenChange={(open, details) => {
        if (busy) { details.cancel(); return; }
        setConfirmOpen(open);
      }} disablePointerDismissal={busy}>
        <Dialog.Portal>
          <Dialog.Backdrop className="history-delete-backdrop" />
          <Dialog.Popup className="history-delete-dialog" initialFocus={cancelRef} finalFocus={linkRef}>
            <Dialog.Title>删除学习主题？</Dialog.Title>
            <Dialog.Description className="muted">
              将删除“{topic.title}”的全部知识点、课程内容、学习进度、作答记录、相关提问、摸底资料和主题讨论。
            </Dialog.Description>
            <p className="error-text small">包含该主题的速查表也会一并删除。删除后无法恢复。</p>
            {error && <p className="error-text" role="alert">{error}</p>}
            <div className="history-delete-dialog-actions">
              <Dialog.Close ref={cancelRef} className="btn" disabled={busy}>取消</Dialog.Close>
              <button type="button" className="btn danger filled" disabled={busy} aria-busy={busy} onClick={() => void remove()}>
                {busy ? '删除中…' : '确认删除'}
              </button>
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
