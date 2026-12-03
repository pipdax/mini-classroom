import { MAX_TOPIC_IMAGES, MAX_TOPIC_IMAGE_BYTES, TOPIC_IMAGE_TYPES, TopicImageSchema, type TopicImage } from '../../shared/topic-images';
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
