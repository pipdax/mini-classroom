import { readFileSync } from 'node:fs';

export const DOCUMENT_TEXT = '学习目标：理解光合作用。\n重点：叶绿体与光能转换。';
export const TOPIC_DOCUMENT = {
  name: '学习材料.txt',
  dataUrl: `data:text/plain;base64,${Buffer.from(DOCUMENT_TEXT).toString('base64')}`,
};

export function documentFixture(name: string, mediaType: string) {
  const data = readFileSync(new URL(`./topic-documents/${name}`, import.meta.url));
  return { name, dataUrl: `data:${mediaType};base64,${data.toString('base64')}` };
}

export const PDF_DOCUMENT = documentFixture('learning-notes.pdf', 'application/pdf');
export const WORD_DOCUMENT = documentFixture('learning-notes.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
