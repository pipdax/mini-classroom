import { useId, useRef, useState, type ClipboardEvent } from 'react';
import { MAX_TOPIC_IMAGES, MAX_TOPIC_IMAGE_BYTES, TOPIC_IMAGE_HINT, TOPIC_IMAGE_TYPES, TopicImageSchema, type TopicImage } from '../../shared/topic-images';
import { Icon } from './Icon';

/** 整批校验后再读取，失败时保留输入框里原有的图片。 */
export async function readTopicImages(files: File[], existingCount: number): Promise<TopicImage[]> {
  if (existingCount + files.length > MAX_TOPIC_IMAGES) throw new Error('每条消息最多添加 4 张图片，请先移除部分图片');
  for (const file of files) {
    if (!TOPIC_IMAGE_TYPES.some(type => type === file.type)) throw new Error('请选择 PNG、JPEG、WebP 或 GIF 图片');
    if (file.size > MAX_TOPIC_IMAGE_BYTES) throw new Error(`“${file.name}”超过 5 MB，请选择较小的图片`);
    if (file.size === 0) throw new Error(`“${file.name}”是空文件，请重新选择`);
  }
  return Promise.all(files.map(file => new Promise<TopicImage>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = TopicImageSchema.safeParse({ name: file.name || '粘贴的图片', dataUrl: reader.result });
      if (parsed.success) resolve(parsed.data);
      else reject(new Error(parsed.error.issues[0]?.message || '图片读取失败，请重新选择'));
    };
    reader.onerror = reader.onabort = () => reject(new Error(`未能读取“${file.name}”，请重新选择`));
    reader.readAsDataURL(file);
  })));
}

/** 选图与粘贴共用同一组附件，读取期间阻止发送和重复添加。 */
export function useTopicImages() {
  const [images, setImages] = useState<TopicImage[]>([]);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const readingLock = useRef(false);

  async function add(files: File[]) {
    if (!files.length) return;
    if (readingLock.current) {
      setError('正在读取图片，请稍后再添加');
      return;
    }
    readingLock.current = true;
    setReading(true);
    setError('');
    try {
      const added = await readTopicImages(files, images.length);
      setImages(current => [...current, ...added]);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      readingLock.current = false;
      setReading(false);
    }
  }

  function onPaste(event: ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
    const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'));
    if (!files.length) return;
    // 图文混合粘贴仍由输入框接收文字；纯图片不插入无意义的剪贴板内容。
    if (!event.clipboardData.getData('text/plain')) event.preventDefault();
    void add(files);
  }

  function remove(index: number) {
    setImages(current => current.filter((_, currentIndex) => currentIndex !== index));
    setError('');
  }

  function clear() {
    setImages([]);
    setError('');
  }

  return { images, reading, error, add, onPaste, remove, clear };
}

/** 发送前展示可移除的缩略图；历史记录展示原来的图片。 */
export function TopicImages({ images, onRemove, disabled = false }: { images: TopicImage[]; onRemove?: (index: number) => void; disabled?: boolean }) {
  if (!images.length) return null;
  return (
    <ul className={`topic-images ${onRemove ? 'editable' : 'sent'}`} aria-label={onRemove ? '待发送的图片' : '已发送的图片'}>
      {images.map((image, index) => <li key={index}>
        <img src={image.dataUrl} alt={image.name} />
        <span className="topic-image-name" title={image.name}>{image.name}</span>
        {onRemove && <button type="button" className="topic-image-remove" aria-label={`移除图片 ${image.name}`} disabled={disabled} onClick={() => onRemove(index)}><Icon name="close" /></button>}
      </li>)}
    </ul>
  );
}

export function TopicImagePicker({ attachments, disabled = false }: { attachments: ReturnType<typeof useTopicImages>; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const busy = disabled || attachments.reading;
  return (
    <div className="topic-image-picker">
      <TopicImages images={attachments.images} onRemove={attachments.remove} disabled={busy} />
      <div className="topic-image-toolbar">
        <input ref={input} type="file" accept={TOPIC_IMAGE_TYPES.join(',')} multiple hidden disabled={busy} aria-label="选择图片文件" onChange={event => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = '';
          void attachments.add(files);
        }} />
        <button type="button" className="btn small" aria-describedby={hintId} disabled={busy || attachments.images.length >= MAX_TOPIC_IMAGES} onClick={() => input.current?.click()}><Icon name="attach" />{attachments.reading ? '正在读取…' : '选择图片'}</button>
        <p id={hintId} className="muted small">{TOPIC_IMAGE_HINT}</p>
      </div>
      {attachments.error && <p className="error-text" role="alert">{attachments.error}</p>}
    </div>
  );
}
