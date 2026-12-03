import { z } from 'zod';
import { MAX_TOPIC_IMAGES, MAX_TOPIC_IMAGE_BYTES, TOPIC_IMAGE_TYPES } from './topic-images';

export const MAX_TOPIC_ATTACHMENTS = MAX_TOPIC_IMAGES;
export const MAX_TOPIC_ATTACHMENT_BYTES = MAX_TOPIC_IMAGE_BYTES;
export const MAX_TOPIC_DOCUMENT_CHARS = 60_000;
export const TOPIC_DOCUMENT_TYPES = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
} as const;
export const TOPIC_ATTACHMENT_ACCEPT = [...TOPIC_IMAGE_TYPES, ...Object.keys(TOPIC_DOCUMENT_TYPES).map(extension => `.${extension}`)].join(',');
export const TOPIC_ATTACHMENT_HINT = '可直接粘贴图片；支持 PDF、Word（.docx）、TXT/Markdown、CSV。最多 4 个附件，每个不超过 5 MB。';
const MAX_BASE64_LENGTH = Math.ceil(MAX_TOPIC_ATTACHMENT_BYTES / 3) * 4;

/** 按扩展名确定文档类型，兼容浏览器未提供文件类型的情况。 */
export function topicDocumentType(name: string): string | undefined {
  const extension = name.split('.').at(-1)?.toLowerCase();
  if (!extension || !Object.hasOwn(TOPIC_DOCUMENT_TYPES, extension)) return undefined;
  return TOPIC_DOCUMENT_TYPES[extension as keyof typeof TOPIC_DOCUMENT_TYPES];
}

/** 文档只接收内嵌文件，校验实际大小、文件类型和可识别的文件头。 */
export const TopicDocumentInputSchema = z.object({
  name: z.string().trim().min(1).max(255, '附件文件名不超过 255 字'),
  dataUrl: z.string().max(MAX_BASE64_LENGTH + 128, '每个附件不超过 5 MB'),
}).superRefine((document, ctx) => {
  const mediaType = topicDocumentType(document.name);
  if (!mediaType) {
    ctx.addIssue({ code: 'custom', message: '支持 PDF、Word（.docx）、TXT/Markdown、CSV；旧版 .doc 请另存为 .docx' });
    return;
  }
  const prefix = `data:${mediaType};base64,`;
  if (!document.dataUrl.startsWith(prefix)) {
    ctx.addIssue({ code: 'custom', message: '附件内容与文件类型不符，请重新选择' });
    return;
  }
  const data = document.dataUrl.slice(prefix.length);
  if (!data.length || data.length > MAX_BASE64_LENGTH || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
    ctx.addIssue({ code: 'custom', message: '附件数据无效或超过 5 MB，请重新选择' });
    return;
  }
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  if (data.length / 4 * 3 - padding > MAX_TOPIC_ATTACHMENT_BYTES) {
    ctx.addIssue({ code: 'custom', message: '每个附件不超过 5 MB' });
    return;
  }
  const header = atob(data.slice(0, 16));
  if ((mediaType === 'application/pdf' && !header.startsWith('%PDF-'))
    || (mediaType === TOPIC_DOCUMENT_TYPES.docx && !header.startsWith('PK\x03\x04'))) {
    ctx.addIssue({ code: 'custom', message: '附件内容与文件类型不符，请重新选择' });
  }
});

export const TopicDocumentsInputSchema = z.array(TopicDocumentInputSchema).max(MAX_TOPIC_ATTACHMENTS, '每条消息最多添加 4 个附件');
export type TopicDocumentInput = z.infer<typeof TopicDocumentInputSchema>;
export interface TopicDocument extends TopicDocumentInput {
  text: string;
}
