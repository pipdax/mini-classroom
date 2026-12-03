import mammoth from 'mammoth';
import { extractText, getDocumentProxy } from 'unpdf';
import { MAX_TOPIC_DOCUMENT_CHARS, TOPIC_DOCUMENT_TYPES, topicDocumentType, type TopicDocument, type TopicDocumentInput } from '../shared/topic-attachments';
import { LearningError } from './views';

/** 提取附件正文后再保存消息；不执行文档内容，也不读取文档引用的外部文件。 */
export async function readTopicDocument(document: TopicDocumentInput): Promise<TopicDocument> {
  const data = Buffer.from(document.dataUrl.slice(document.dataUrl.indexOf(',') + 1), 'base64');
  const mediaType = topicDocumentType(document.name);
  let text: string;
  try {
    if (mediaType === TOPIC_DOCUMENT_TYPES.pdf) {
      const pdf = await getDocumentProxy(new Uint8Array(data), { maxImageSize: 16_777_216 });
      try {
        if (pdf.numPages > 100) throw new LearningError(`“${document.name}”超过 100 页，请拆分后添加`, 400);
        text = (await extractText(pdf, { mergePages: true })).text;
      } finally {
        await pdf.loadingTask.destroy();
      }
    } else if (mediaType === TOPIC_DOCUMENT_TYPES.docx) {
      text = (await mammoth.extractRawText({ buffer: data })).value;
    } else {
      let encoding = 'utf-8';
      if (data[0] === 0xff && data[1] === 0xfe) encoding = 'utf-16le';
      if (data[0] === 0xfe && data[1] === 0xff) encoding = 'utf-16be';
      try {
        text = new TextDecoder(encoding, { fatal: true }).decode(data);
      } catch {
        throw new LearningError(`“${document.name}”的文字编码无法读取，请另存为 UTF-8 后添加`, 400);
      }
      if (/[\u0000-\u0008\u000e-\u001f]/.test(text)) throw new LearningError(`“${document.name}”不是可读取的文本文件，请检查文件格式`, 400);
    }
  } catch (cause) {
    if (cause instanceof LearningError) throw cause;
    throw new LearningError(`无法读取“${document.name}”，请确认文件未损坏、未加密，或另存为 TXT 后添加`, 400);
  }
  text = text.trim();
  if (!text) throw new LearningError(`“${document.name}”没有可读取的文字；扫描件请转成文字，或将需要讨论的页面作为图片添加`, 400);
  if (text.length > MAX_TOPIC_DOCUMENT_CHARS) throw new LearningError(`“${document.name}”的文字超过 6 万字符，请拆分或只保留需要讨论的部分`, 400);
  return { ...document, text };
}
