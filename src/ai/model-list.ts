import { z } from 'zod';
import type { TextModelConfig } from './gateway';

type ModelConnection = Pick<TextModelConfig, 'provider' | 'baseUrl' | 'apiKey'>;

export interface ModelListResult {
  ok: boolean;
  models: string[];
  message: string;
}

const ModelId = z.string().trim().min(1);
const IdList = z.object({
  data: z.array(z.object({ id: ModelId })),
  has_more: z.boolean().optional(),
  last_id: z.string().nullable().optional(),
});
const GoogleList = z.object({
  models: z.array(z.object({ name: ModelId })),
  nextPageToken: z.string().optional(),
});

/** 读取服务商的模型目录；只需要连接信息，不调用模型或保存配置。 */
export async function listModels({ provider, baseUrl, apiKey }: ModelConnection): Promise<ModelListResult> {
  const failed = (message: string): ModelListResult => ({ ok: false, models: [], message });
  let address = baseUrl.trim().replace(/\/+$/, '');
  if (provider === 'anthropic' && (!address || address === 'https://api.anthropic.com')) address = 'https://api.anthropic.com/v1';
  if (provider === 'google' && !address) address = 'https://generativelanguage.googleapis.com/v1beta';
  if (!address) return failed('请先填写接口地址');

  let url: URL;
  try {
    url = new URL(address);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      return failed('请填写有效的 http:// 或 https:// 接口地址，不要包含密钥或查询参数');
    }
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/models`;
  } catch {
    return failed('请填写有效的 http:// 或 https:// 接口地址');
  }

  const headers: Record<string, string> = { Accept: 'application/json' };
  const key = apiKey.trim();
  if (provider === 'anthropic') {
    headers['x-api-key'] = key;
    headers['anthropic-version'] = '2023-06-01';
    url.searchParams.set('limit', '1000');
  } else if (provider === 'google') {
    headers['x-goog-api-key'] = key;
    url.searchParams.set('pageSize', '1000');
  } else if (key) {
    headers.Authorization = `Bearer ${key}`;
  }

  const signal = AbortSignal.timeout(10_000);
  const models = new Set<string>();
  const cursors = new Set<string>();
  try {
    for (let page = 0; page < 20; page += 1) {
      const response = await fetch(url, { headers, signal, redirect: 'error' });
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) return failed('无法获取模型列表，请检查 API 密钥和访问权限');
        if (response.status === 404 || response.status === 405) return failed('该地址未提供模型列表，请检查接口地址');
        return failed(`获取模型列表失败（HTTP ${response.status}）`);
      }
      const data: unknown = await response.json();
      let nextCursor = '';
      if (provider === 'google') {
        const result = GoogleList.parse(data);
        for (const model of result.models) {
          const id = model.name.replace(/^models\//, '');
          if (id) models.add(id);
        }
        nextCursor = result.nextPageToken ?? '';
        if (nextCursor) url.searchParams.set('pageToken', nextCursor);
      } else {
        const result = IdList.parse(data);
        for (const model of result.data) models.add(model.id);
        if (provider === 'anthropic' && result.has_more) {
          if (!result.last_id) return failed('模型列表分页信息不完整，请稍后重试');
          nextCursor = result.last_id;
          url.searchParams.set('after_id', nextCursor);
        }
      }
      if (!nextCursor) return { ok: true, models: [...models], message: '' };
      if (cursors.has(nextCursor)) return failed('模型列表分页重复，请稍后重试');
      cursors.add(nextCursor);
    }
    return failed('模型列表页数过多，请手动填写模型名称');
  } catch (error) {
    if (signal.aborted || (error instanceof Error && error.name === 'TimeoutError')) return failed('获取模型列表超时，请稍后重试');
    if (error instanceof z.ZodError || error instanceof SyntaxError) return failed('接口返回的模型列表格式无法识别');
    return failed('无法连接模型列表接口，请检查地址和网络');
  }
}
