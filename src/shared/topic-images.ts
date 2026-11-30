import { z } from 'zod';

export const MAX_TOPIC_IMAGES = 4;
export const MAX_TOPIC_IMAGE_BYTES = 5 * 1024 * 1024;
export const TOPIC_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export const TOPIC_IMAGE_HINT = '可直接粘贴图片；支持 PNG、JPEG、WebP、GIF，最多 4 张，每张不超过 5 MB。';
const MAX_BASE64_LENGTH = Math.ceil(MAX_TOPIC_IMAGE_BYTES / 3) * 4;
export const MAX_TOPIC_REQUEST_BYTES = MAX_TOPIC_IMAGES * MAX_BASE64_LENGTH + 64 * 1024;

/** 校验内嵌图片的类型、编码、实际大小及文件头，不接受远程地址或 SVG。 */
const ImageDataSchema = z.string().max(MAX_BASE64_LENGTH + 32, '每张图片不超过 5 MB').superRefine((value, ctx) => {
  const prefix = /^data:(image\/(?:png|jpeg|webp|gif));base64,/.exec(value);
  if (!prefix) {
    ctx.addIssue({ code: 'custom', message: '请选择 PNG、JPEG、WebP 或 GIF 图片' });
    return;
  }
  const data = value.slice(prefix[0].length);
  if (!data.length || data.length > MAX_BASE64_LENGTH || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
    ctx.addIssue({ code: 'custom', message: '图片数据无效或超过 5 MB，请重新选择' });
    return;
  }
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  if (data.length / 4 * 3 - padding > MAX_TOPIC_IMAGE_BYTES) {
    ctx.addIssue({ code: 'custom', message: '每张图片不超过 5 MB' });
    return;
  }
  const header = atob(data.slice(0, 16));
  let valid = false;
  switch (prefix[1]) {
    case 'image/png': valid = header.startsWith('\x89PNG\r\n\x1a\n'); break;
    case 'image/jpeg': valid = header.startsWith('\xff\xd8\xff'); break;
    case 'image/gif': valid = header.startsWith('GIF87a') || header.startsWith('GIF89a'); break;
    case 'image/webp': valid = header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP'; break;
  }
  if (!valid) ctx.addIssue({ code: 'custom', message: '图片内容与格式不符，请重新选择' });
});

export const TopicImageSchema = z.object({
  name: z.string().trim().min(1).max(255, '图片文件名不超过 255 字'),
  dataUrl: ImageDataSchema,
});
export const TopicImagesSchema = z.array(TopicImageSchema).max(MAX_TOPIC_IMAGES, '每条消息最多添加 4 张图片');
export type TopicImage = z.infer<typeof TopicImageSchema>;
