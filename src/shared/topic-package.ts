import { z } from 'zod';
import { CONTRAST_FORM, EXPLAIN_FORMS, QUESTION_FORMS } from '../domain/forms';
import { CompleteSchema, FixSchema, McqSchema, PickLineSchema, ShortAnswerSchema } from './content';
import { TopicImageSchema } from './topic-images';

export const MAX_TOPIC_PACKAGE_BYTES = 64 * 1024 * 1024;
export const TOPIC_PACKAGE_FORMAT = 'mini-classroom-topic-package';
export const TOPIC_PACKAGE_VERSION = 1;

const Id = z.string().regex(/^[\w-]{1,128}$/, '学习包中的内容标识无效');
const Title = z.string().trim().min(1).max(200);
const Text = z.string().max(100_000);
const Question = z.union([McqSchema.strict(), ShortAnswerSchema.strict(), PickLineSchema.strict(), CompleteSchema.strict(), FixSchema.strict()]);
const Predict = z.object({
  scenario: Text,
  options: z.array(Text).min(2).max(4),
  answerIndex: z.number().int().nonnegative(),
  reveal: Text,
}).strict().refine(value => value.answerIndex < value.options.length, '预测题的答案序号越界');

const Lesson = z.object({
  pointId: Id,
  form: z.enum([...EXPLAIN_FORMS, CONTRAST_FORM]),
  questionForm: z.enum(QUESTION_FORMS),
  estSeconds: z.number().int().min(20).max(600),
  content: z.object({
    explanation: Text.min(1),
    check: Question,
    steps: z.array(Text).min(3).max(6).optional(),
    predict: Predict.optional(),
  }).strict(),
  // null 明确表示缺图占位；图片记录与正文引用仍须一一对应。
  images: z.array(z.object({ id: Id, dataUrl: TopicImageSchema.shape.dataUrl.nullable() }).strict()).max(20),
}).strict().superRefine((lesson, ctx) => {
  if (lesson.content.check.type !== lesson.questionForm) ctx.addIssue({ code: 'custom', message: '课程的题目形式与题目内容不一致' });
  if (lesson.form === 'explain_steps' && !lesson.content.steps) ctx.addIssue({ code: 'custom', message: '分步讲解缺少步骤' });
  if (lesson.form === 'explain_predict' && !lesson.content.predict) ctx.addIssue({ code: 'custom', message: '预测讲解缺少预测内容' });
});

/** 学习包只描述可复用的知识与教学内容，个人记录没有对应字段。 */
export const TopicPackageSchema = z.object({
  format: z.literal(TOPIC_PACKAGE_FORMAT),
  version: z.literal(TOPIC_PACKAGE_VERSION),
  exportedAt: z.string().datetime(),
  topics: z.array(z.object({
    id: Id,
    title: Title.max(100),
    goal: z.string().max(1000).nullable(),
    scope: z.array(z.string().trim().min(1).max(200)).max(8),
  }).strict()).min(1).max(100),
  domains: z.array(z.object({ id: Id, name: z.string().trim().min(1).max(30), parentId: Id.nullable() }).strict()).max(5000),
  points: z.array(z.object({
    id: Id,
    topicId: Id,
    title: Title,
    summary: z.string().trim().min(1).max(5000),
    position: z.number().int().nonnegative().max(1_000_000),
    domainId: Id.nullable(),
  }).strict()).min(1).max(5000),
  relations: z.array(z.object({ fromId: Id, toId: Id, type: z.enum(['prerequisite', 'composition', 'confusable']) }).strict()).max(25_000),
  lessons: z.array(Lesson).max(5000),
}).strict();

export type TopicPackage = z.infer<typeof TopicPackageSchema>;
export type PackageLesson = TopicPackage['lessons'][number];

export interface TopicPackagePreview {
  topics: { id: string; title: string; pointCount: number; lessonCount: number }[];
  pointCount: number;
  lessonCount: number;
  missingLessonCount: number;
  domainCount: number;
  imageCount: number;
  missingImageCount: number;
}

export const TopicPackageSelectionSchema = z.object({ topicIds: z.array(Id).min(1, '请选择至少一个学习主题').max(100) }).strict();
export const TopicPackageImportSchema = z.object({
  package: z.unknown(),
  topicNames: z.record(Id, z.string().trim().min(1, '主题名称不能为空').max(100, '主题名称不超过 100 字')).optional(),
}).strict();
