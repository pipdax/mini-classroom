import { describe, expect, it } from 'vitest';
import { MAX_TOPIC_ATTACHMENT_BYTES, TopicDocumentInputSchema, topicDocumentType } from '../../src/shared/topic-attachments';
import { TopicInputSchema } from '../../src/shared/topic-planning';
import { PDF_DOCUMENT, TOPIC_DOCUMENT, WORD_DOCUMENT } from '../fixtures/topic-document';
import { TOPIC_IMAGE } from '../fixtures/topic-image';

describe('主题附件输入规则', () => {
  it('只发文档、图文混合均可提交，图片与文档共用四个附件的限额', () => {
    expect(TopicInputSchema.parse({ documents: [TOPIC_DOCUMENT] }).content).toBe('');
    expect(TopicInputSchema.safeParse({ images: [TOPIC_IMAGE], documents: Array(3).fill(TOPIC_DOCUMENT) }).success).toBe(true);
    expect(TopicInputSchema.safeParse({ images: [TOPIC_IMAGE], documents: Array(4).fill(TOPIC_DOCUMENT) }).success).toBe(false);
    expect(TopicInputSchema.safeParse({ documents: Array(5).fill(TOPIC_DOCUMENT) }).success).toBe(false);
    expect(TopicInputSchema.safeParse({ content: ' ', documents: [] }).success).toBe(false);
  });

  it('接受声明支持的文档类型和大小边界', () => {
    for (const document of [TOPIC_DOCUMENT, PDF_DOCUMENT, WORD_DOCUMENT]) expect(TopicDocumentInputSchema.safeParse(document).success).toBe(true);
    for (const [name, mime] of [['计划.MD', 'text/markdown'], ['计划.markdown', 'text/markdown'], ['销售.csv', 'text/csv']]) {
      expect(topicDocumentType(name!)).toBe(mime);
      expect(TopicDocumentInputSchema.safeParse({ name, dataUrl: `data:${mime};base64,YQ==` }).success).toBe(true);
    }
    const data = Buffer.alloc(MAX_TOPIC_ATTACHMENT_BYTES, 'a');
    expect(TopicDocumentInputSchema.safeParse({ ...TOPIC_DOCUMENT, dataUrl: `data:text/plain;base64,${data.toString('base64')}` }).success).toBe(true);
    expect(TopicDocumentInputSchema.safeParse({ ...TOPIC_DOCUMENT, dataUrl: `data:text/plain;base64,${Buffer.concat([data, Buffer.from('a')]).toString('base64')}` }).success).toBe(false);
  });

  it('拒绝远程地址、伪装文件、空文件、损坏编码和不支持的格式', () => {
    const invalid = [
      { ...TOPIC_DOCUMENT, dataUrl: 'https://example.com/private.txt' },
      { ...TOPIC_DOCUMENT, dataUrl: 'data:text/plain;base64,' },
      { ...TOPIC_DOCUMENT, dataUrl: 'data:text/plain;base64,@@@@' },
      { ...TOPIC_DOCUMENT, dataUrl: 'data:text/plain;base64,YQ=' },
      { name: '伪装.pdf', dataUrl: 'data:application/pdf;base64,YQ==' },
      { name: '伪装.docx', dataUrl: 'data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,YQ==' },
      { ...TOPIC_DOCUMENT, name: '资料.doc' },
      { ...TOPIC_DOCUMENT, name: '资料.exe' },
      { ...TOPIC_DOCUMENT, name: 'constructor' },
      { ...TOPIC_DOCUMENT, name: '资料.__proto__' },
    ];
    for (const document of invalid) expect(TopicDocumentInputSchema.safeParse(document).success).toBe(false);
  });
});
