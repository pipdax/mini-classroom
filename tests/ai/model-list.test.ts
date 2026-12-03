import { afterEach, describe, expect, it, vi } from 'vitest';
import { listModels } from '../../src/ai/model-list';

const connection = { provider: 'openai-compatible' as const, baseUrl: 'https://models.example.test/proxy/v1/', apiKey: 'test-private-key' };

afterEach(() => vi.restoreAllMocks());

describe('获取可选择的模型名称', () => {
  it('使用填写的接口路径和密钥读取目录，去掉重复名称并保留服务商顺序', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [{ id: 'model-b' }, { id: 'model-a' }, { id: 'model-b' }] }));
    expect(await listModels(connection)).toEqual({ ok: true, models: ['model-b', 'model-a'], message: '' });
    const [url, options] = fetch.mock.calls[0]!;
    expect(String(url)).toBe('https://models.example.test/proxy/v1/models');
    expect(options?.headers).toMatchObject({ Authorization: 'Bearer test-private-key' });
    expect(options?.signal).toBeInstanceOf(AbortSignal);
    expect(options?.redirect).toBe('error');
  });

  it('不需要密钥的本地接口仍可获取目录', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [{ id: 'local-model' }] }));
    expect((await listModels({ ...connection, apiKey: '' })).models).toEqual(['local-model']);
    expect(fetch.mock.calls[0]![1]?.headers).not.toHaveProperty('Authorization');
  });

  it.each(['', 'https://api.anthropic.com/'])('Anthropic 地址为 %s 时使用官方接口和对应认证，并读完分页', async baseUrl => {
    const urls: string[] = [];
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      urls.push(String(url));
      return urls.length === 1
        ? Response.json({ data: [{ id: 'claude-new' }], has_more: true, last_id: 'claude-new' })
        : Response.json({ data: [{ id: 'claude-previous' }], has_more: false });
    });
    const result = await listModels({ ...connection, provider: 'anthropic', baseUrl });
    expect(result.models).toEqual(['claude-new', 'claude-previous']);
    expect(new URL(urls[0]!).origin).toBe('https://api.anthropic.com');
    expect(new URL(urls[0]!).pathname).toBe('/v1/models');
    expect(new URL(urls[1]!).searchParams.get('after_id')).toBe('claude-new');
    expect(fetch.mock.calls[0]![1]?.headers).toMatchObject({ 'x-api-key': connection.apiKey, 'anthropic-version': '2023-06-01' });
    expect(fetch.mock.calls[0]![1]?.headers).not.toHaveProperty('Authorization');
  });

  it('Gemini 读取所有分页，名称可直接用于配置，密钥不放在网址里', async () => {
    const urls: string[] = [];
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      urls.push(String(url));
      return urls.length === 1
        ? Response.json({ models: [{ name: 'models/gemini-fast' }], nextPageToken: 'next-page' })
        : Response.json({ models: [{ name: 'models/gemini-pro' }, { name: 'models/gemini-fast' }] });
    });
    expect(await listModels({ ...connection, provider: 'google', baseUrl: '' })).toEqual({ ok: true, models: ['gemini-fast', 'gemini-pro'], message: '' });
    expect(new URL(urls[0]!).pathname).toBe('/v1beta/models');
    expect(new URL(urls[1]!).searchParams.get('pageToken')).toBe('next-page');
    expect(urls.join(' ')).not.toContain(connection.apiKey);
    expect(fetch.mock.calls[0]![1]?.headers).toMatchObject({ 'x-goog-api-key': connection.apiKey });
  });

  it.each(['ftp://example.test/v1', 'localhost:8317', 'https://user:secret@example.test/v1', 'https://example.test/v1?key=secret', 'https://example.test/v1#models', ''])('无效地址 %s 不会发送请求', async baseUrl => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    expect((await listModels({ ...connection, baseUrl })).ok).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404, 405, 429, 500])('HTTP %s 返回可理解的失败说明，不回传服务商可能夹带的密钥', async status => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ error: `failed with ${connection.apiKey}` }, { status }));
    const result = await listModels(connection);
    expect(result).toMatchObject({ ok: false, models: [] });
    expect(result.message).not.toBe('');
    expect(JSON.stringify(result)).not.toContain(connection.apiKey);
  });

  it.each([{}, { data: null }, { data: [{ id: 123 }] }, { data: [{ id: '' }] }])('不把错误的目录响应当成成功：%j', async data => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(data));
    expect(await listModels(connection)).toMatchObject({ ok: false, models: [], message: '接口返回的模型列表格式无法识别' });
  });

  it('空列表是有效响应，页面可继续手动填写', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [] }));
    expect(await listModels(connection)).toEqual({ ok: true, models: [], message: '' });
  });

  it.each([
    [new SyntaxError('not JSON'), '格式无法识别'],
    [new DOMException('timed out', 'TimeoutError'), '超时'],
    [new TypeError(`network failure ${connection.apiKey}`), '地址和网络'],
  ])('解析或网络失败时提供说明，仍不暴露密钥', async (error, message) => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(error);
    const result = await listModels(connection);
    expect(result.ok).toBe(false);
    expect(result.message).toContain(message);
    expect(JSON.stringify(result)).not.toContain(connection.apiKey);
  });

  it('遇到重复分页游标停止请求，避免一直等待', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ models: [{ name: 'models/gemini-pro' }], nextPageToken: 'same-page' }));
    expect((await listModels({ ...connection, provider: 'google' })).ok).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
