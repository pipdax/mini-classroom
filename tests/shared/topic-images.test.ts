import { describe, expect, it } from 'vitest';
import { MAX_TOPIC_IMAGE_BYTES, TopicImageSchema, TopicImagesSchema } from '../../src/shared/topic-images';
import { TopicInputSchema } from '../../src/shared/topic-planning';
import { TOPIC_IMAGE } from '../fixtures/topic-image';

describe('主题图片输入规则', () => {
  it('文字、图片和图文混合均可提交，完全空白不能提交', () => {
    expect(TopicInputSchema.parse({ content: ' 学摄影 ' }).content).toBe('学摄影');
    expect(TopicInputSchema.parse({ images: [TOPIC_IMAGE] })).toEqual({ content: '', images: [TOPIC_IMAGE] });
    expect(TopicInputSchema.parse({ content: ' 学构图 ', images: [TOPIC_IMAGE] }).content).toBe('学构图');
    expect(TopicInputSchema.safeParse({ content: ' ', images: [] }).success).toBe(false);
    expect(TopicInputSchema.safeParse({ content: '长'.repeat(2001), images: [TOPIC_IMAGE] }).success).toBe(false);
  });

  it('每条最多四张图片，文件大小按解码后的字节数限制', () => {
    expect(TopicImagesSchema.parse(Array(4).fill(TOPIC_IMAGE))).toHaveLength(4);
    expect(TopicImagesSchema.safeParse(Array(5).fill(TOPIC_IMAGE)).success).toBe(false);
    const bytes = Buffer.alloc(MAX_TOPIC_IMAGE_BYTES);
    Buffer.from(TOPIC_IMAGE.dataUrl.split(',')[1]!, 'base64').copy(bytes);
    expect(TopicImageSchema.safeParse({ ...TOPIC_IMAGE, dataUrl: `data:image/png;base64,${bytes.toString('base64')}` }).success).toBe(true);
    const oversized = Buffer.concat([bytes, Buffer.from([0])]);
    expect(TopicImageSchema.safeParse({ ...TOPIC_IMAGE, dataUrl: `data:image/png;base64,${oversized.toString('base64')}` }).success).toBe(false);
  });

  it.each([
    'https://example.com/image.png',
    `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`,
    'data:image/png;base64,',
    'data:image/png;base64,@@@@',
    'data:image/png;base64,iVBORw0KGgo',
    `data:image/png;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`,
    TOPIC_IMAGE.dataUrl.replace('image/png', 'image/jpeg'),
  ])('拒绝远程地址、不支持的格式、损坏编码和伪装内容：%s', dataUrl => {
    expect(TopicImageSchema.safeParse({ ...TOPIC_IMAGE, dataUrl }).success).toBe(false);
  });
});
