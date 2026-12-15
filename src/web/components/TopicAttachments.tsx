import { useId, useRef, useState, type ClipboardEvent } from 'react';
import {
  MAX_TOPIC_ATTACHMENTS, MAX_TOPIC_ATTACHMENT_BYTES, TOPIC_ATTACHMENT_ACCEPT, TOPIC_ATTACHMENT_HINT,
  TopicDocumentInputSchema, topicDocumentType, type TopicDocumentInput,
} from '../../shared/topic-attachments';
import { TOPIC_IMAGE_TYPES, type TopicImage } from '../../shared/topic-images';
import { Icon } from './Icon';
import { TopicImages, readTopicImages } from './TopicImages';
import { useWindowDraft } from '../window-drafts';

/** 一批文件全部读取成功后才加入待发送列表，失败时不丢失已有附件。 */
export async function readTopicAttachments(files: File[], existingCount: number) {
  if (existingCount + files.length > MAX_TOPIC_ATTACHMENTS) throw new Error('每条消息最多添加 4 个附件，请先移除部分附件');
  for (const file of files) {
    if (!TOPIC_IMAGE_TYPES.some(type => type === file.type) && !topicDocumentType(file.name)) {
      throw new Error('支持图片、PDF、Word（.docx）、TXT/Markdown、CSV；旧版 .doc 请另存为 .docx');
    }
    if (file.size > MAX_TOPIC_ATTACHMENT_BYTES) throw new Error(`“${file.name}”超过 5 MB，请选择较小的附件`);
    if (!file.size) throw new Error(`“${file.name}”是空文件，请重新选择`);
  }
  const images: TopicImage[] = [];
  const documents: TopicDocumentInput[] = [];
  for (const file of files) {
    if (TOPIC_IMAGE_TYPES.some(type => type === file.type)) {
      images.push(...await readTopicImages([file], 0));
    } else {
      documents.push(await new Promise<TopicDocumentInput>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const data = String(reader.result).split(',')[1];
          const parsed = TopicDocumentInputSchema.safeParse({ name: file.name, dataUrl: `data:${topicDocumentType(file.name)};base64,${data}` });
          if (parsed.success) resolve(parsed.data);
          else reject(new Error(parsed.error.issues[0]?.message || '附件读取失败，请重新选择'));
        };
        reader.onerror = reader.onabort = () => reject(new Error(`未能读取“${file.name}”，请重新选择`));
        reader.readAsDataURL(file);
      }));
    }
  }
  return { images, documents };
}

/** 文件选择与图片粘贴共用附件状态，读取期间阻止重复添加和发送。 */
export function useTopicAttachments(scope = 'new') {
  const [images, setImages, clearImages] = useWindowDraft<TopicImage[]>(`topic-images:${scope}`, []);
  const [documents, setDocuments, clearDocuments] = useWindowDraft<TopicDocumentInput[]>(`topic-documents:${scope}`, []);
  const [reading, setReading, finishReading] = useWindowDraft(`topic-reading:${scope}`, false);
  const [error, setError] = useState('');
  const readingLock = useRef(false);
  const hintId = useId();
  const count = images.length + documents.length;

  async function add(files: File[]) {
    if (!files.length) return;
    if (reading || readingLock.current) {
      setError('正在读取附件，请稍后再添加');
      return;
    }
    readingLock.current = true;
    setReading(true);
    setError('');
    try {
      const added = await readTopicAttachments(files, count);
      setImages(current => [...current, ...added.images]);
      setDocuments(current => [...current, ...added.documents]);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      readingLock.current = false;
      finishReading();
    }
  }

  function onPaste(event: ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
    const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'));
    if (!files.length) return;
    // 图文混合粘贴仍让输入框接收文字；纯图片不插入无意义的剪贴板内容。
    if (!event.clipboardData.getData('text/plain')) event.preventDefault();
    void add(files);
  }

  function removeImage(index: number) {
    setImages(current => current.filter((_, itemIndex) => itemIndex !== index));
    setError('');
  }

  function removeDocument(index: number) {
    setDocuments(current => current.filter((_, itemIndex) => itemIndex !== index));
    setError('');
  }

  function clear() {
    clearImages();
    clearDocuments();
    setError('');
  }

  return { images, documents, count, reading, error, hintId, add, onPaste, removeImage, removeDocument, clear };
}

export function TopicAttachmentPicker({ attachments, disabled = false }: { attachments: ReturnType<typeof useTopicAttachments>; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const busy = disabled || attachments.reading;
  return <span className="topic-attachment-picker">
    <input ref={input} type="file" accept={TOPIC_ATTACHMENT_ACCEPT} multiple hidden disabled={busy} aria-label="选择附件文件" onChange={event => {
      const files = Array.from(event.target.files ?? []);
      event.target.value = '';
      void attachments.add(files);
    }} />
    <button type="button" className="icon-btn topic-attachment-add" aria-label="添加附件" title="添加附件" aria-describedby={attachments.hintId}
      disabled={busy || attachments.count >= MAX_TOPIC_ATTACHMENTS} onClick={() => input.current?.click()}><Icon name="plus" /></button>
  </span>;
}

/** 保留文件名称和原文件下载入口，发送前可移除。 */
export function TopicDocuments({ documents, onRemove, disabled = false }: { documents: TopicDocumentInput[]; onRemove?: (index: number) => void; disabled?: boolean }) {
  if (!documents.length) return null;
  return <ul className="topic-documents" aria-label={onRemove ? '待发送的文档' : '已发送的文档'}>
    {documents.map((document, index) => <li key={index}>
      <Icon name="attach" />
      <a href={document.dataUrl} download={document.name} title={`下载 ${document.name}`}><span>{document.name}</span><small className="muted">{document.name.split('.').at(-1)?.toUpperCase()} · 读取文字内容</small></a>
      {onRemove && <button type="button" className="icon-btn" aria-label={`移除附件 ${document.name}`} disabled={disabled} onClick={() => onRemove(index)}><Icon name="close" /></button>}
    </li>)}
  </ul>;
}

export function TopicAttachmentPreview({ attachments, disabled = false }: { attachments: ReturnType<typeof useTopicAttachments>; disabled?: boolean }) {
  const busy = disabled || attachments.reading;
  return <div className="topic-attachment-preview">
    <TopicImages images={attachments.images} onRemove={attachments.removeImage} disabled={busy} />
    <TopicDocuments documents={attachments.documents} onRemove={attachments.removeDocument} disabled={busy} />
    <p id={attachments.hintId} className="muted small">{TOPIC_ATTACHMENT_HINT}</p>
    {attachments.reading && <p className="muted small" role="status">正在读取附件…</p>}
    {attachments.error && <p className="error-text" role="alert">{attachments.error}</p>}
  </div>;
}
