import { describe, expect, it } from 'vitest';
import { readTopicDocument } from '../../src/server/topic-documents';
import { DOCUMENT_TEXT, PDF_DOCUMENT, TOPIC_DOCUMENT, WORD_DOCUMENT, documentFixture } from '../fixtures/topic-document';

describe('学习资料正文读取', () => {
  it('保留 PDF 各页正文和 Word 中文段落、表格内容', async () => {
    const pdf = await readTopicDocument(PDF_DOCUMENT);
    expect(pdf.text).toContain('Photosynthesis uses light energy.');
    expect(pdf.text).toContain('Plants absorb water and carbon dioxide.');
    expect(pdf.dataUrl).toBe(PDF_DOCUMENT.dataUrl);
    const word = await readTopicDocument(WORD_DOCUMENT);
    for (const text of ['学习目标：理解光合作用', '重点：叶绿体与光能转换。', '原料', '水和二氧化碳']) expect(word.text).toContain(text);
  });

  it('保留文本、Markdown 和 CSV 的文字及分隔符，支持 UTF-8 和带 BOM 的 UTF-16', async () => {
    expect((await readTopicDocument(TOPIC_DOCUMENT)).text).toBe(DOCUMENT_TEXT);
    for (const [name, mediaType, text] of [['学习.md', 'text/markdown', '# 光合作用\n- 叶绿体'], ['数据.csv', 'text/csv', '项目,金额\n书籍,120']]) {
      expect((await readTopicDocument({ name: name!, dataUrl: `data:${mediaType};base64,${Buffer.from(text!).toString('base64')}` })).text).toBe(text);
    }
    const data = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(DOCUMENT_TEXT, 'utf16le')]);
    expect((await readTopicDocument({ ...TOPIC_DOCUMENT, dataUrl: `data:text/plain;base64,${data.toString('base64')}` })).text).toBe(DOCUMENT_TEXT);
  });

  it('不能读取的文件应说明原因，不能提交空正文或悄悄截断资料', async () => {
    await expect(readTopicDocument(documentFixture('no-text.pdf', 'application/pdf'))).rejects.toThrow('没有可读取的文字');
    await expect(readTopicDocument(documentFixture('too-many-pages.pdf', 'application/pdf'))).rejects.toThrow('超过 100 页');
    await expect(readTopicDocument({ ...WORD_DOCUMENT, dataUrl: `${WORD_DOCUMENT.dataUrl.split(',')[0]},${Buffer.from('PK\x03\x04broken').toString('base64')}` })).rejects.toThrow('未损坏、未加密');
    for (const [data, message] of [[Buffer.from(' \n\t'), '没有可读取的文字'], [Buffer.from([0xff]), 'UTF-8'], [Buffer.from([0]), '不是可读取的文本'], [Buffer.from('字'.repeat(60_001)), '超过 6 万字符']] as const) {
      await expect(readTopicDocument({ ...TOPIC_DOCUMENT, dataUrl: `data:text/plain;base64,${data.toString('base64')}` })).rejects.toThrow(message);
    }
  });
});
