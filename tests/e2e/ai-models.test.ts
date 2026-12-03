import { afterEach, describe, expect, it, vi } from 'vitest';
import { readAiSettings } from '../../src/ai-settings';
import { createHarness } from '../fixtures/harness';

afterEach(() => vi.restoreAllMocks());

describe('设置页获取模型列表', () => {
  it('首次配置只填地址和密钥即可获取，不要求模型名称，不保存或调用模型', async () => {
    const { call, db, calls } = createHarness();
    const before = readAiSettings(db, {});
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [{ id: 'available-model' }] }));
    const result = await call('POST', '/api/settings/ai/models', {
      target: 'text', patch: { text: { baseUrl: 'https://new.example.test/v1', apiKey: 'new-key' } },
    });
    expect(result).toEqual({ status: 200, body: { ok: true, models: ['available-model'], message: '' } });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(readAiSettings(db, {})).toEqual(before);
    expect(calls).toHaveLength(0);
  });

  it('密钥输入框留空时沿用已保存密钥，接口只返回模型名称', async () => {
    const { call } = createHarness();
    const secret = 'saved-private-api-key';
    await call('PUT', '/api/settings/ai', { text: { baseUrl: 'https://text.example.test/v1', apiKey: secret, model: 'current-model' } });
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [{ id: 'choice', metadata: secret }] }));
    const result = await call('POST', '/api/settings/ai/models', { target: 'text', patch: { text: { model: '' } } });
    expect(result.body).toEqual({ ok: true, models: ['choice'], message: '' });
    expect(fetch.mock.calls[0]![1]?.headers).toMatchObject({ Authorization: `Bearer ${secret}` });
    expect(JSON.stringify(result.body)).not.toContain(secret);
    expect((await call('GET', '/api/settings/ai')).body.text.model).toBe('current-model');
  });

  it('画图模型可以沿用文本连接，也可以使用尚未保存的独立连接', async () => {
    const { call } = createHarness();
    await call('PUT', '/api/settings/ai', { text: { baseUrl: 'https://text.example.test/v1', apiKey: 'text-key', model: 'text-model' } });
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ data: [{ id: 'image-model' }] }));
    expect((await call('POST', '/api/settings/ai/models', { target: 'image' })).body.models).toEqual(['image-model']);
    expect(String(fetch.mock.calls[0]![0])).toBe('https://text.example.test/v1/models');
    expect(fetch.mock.calls[0]![1]?.headers).toMatchObject({ Authorization: 'Bearer text-key' });
    await call('POST', '/api/settings/ai/models', { target: 'image', patch: { image: { baseUrl: 'https://images.example.test/v1', apiKey: 'image-key' } } });
    expect(String(fetch.mock.calls[1]![0])).toBe('https://images.example.test/v1/models');
    expect(fetch.mock.calls[1]![1]?.headers).toMatchObject({ Authorization: 'Bearer image-key' });
    expect((await call('GET', '/api/settings/ai')).body.image.apiKeyHint).toBeNull();
  });

  it('文本使用其他接口格式时，画图不能误用其地址获取目录', async () => {
    const { call } = createHarness();
    await call('PUT', '/api/settings/ai', { text: { provider: 'anthropic', baseUrl: 'https://claude.example.test/v1', apiKey: 'claude-key', model: 'claude-model' } });
    const fetch = vi.spyOn(globalThis, 'fetch');
    expect((await call('POST', '/api/settings/ai/models', { target: 'image' })).body.ok).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('手动填写不在目录中的名称仍可保存', async () => {
    const { call } = createHarness();
    const result = await call('PUT', '/api/settings/ai', { text: { baseUrl: 'https://text.example.test/v1', apiKey: 'key', model: 'my-private-model' } });
    expect(result.status).toBe(200);
    expect(result.body.text.model).toBe('my-private-model');
  });

  it('拒绝跨站请求和无效参数，避免外部网页调用带密钥的模型目录', async () => {
    const { app, call } = createHarness();
    const fetch = vi.spyOn(globalThis, 'fetch');
    const response = await app.request('/api/settings/ai/models', {
      method: 'POST',
      headers: { Origin: 'https://attacker.invalid', 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'text', patch: { text: { baseUrl: 'https://attacker.invalid' } } }),
    });
    expect(response.status).toBe(403);
    expect((await call('POST', '/api/settings/ai/models', { target: 'other' })).status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });
});
