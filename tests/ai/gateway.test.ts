import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { AiOutputError, type TextModelConfig, createStructuredModel, illustratorFromConfig, modelFromConfig, testTextConnection } from '../../src/ai/gateway';
import { TOPIC_IMAGE } from '../fixtures/topic-image';

/** 依次返回给定文本的 Mock 模型，并记录调用次数 */
function mockModel(texts: string[]) {
  let calls = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      const text = texts[Math.min(calls, texts.length - 1)]!;
      calls += 1;
      return {
        content: [{ type: 'text', text }],
        finishReason: { unified: 'stop', raw: undefined },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 10, text: 10, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
  return { model, calls: () => calls };
}

const schema = z.object({ score: z.number() }).refine((v) => v.score >= 0, '分数不能为负');
const request = { name: 'score', schema, system: '系统提示', prompt: '用户提示' };

afterEach(() => vi.restoreAllMocks());

describe('结构化生成网关', () => {
  it('输出合法时直接返回校验后的结果', async () => {
    const { model, calls } = mockModel(['{"score": 3}']);
    await expect(createStructuredModel(model).generate(request)).resolves.toEqual({ score: 3 });
    expect(calls()).toBe(1);
  });

  it('违反 refine 规则时重试，重试成功则返回', async () => {
    const { model, calls } = mockModel(['{"score": -1}', '{"score": 5}']);
    await expect(createStructuredModel(model).generate(request)).resolves.toEqual({ score: 5 });
    expect(calls()).toBe(2);
  });

  it('输出不是 JSON 时同样重试', async () => {
    const { model } = mockModel(['好的，这是结果：score=3', '{"score": 3}']);
    await expect(createStructuredModel(model).generate(request)).resolves.toEqual({ score: 3 });
  });

  it.each(['连接正常', '{"message":"连接正常"}', '{"score":"连接正常"}'])('课程生成仍拒绝含连接测试通过字样的非法结构：%s', async (text) => {
    const { model, calls } = mockModel([text]);
    await expect(createStructuredModel(model).generate(request)).rejects.toBeInstanceOf(AiOutputError);
    expect(calls()).toBe(3);
  });

  it('连续不合法达到上限后放弃，抛出 AiOutputError', async () => {
    const { model, calls } = mockModel(['{"score": -1}']);
    await expect(createStructuredModel(model, { maxAttempts: 3 }).generate(request)).rejects.toBeInstanceOf(AiOutputError);
    expect(calls()).toBe(3);
  });

  it('用户消息末尾写明只输出 JSON 及完整 Schema，系统提示保持业务原文', async () => {
    const { model } = mockModel(['{"score": 3}']);
    await createStructuredModel(model).generate(request);
    const [call] = model.doGenerateCalls;
    expect(call!.prompt.find(message => message.role === 'system')!.content).toBe('系统提示');
    const user = call!.prompt.find(message => message.role === 'user')!.content as { type: string; text: string }[];
    const text = user.map(part => part.text).join('');
    expect(text.startsWith('用户提示\n\n')).toBe(true);
    expect(text).toContain('只能是一个 JSON 对象');
    // 提示词里的 Schema 必须与 API 参数里的一致，不能各写一份
    const schemaText = text.slice(text.indexOf('{'));
    expect(JSON.parse(schemaText)).toEqual((call!.responseFormat as { schema: unknown }).schema);
    expect(JSON.parse(schemaText)).toHaveProperty('properties.score.type', 'number');
  });

  it.each([
    '```json\n{"score": 3}\n```',
    '```\n{"score": 3}\n```',
    '  ```JSON\r\n{"score": 3}\r\n```\n',
  ])('整条回复是一层代码块包住的 JSON 时取出后照常校验：%j', async (text) => {
    const { model, calls } = mockModel([text]);
    await expect(createStructuredModel(model).generate(request)).resolves.toEqual({ score: 3 });
    expect(calls()).toBe(1);
  });

  it.each([
    ['代码块内违反 refine 规则', '```json\n{"score": -1}\n```'],
    ['代码块内字段类型错误', '```json\n{"score": "3"}\n```'],
    ['代码块内不是 JSON', '```json\nscore=3\n```'],
    ['正文夹带代码块', '结果如下：\n```json\n{"score": 3}\n```'],
    ['代码块后还有正文', '```json\n{"score": 3}\n```\n以上是结果'],
    ['正文夹带裸 JSON', '好的 {"score": 3}'],
    ['两个代码块', '```json\n{"score": 3}\n```\n```json\n{"score": 4}\n```'],
  ])('不从混合内容中截取 JSON，也不放宽校验：%s', async (_case, text) => {
    const { model, calls } = mockModel([text]);
    await expect(createStructuredModel(model).generate(request)).rejects.toBeInstanceOf(AiOutputError);
    expect(calls()).toBe(3);
  });

  it('将图片作为完整图像内容传给模型，结构化输出重试时仍携带图片', async () => {
    const { model } = mockModel(['无效输出', '{"score": 3}']);
    await expect(createStructuredModel(model).generate({
      ...request, images: [{ label: '用户提供的学习材料', dataUrl: TOPIC_IMAGE.dataUrl }],
    })).resolves.toEqual({ score: 3 });
    expect(model.doGenerateCalls).toHaveLength(2);
    for (const call of model.doGenerateCalls) {
      const user = call.prompt.find(message => message.role === 'user')!;
      expect(user.content).toEqual([
        { type: 'text', text: expect.stringMatching(/^用户提示\n\n输出格式：/) },
        { type: 'text', text: '用户提供的学习材料' },
        expect.objectContaining({ type: 'file', mediaType: 'image/png', data: { type: 'data', data: TOPIC_IMAGE.dataUrl.split(',')[1] } }),
      ]);
    }
  });
});

describe('按配置选择模型供应商（ADR 0005）', () => {
  const text = (patch: Partial<TextModelConfig>): TextModelConfig => ({
    provider: 'openai-compatible',
    baseUrl: 'http://localhost:8317/v1',
    model: 'm',
    apiKey: '',
    reasoningEffort: '',
    structuredOutputs: true,
    ...patch,
  });

  it('OpenAI 兼容、Anthropic、Gemini 三种格式都能构建', () => {
    expect(modelFromConfig(text({})).generate).toBeTypeOf('function');
    expect(modelFromConfig(text({ provider: 'anthropic', baseUrl: '', model: 'claude-sonnet-5-5', apiKey: 'k', reasoningEffort: 'high' })).generate).toBeTypeOf('function');
    expect(modelFromConfig(text({ provider: 'google', baseUrl: '', model: 'gemini-3-pro', apiKey: 'k', reasoningEffort: 'medium' })).generate).toBeTypeOf('function');
  });

  it.each([true, false])('OpenAI 兼容接口 structuredOutputs=%s：API 参数按配置发送，提示词都带完整结构说明', async (structuredOutputs) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
      choices: [{ index: 0, message: { role: 'assistant', content: '{"score":3}' }, finish_reason: 'stop' }],
    }));
    await expect(modelFromConfig(text({ structuredOutputs })).generate(request)).resolves.toEqual({ score: 3 });
    const payload = JSON.parse(fetch.mock.calls[0]![1]!.body as string);
    expect(payload.response_format.type).toBe(structuredOutputs ? 'json_schema' : 'json_object');
    const user = payload.messages.find((message: { role: string }) => message.role === 'user').content as string;
    expect(user).toContain('只能是一个 JSON 对象');
    expect(user).toContain('"score"');
  });

  it.each(['openai-compatible', 'anthropic', 'google'] as const)('%s 的连接测试和课程生成共用配置，仅课程请求结构化输出', async (provider) => {
    const config = text({
      provider, baseUrl: 'https://models.example.test/v1', apiKey: 'test-key', reasoningEffort: 'high',
      model: provider === 'anthropic' ? 'claude-sonnet-5-5' : provider === 'google' ? 'gemini-3-pro' : 'text-model',
    });
    const response = (content: string) => {
      if (provider === 'anthropic') return Response.json({
        type: 'message', content: [{ type: 'text', text: content }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 },
      });
      if (provider === 'google') return Response.json({
        candidates: [{ content: { role: 'model', parts: [{ text: content }] }, finishReason: 'STOP' }],
      });
      return Response.json({
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      });
    };
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(response('连接正常'))
      .mockResolvedValueOnce(response('{"score":3}'));

    await expect(testTextConnection(config)).resolves.toBe(true);
    await expect(modelFromConfig(config).generate(request)).resolves.toEqual({ score: 3 });
    expect(fetch).toHaveBeenCalledTimes(2);
    const [connection, course] = fetch.mock.calls.map(([, options]) => JSON.parse(options!.body as string));
    for (const [url, options] of fetch.mock.calls) {
      expect(String(url)).toContain(config.baseUrl);
      const headers = new Headers(options!.headers);
      if (provider === 'openai-compatible') {
        expect(headers.get('Authorization')).toBe('Bearer test-key');
      } else {
        expect(headers.get(provider === 'anthropic' ? 'x-api-key' : 'x-goog-api-key')).toBe('test-key');
      }
      const payload = JSON.parse(options!.body as string);
      if (provider === 'google') {
        expect(String(url)).toContain(config.model);
        expect(payload.generationConfig.thinkingConfig.thinkingLevel).toBe('high');
      } else {
        expect(payload.model).toBe(config.model);
        expect(provider === 'anthropic' ? payload.output_config.effort : payload.reasoning_effort).toBe('high');
      }
    }
    if (provider === 'openai-compatible') {
      expect(connection).not.toHaveProperty('response_format');
      expect(course.response_format.type).toBe('json_schema');
    } else if (provider === 'anthropic') {
      expect(connection.output_config).not.toHaveProperty('format');
      expect(course.output_config.format.type).toBe('json_schema');
    } else {
      expect(connection.generationConfig).not.toHaveProperty('responseMimeType');
      expect(connection.generationConfig).not.toHaveProperty('responseJsonSchema');
      expect(course.generationConfig.responseMimeType).toBe('application/json');
      expect(course.generationConfig.responseJsonSchema).toHaveProperty('properties.score');
    }
  });

  it('不支持的供应商、缺少模型名、OpenAI 兼容缺少地址时说明原因', () => {
    expect(() => modelFromConfig(text({ provider: 'other' as TextModelConfig['provider'] }))).toThrow('不支持的模型供应商');
    expect(() => modelFromConfig(text({ provider: 'anthropic', model: '' }))).toThrow('模型名称');
    expect(() => modelFromConfig(text({ baseUrl: '' }))).toThrow('接口地址');
  });

  it('画图模型：模型名为空表示不画插画；地址留空沿用文本模型，两者都没有时说明原因', () => {
    expect(illustratorFromConfig({ model: '', baseUrl: '', apiKey: '' }, text({}))).toBeUndefined();
    expect(illustratorFromConfig({ model: 'gpt-image-2', baseUrl: '', apiKey: '' }, text({}))?.draw).toBeTypeOf('function');
    expect(() => illustratorFromConfig({ model: 'gpt-image-2', baseUrl: '', apiKey: '' }, text({ provider: 'anthropic', baseUrl: '' }))).toThrow('接口地址');
  });
});
