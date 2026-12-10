import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { matchedRoutes } from 'hono/route';
import { z } from 'zod';
import { AiSettingsPatchSchema } from '../ai-settings';
import { UserSettingsSchema } from '../settings';
import { describeLogError } from '../logging';
import { LOG_LEVELS, LoggingSettingsSchema, type LogLevel } from '../shared/logging';
import { REVIEW_INTENSITIES } from '../domain/review';
import { TopicTextSchema } from '../shared/topic-planning';
import { MAX_TOPIC_REQUEST_BYTES, TopicImagesSchema } from '../shared/topic-images';
import { TopicDocumentsInputSchema } from '../shared/topic-attachments';
import { MAX_TOPIC_PACKAGE_BYTES, TopicPackageImportSchema, TopicPackageSelectionSchema } from '../shared/topic-package';
import { MAX_BACKUP_UPLOAD_BYTES } from '../shared/backup';
import type { Services } from './services';
import { LearningError } from './views';

export interface AppDeps {
  services: Services;
  clock: () => Date;
  /** 前端页面地址；直接打开服务端根路径时跳转过去。未知时返回 null */
  frontendUrl?: () => string | null;
  /** 安装版的正式页面目录；不提供时保持源码版的前后端分离运行。 */
  webRoot?: string;
}

const TopicBody = z.object({ title: z.string().trim().min(1, '请输入学习主题').max(100, '主题名称不超过 100 字') });
const TopicDraftBody = z.object({ idea: TopicTextSchema, images: TopicImagesSchema.optional(), documents: TopicDocumentsInputSchema.optional() });
const DraftRevisionBody = z.object({ revision: z.number().int().nonnegative() });
const TopicMessageBody = DraftRevisionBody.extend({ message: TopicTextSchema, images: TopicImagesSchema.optional(), documents: TopicDocumentsInputSchema.optional() });
const TopicPatch = z
  .object({
    status: z.enum(['active', 'paused']).optional(),
    priority: z.number().int().min(1).max(3).optional(),
    reviewIntensity: z.enum(REVIEW_INTENSITIES).nullable().optional(),
  })
  .refine((p) => p.status !== undefined || p.priority !== undefined || p.reviewIntensity !== undefined, '没有要修改的内容');
const PlacementBody = z.object({ background: z.string().trim().max(500, '背景自述不超过 500 字') });
const PlacementAnswerBody = z.object({ pointId: z.string(), choice: z.number().int().min(-1) });
const NextSessionBody = z.object({
  // 可选的补充说明；全是空白时当作没写
  guidance: z.string().trim().max(500, '补充说明不超过 500 字').optional(),
  device: z.enum(['desktop', 'mobile']).optional(),
  timeZone: z.string().optional(),
  fresh: z.boolean().optional(),
});
const PreviewQuery = z.object({ device: z.enum(['desktop', 'mobile']).optional(), timeZone: z.string().optional() });
const AttemptBody = z.object({
  sessionId: z.string(),
  itemId: z.string(),
  answer: z.union([z.object({ choice: z.number().int() }), z.object({ text: z.string() })]),
  durationMs: z.number().int().nonnegative().optional(),
});
const RatingBody = z.object({ selfRating: z.enum(['hard', 'good', 'easy']) });
const AppealBody = z.object({ reason: z.string().trim().min(1, '请写明申诉理由').max(1000, '申诉理由不超过 1000 字') });
const ThreadBody = z.object({ sessionId: z.string().optional(), pointId: z.string().optional() });
const ThreadQuery = z.object({ sessionId: z.string().optional(), pointId: z.string().optional() });
const AskBody = z.object({
  threadId: z.string(),
  itemId: z.string().optional(),
  pointId: z.string().optional(),
  quote: z.string().trim().max(2000, '引用的内容不超过 2000 字').optional(),
  question: z.string().trim().min(1, '请输入问题').max(1000, '问题不超过 1000 字'),
  aboutDomain: z.boolean().optional(),
});
const SuggestBody = z.object({ hint: z.string().trim().max(100, '附加说明不超过 100 字').optional() });
const AcceptBody = z.object({
  anchorPointId: z.string(),
  points: z
    .array(z.object({ title: z.string().trim().min(1).max(60), summary: z.string().trim().min(1).max(300), kind: z.enum(['prerequisite', 'extension']) }))
    .min(1, '请至少选一个知识点')
    .max(4),
});
const RevisitBody = z.object({ resumeTopicIds: z.array(z.string()) });
const RelearnBody = z.object({ knowledgePointIds: z.array(z.string()).min(1, '请选择要重新学习的知识点') });
const LearningChoiceBody = z.object({ excluded: z.boolean() });
const DeleteHistoryItemBody = z.object({ deleteKnowledgePoint: z.boolean().default(false) }).strict();
const ExistingBody = z.object({ text: z.string().trim().min(1, '请输入已有知识').max(100, '已有知识不超过 100 字') });
const DomainName = z.string().trim().min(1, '请输入领域名称').max(30, '领域名称不超过 30 字');
const DomainBody = z.object({ name: DomainName, parentId: z.string().nullable() });
const DomainPatch = z.object({ name: DomainName });
const AssignmentBody = z.object({
  assignments: z.array(z.object({ kind: z.enum(['point', 'existing']), id: z.string(), domainId: z.string() })).min(1, '请至少选一项'),
});
const AdviceBody = z.object({ pointId: z.string(), threadId: z.string() });
const AdoptBody = z.object({
  pointId: z.string(),
  domainId: z.string().nullable(),
  create: z.array(z.object({ name: DomainName, candidates: z.array(DomainName).max(3) })).max(5),
});
const ReviewQuery = z.object({ timeZone: z.string().min(1), topicId: z.string().optional() });
const TimeZoneQuery = z.object({ timeZone: z.string().min(1) });
const DayParam = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD');
const SettingsPatch = UserSettingsSchema.partial().extend({ applyToCurrentSession: z.boolean().optional() })
  .refine((patch) => !patch.applyToCurrentSession || patch.reviewIntensity !== undefined, '修改本次课程时请指定复习强度');
const AiConnectionBody = z.object({ target: z.enum(['text', 'image']), patch: AiSettingsPatchSchema.default({}) });

/** 组装 HTTP 应用；依赖由调用方注入，便于测试。 */
export function createApp({ services, clock, frontendUrl, webRoot }: AppDeps) {
  const { learning, topicPlanning, knowledge, domains, placement, preferences, asking, illustrations, cheatsheets, topicPackages, backups, logging } = services;
  const app = new Hono();
  let activeWrites = 0;

  app.use('/api/*', async (c, next) => {
    const started = performance.now();
    await next();
    // 安装版还有末尾的静态资源通配路由，应选中实际接口的路由模板。
    const path = matchedRoutes(c).find(route => route.method === c.req.method)?.path ?? '/api/*';
    const status = c.res.status;
    if (status < 400 && ['/api/logs', '/api/settings/logging', '/api/health'].includes(path)) return;
    let level: LogLevel = 'info';
    if (status >= 500) level = 'error';
    else if (status >= 400) level = 'warn';
    else if (c.req.method === 'GET') level = 'debug';
    const method = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(c.req.method) ? c.req.method : 'OTHER';
    // 只记录路由模板和状态，不记录路径参数、查询串、请求头或正文。
    logging.write({ level, source: 'http', message: `${method} ${path} → ${status} · ${Math.round(performance.now() - started)} ms${c.error ? ` · ${describeLogError(c.error)}` : ''}` }, clock());
  });

  // 只监听本机仍会收到恶意网页的请求；同时限制 Host、来源和浏览器跨站访问。
  app.use('*', async (c, next) => {
    const requestUrl = new URL(c.req.url);
    const host = c.req.header('Host');
    if (!isLocalHttpUrl(requestUrl) || (host && host.toLowerCase() !== requestUrl.host)) {
      return c.json({ error: '只允许通过本机地址访问' }, 403);
    }
    if (c.req.header('Sec-Fetch-Site') === 'cross-site') {
      return c.json({ error: '不允许跨站访问本机服务' }, 403);
    }
    const origin = c.req.header('Origin');
    if (origin) {
      const frontend = frontendUrl?.();
      let frontendOrigin: string | undefined;
      if (frontend) {
        const url = new URL(frontend);
        if (isLocalHttpUrl(url)) frontendOrigin = url.origin;
      }
      if (origin !== requestUrl.origin && origin !== frontendOrigin) {
        return c.json({ error: '请求来源不是微课堂页面' }, 403);
      }
    }
    await next();
  });

  // 恢复本身同步提交；提前开始的异步作答、生成等必须先完成，不能在覆盖后写回旧状态。
  app.use('/api/*', async (c, next) => {
    const writes = !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)
      && c.req.path !== '/api/backups/preview' && c.req.path !== '/api/backups/restore';
    if (writes) activeWrites++;
    try {
      await next();
    } finally {
      if (writes) activeWrites--;
    }
  });

  const body = async <T>(c: { req: { json(): Promise<unknown>; header(name: string): string | undefined } }, schema: z.ZodType<T>) => {
    const contentType = c.req.header('Content-Type')?.split(';')[0]?.trim().toLowerCase();
    if (contentType !== 'application/json') throw new LearningError('请求体必须使用 application/json', 415);
    return schema.parse(await c.req.json().catch(() => ({})));
  };

  app.onError((error, c) => {
    if (error instanceof LearningError) return c.json({ error: error.message }, error.status);
    if (error instanceof z.ZodError) return c.json({ error: error.issues.map((i) => i.message).join('；') }, 400);
    return c.json({ error: '服务内部错误' }, 500);
  });

  // 服务端只提供 /api 接口；有人直接打开服务端地址时，带去前端页面而不是显示 404
  if (!webRoot) {
    app.get('/', (c) => {
      const url = frontendUrl?.() ?? null;
      return url ? c.redirect(url) : c.text('这是微课堂的接口服务，页面请打开前端地址（start.sh 启动时会打印）。');
    });
  }

  app.get('/api/health', (c) => c.json({ ok: true }));

  // ---------- 学习主题与摸底诊断 ----------

  const topicBodyLimit = bodyLimit({
    maxSize: MAX_TOPIC_REQUEST_BYTES,
    onError: c => c.json({ error: '附件总大小过大，每条消息最多 4 个，每个不超过 5 MB' }, 413),
  });
  app.get('/api/topic-drafts', c => c.json({ drafts: topicPlanning.list() }));
  app.post('/api/topic-drafts', topicBodyLimit, async c => {
    const { idea, images, documents } = await body(c, TopicDraftBody);
    return c.json(await topicPlanning.create({ content: idea, images, documents }, clock()), 201);
  });
  app.get('/api/topic-drafts/:id', c => c.json(topicPlanning.get(c.req.param('id'))));
  app.post('/api/topic-drafts/:id/messages', topicBodyLimit, async c => {
    const { message, images, documents, revision } = await body(c, TopicMessageBody);
    return c.json(await topicPlanning.addMessage(c.req.param('id'), { content: message, images, documents }, revision, clock()), 201);
  });
  app.post('/api/topic-drafts/:id/reply', async c =>
    c.json(await topicPlanning.reply(c.req.param('id'), (await body(c, DraftRevisionBody)).revision, clock())),
  );
  app.post('/api/topic-drafts/:id/confirm', async c =>
    c.json(await topicPlanning.confirm(c.req.param('id'), (await body(c, DraftRevisionBody)).revision, clock())),
  );

  app.get('/api/topics', (c) => c.json({ topics: learning.listTopics() }));
  app.post('/api/topics', async (c) => c.json(learning.startTopic((await body(c, TopicBody)).title, clock()), 201));
  app.patch('/api/topics/:id', async (c) => c.json(learning.updateTopic(c.req.param('id'), await body(c, TopicPatch), clock())));
  app.delete('/api/topics/:id', (c) => c.json(knowledge.deleteTopic(c.req.param('id'), clock())));

  app.get('/api/topics/:id/placement', (c) => c.json(placement.status(c.req.param('id'), clock())));
  app.post('/api/topics/:id/placement', async (c) =>
    c.json(placement.begin(c.req.param('id'), (await body(c, PlacementBody)).background, clock())),
  );
  app.post('/api/topics/:id/placement/answer', async (c) => {
    const { pointId, choice } = await body(c, PlacementAnswerBody);
    return c.json(placement.answer(c.req.param('id'), pointId, choice, clock()));
  });
  app.post('/api/topics/:id/placement/skip', (c) => c.json(placement.skip(c.req.param('id'), clock())));

  // ---------- 微课堂 ----------

  app.get('/api/sessions/preview', (c) => {
    const { device, timeZone } = PreviewQuery.parse(c.req.query());
    return c.json(learning.previewNext(clock(), { device, timeZone }));
  });
  app.post('/api/sessions/next', async (c) => {
    const { guidance, device, timeZone, fresh } = await body(c, NextSessionBody);
    return c.json(await learning.nextSession(clock(), { guidance: guidance || undefined, device, timeZone, fresh }));
  });
  app.post('/api/sessions/:id/finish', (c) => c.json(learning.finishSession(c.req.param('id'), clock())));
  app.post('/api/sessions/:id/items/:itemId/regenerate', async (c) =>
    c.json(await learning.regenerateSessionItem(c.req.param('id'), c.req.param('itemId'), clock())),
  );
  app.post('/api/attempts', async (c) => c.json(await learning.submitAttempt(await body(c, AttemptBody), clock()), 201));
  app.post('/api/attempts/:id/rating', async (c) =>
    c.json(learning.rateAttempt(c.req.param('id'), (await body(c, RatingBody)).selfRating, clock())),
  );
  app.post('/api/attempts/:id/appeal', async (c) =>
    c.json(await learning.appealAttempt(c.req.param('id'), (await body(c, AppealBody)).reason, clock())),
  );
  app.get('/api/ask-threads', (c) => c.json({ threads: asking.listThreads(ThreadQuery.parse(c.req.query())) }));
  app.post('/api/ask-threads', async (c) => c.json(asking.createThread(await body(c, ThreadBody), clock()), 201));
  app.post('/api/ask-threads/:id/suggest', async (c) => {
    const { hint } = await body(c, SuggestBody);
    return c.json(await asking.suggest(c.req.param('id'), hint || undefined));
  });
  app.post('/api/asks', async (c) => {
    const input = await body(c, AskBody);
    return c.json(await asking.ask({ ...input, quote: input.quote || undefined }, clock()), 201);
  });
  app.post('/api/asks/accept', async (c) => c.json(asking.accept(await body(c, AcceptBody), clock()), 201));
  app.post('/api/revisit', async (c) => c.json(learning.answerRevisit((await body(c, RevisitBody)).resumeTopicIds, clock())));

  // ---------- 认知地图、回看、重新学习 ----------

  app.get('/api/map', (c) => c.json(knowledge.cognitiveMap(clock())));
  app.get('/api/points/:id', (c) => c.json(knowledge.pointDetail(c.req.param('id'))));
  app.delete('/api/points/:id', (c) => c.json(knowledge.deletePoint(c.req.param('id'), clock())));
  app.patch('/api/points/:id/learning', async (c) =>
    c.json(knowledge.setLearningExcluded(c.req.param('id'), (await body(c, LearningChoiceBody)).excluded, clock())),
  );
  app.get('/api/review-days', (c) => c.json({ days: knowledge.reviewDays(ReviewQuery.parse(c.req.query())) }));
  app.get('/api/review-days/:day', (c) =>
    c.json(knowledge.dayReview({ day: DayParam.parse(c.req.param('day')), ...ReviewQuery.parse(c.req.query()) })),
  );
  app.delete('/api/history/sessions/:id/items/:itemId', async (c) => c.json(knowledge.deleteHistoryItem({
    sessionId: c.req.param('id'), itemId: c.req.param('itemId'), ...await body(c, DeleteHistoryItemBody),
  }, clock())));
  app.post('/api/relearn', async (c) => c.json(knowledge.relearnPoints((await body(c, RelearnBody)).knowledgePointIds, clock())));
  app.post('/api/existing-knowledge', async (c) => c.json(knowledge.addExistingKnowledge((await body(c, ExistingBody)).text, clock()), 201));
  app.delete('/api/existing-knowledge/:id', (c) => c.json(knowledge.removeExistingKnowledge(c.req.param('id'))));

  // ---------- 领域树 ----------

  app.post('/api/domains', async (c) => c.json(domains.create(await body(c, DomainBody), clock()), 201));
  app.patch('/api/domains/:id', async (c) => c.json(domains.rename(c.req.param('id'), (await body(c, DomainPatch)).name)));
  app.delete('/api/domains/:id', (c) => c.json(domains.remove(c.req.param('id'))));
  app.post('/api/domains/classify', (c) => c.json(domains.retryClassification(clock())));
  app.post('/api/domain-assignments', async (c) => c.json(domains.assign((await body(c, AssignmentBody)).assignments)));
  app.get('/api/sessions/:id/domain-review', (c) => c.json(domains.sessionReview(c.req.param('id'))));
  app.post('/api/domain-advice', async (c) => c.json(await domains.advise(await body(c, AdviceBody))));
  app.post('/api/domain-advice/adopt', async (c) => c.json(domains.adopt(await body(c, AdoptBody), clock())));

  // ---------- 速查表与导出 ----------

  app.get('/api/illustrations/:id', (c) => c.json(illustrations.status(c.req.param('id'))));
  app.post('/api/illustrations/:id/retry', (c) => c.json(illustrations.retry(c.req.param('id'), clock())));
  app.get('/api/illustrations/:id/image', (c) => {
    const { data, mediaType } = illustrations.image(c.req.param('id'));
    // 画好后不再改变，浏览器可以一直缓存
    return c.body(new Uint8Array(data), 200, { 'Content-Type': mediaType, 'Cache-Control': 'private, max-age=31536000, immutable' });
  });

  app.get('/api/cheatsheets', (c) => c.json({ cheatsheets: cheatsheets.list() }));
  app.get('/api/cheatsheets/:topicId', (c) => c.json(cheatsheets.get(c.req.param('topicId'))));
  app.post('/api/cheatsheets/:topicId/refresh', (c) => c.json(cheatsheets.refresh(c.req.param('topicId'), clock())));

  app.use('/api/topic-packages/*', bodyLimit({
    maxSize: MAX_TOPIC_PACKAGE_BYTES + 1024 * 1024,
    onError: c => c.json({ error: '学习包过大，请减少导出的主题数量' }, 413),
  }));
  app.post('/api/topic-packages/export/preview', async (c) => {
    const input = await body(c, TopicPackageSelectionSchema);
    return c.json(topicPackages.previewExport(input.topicIds));
  });
  app.post('/api/topic-packages/export', async (c) => {
    const input = await body(c, TopicPackageSelectionSchema);
    return c.json(topicPackages.exportPackage(input.topicIds, clock()));
  });
  app.post('/api/topic-packages/import/preview', async (c) => {
    const input = await body(c, TopicPackageImportSchema);
    return c.json(topicPackages.previewImport(input.package));
  });
  app.post('/api/topic-packages/import', async (c) => {
    const input = await body(c, TopicPackageImportSchema);
    return c.json(topicPackages.importPackage(input.package, input.topicNames, clock()), 201);
  });

  // ---------- 个人备份与恢复 ----------

  app.use('/api/backups/*', bodyLimit({
    maxSize: MAX_BACKUP_UPLOAD_BYTES,
    onError: c => c.json({ error: '备份文件超过 64 MB，无法导入' }, 413),
  }));
  app.get('/api/backups/download', (c) => {
    const { filename, data } = backups.exportBackup(clock());
    c.header('Content-Type', 'application/gzip');
    c.header('Content-Disposition', `attachment; filename="weiketang-backup.gz"; filename*=UTF-8''${encodeURIComponent(filename)}`);
    c.header('Cache-Control', 'no-store');
    return c.body(new Uint8Array(data));
  });
  const backupBytes = async (c: { req: { header(name: string): string | undefined; arrayBuffer(): Promise<ArrayBuffer> } }) => {
    const type = c.req.header('Content-Type')?.split(';')[0]?.trim().toLowerCase();
    if (!['application/octet-stream', 'application/gzip', 'application/x-gzip'].includes(type ?? '')) {
      throw new LearningError('请选择微课堂导出的备份文件', 415);
    }
    return Buffer.from(await c.req.arrayBuffer());
  };
  app.post('/api/backups/preview', async (c) => c.json(backups.previewBackup(await backupBytes(c))));
  app.post('/api/backups/restore', async (c) => {
    const data = await backupBytes(c);
    if (activeWrites > 0) throw new LearningError('还有课程生成、作答或保存正在进行，请完成后再恢复备份', 409);
    return c.json(backups.restoreBackup(data, clock()));
  });

  // ---------- 设置与今天的安排 ----------

  app.get('/api/settings/logging', c => c.json(logging.getSettings()));
  app.put('/api/settings/logging', async c => c.json(logging.updateSettings(await body(c, LoggingSettingsSchema.partial().strict()), clock())));
  app.get('/api/logs', c => {
    const { level } = z.object({ level: z.enum(LOG_LEVELS).optional() }).parse(c.req.query());
    try {
      return c.json(logging.preview(level));
    } catch {
      return c.json({ error: '日志读取失败，请检查本机存储空间和数据目录权限后重试。' }, 503);
    }
  });
  app.delete('/api/logs', c => {
    try {
      return c.json(logging.clear());
    } catch {
      return c.json({ error: '日志清除失败，请检查本机存储空间和数据目录权限后重试。' }, 503);
    }
  });
  app.get('/api/onboarding', (c) => c.json(preferences.getOnboarding()));
  app.post('/api/onboarding/dismiss', (c) => c.json(preferences.dismissOnboarding(clock())));
  app.get('/api/settings', (c) => c.json(preferences.getSettings()));
  app.put('/api/settings', async (c) => {
    const { applyToCurrentSession, ...patch } = await body(c, SettingsPatch);
    const at = clock();
    const save = () => preferences.updateSettings(patch, at);
    return c.json(applyToCurrentSession
      ? await learning.updateCurrentReviewIntensity(patch.reviewIntensity!, at, save)
      : save());
  });
  app.get('/api/settings/ai', (c) => c.json(preferences.getAiSettings()));
  app.put('/api/settings/ai', async (c) => c.json(preferences.updateAiSettings(await body(c, AiSettingsPatchSchema), clock())));
  app.post('/api/settings/ai/models', async (c) => {
    const { target, patch } = await body(c, AiConnectionBody);
    return c.json(await preferences.listAiModels(target, patch));
  });
  app.post('/api/settings/ai/test', async (c) => {
    const { target, patch } = await body(c, AiConnectionBody);
    return c.json(await preferences.testAi(target, patch));
  });
  app.get('/api/today', (c) => c.json(preferences.today(clock(), TimeZoneQuery.parse(c.req.query()).timeZone)));

  // 页面与接口使用同一来源，安装版不需要开发服务器或放宽跨站限制。
  if (webRoot) {
    app.all('/api/*', (c) => c.notFound());
    app.use('*', serveStatic({ root: webRoot }));
  }
  return app;
}

/** 精确匹配本机 HTTP 地址，拒绝任意域名指向回环地址的 DNS 重绑定请求。 */
function isLocalHttpUrl(url: URL): boolean {
  return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost') && !url.username && !url.password;
}
