import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogle } from '@ai-sdk/google';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { type LanguageModel, type UserContent, NoObjectGeneratedError, Output, asSchema, generateImage, generateText } from 'ai';
import type { z } from 'zod';

export interface StructuredRequest<T> {
  /** 结构名称，用于 JSON Schema 命名和日志 */
  name: string;
  schema: z.ZodType<T>;
  system: string;
  prompt: string;
  /** 图片单独传给模型识别；标签用于关联提示词里的对应材料。 */
  images?: { label: string; dataUrl: string }[];
}

/** 业务代码唯一依赖的模型接口：输入提示词，输出经过校验的结构化内容。 */
export interface StructuredModel {
  generate<T>(request: StructuredRequest<T>): Promise<T>;
}

/** 多次尝试后仍拿不到合法结构时抛出 */
export class AiOutputError extends Error {
  constructor(name: string, attempts: number, cause: unknown) {
    super(`模型连续 ${attempts} 次未能生成合法的 ${name}`, { cause });
    this.name = 'AiOutputError';
  }
}

export interface StructuredModelOptions {
  providerOptions?: Parameters<typeof generateText>[0]['providerOptions'];
  /** 总尝试次数：首次 + 重试 */
  maxAttempts?: number;
}

/**
 * 基于 AI SDK 实现结构化生成。输出不符合结构（含 refine 规则）时重试，
 * 网络与接口错误交给 AI SDK 自带的重试处理，这里直接抛出。
 *
 * 结构要求同时走两条路：API 参数（response_format 等）交给支持的服务做约束；
 * 用户消息末尾再写明同一份 JSON Schema，供忽略该参数、但能按说明生成 JSON 的服务使用。
 * 两条路的结果都经过同一套 JSON 解析和 Schema 校验。
 */
export function createStructuredModel(model: LanguageModel, options: StructuredModelOptions = {}): StructuredModel {
  const maxAttempts = options.maxAttempts ?? 3;
  return {
    async generate({ name, schema, system, prompt, images }) {
      // 约定放在用户消息末尾而非系统提示：实测较长的系统提示会冲淡格式要求，模型仍按聊天习惯输出正文
      const text = `${prompt}\n\n${await outputContract(schema)}`;
      const content: UserContent = [{ type: 'text', text }];
      for (const image of images ?? []) {
        content.push({ type: 'text', text: image.label }, { type: 'file', data: image.dataUrl, mediaType: 'image' });
      }
      let lastError: unknown;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          const { output } = await generateText({
            model,
            system,
            prompt: images?.length ? [{ role: 'user', content }] : text,
            output: jsonObjectOutput(schema, name),
            providerOptions: options.providerOptions,
          });
          return output;
        } catch (error) {
          if (!NoObjectGeneratedError.isInstance(error)) throw error;
          lastError = error;
        }
      }
      throw new AiOutputError(name, maxAttempts, lastError);
    },
  };
}

/** 写给模型的输出格式约定，Schema 与 API 参数中发送的完全一致。 */
async function outputContract<T>(schema: z.ZodType<T>): Promise<string> {
  const jsonSchema = await asSchema(schema).jsonSchema;
  return `输出格式：整条回复只能是一个 JSON 对象，不要输出 JSON 以外的任何文字，也不要用代码块包裹。下面的 JSON Schema 只说明这个对象的字段和类型：请按它填写实际内容，不要输出 Schema 本身。上文要求的 Markdown 排版写在对应字段的字符串里；字符串里的英文双引号必须转义为 \\"，行文中的引号优先用中文引号“”。
${JSON.stringify(jsonSchema)}`;
}

/**
 * 在 AI SDK 的对象输出上组合一步预处理：整条回复恰好是一层代码块时取出其中内容。
 * 其余回复原样交给 SDK 解析和校验，正文里夹带的 JSON 不截取，仍按不合法处理。
 */
function jsonObjectOutput<T>(schema: z.ZodType<T>, name: string) {
  const output = Output.object({ schema, name });
  return {
    ...output,
    parseCompleteOutput: (options: { text: string }, context: Parameters<typeof output.parseCompleteOutput>[1]) =>
      output.parseCompleteOutput({ text: unwrapCodeFence(options.text) }, context),
  };
}

/** 取出包住整条回复的一层 Markdown 代码块，例如 ```json\n{...}\n```；不是这种形式时原样返回。 */
function unwrapCodeFence(text: string): string {
  const match = /^```[a-z]*[ \t]*\r?\n([\s\S]*)\r?\n```$/i.exec(text.trim());
  return match ? match[1]! : text;
}

/** 支持的模型供应商：OpenAI 兼容格式、Anthropic、Gemini（ADR 0005） */
export const PROVIDERS = ['openai-compatible', 'anthropic', 'google'] as const;
export type Provider = (typeof PROVIDERS)[number];

/** 推理强度：anthropic 另有 xhigh、max；google 只分 low / medium / high（更高的按 high） */
export const REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/** 文本模型的配置（设置页可改，ADR 0005：供应商只由配置决定，业务代码不感知） */
export interface TextModelConfig {
  provider: Provider;
  /** 接口地址：openai-compatible 必填；anthropic、google 留空时用官方地址 */
  baseUrl: string;
  model: string;
  apiKey: string;
  /** 推理强度；空字符串表示用模型默认 */
  reasoningEffort: '' | (typeof REASONING_EFFORTS)[number];
  /** 是否支持严格 JSON Schema 结构化输出；不支持时退回 json_object 模式（提示词里的结构说明两种模式都发送） */
  structuredOutputs: boolean;
}

/** 画图模型的配置：模型名为空表示不画插画；地址和密钥留空时沿用文本模型的 */
export interface ImageModelConfig {
  model: string;
  baseUrl: string;
  apiKey: string;
}

/** 按配置构建文本模型；缺少必填项时抛出说明原因的错误 */
export function modelFromConfig(config: TextModelConfig): StructuredModel {
  const { model, providerOptions } = languageModelFromConfig(config);
  return createStructuredModel(model, { providerOptions });
}

/** 普通文本连接测试：只检查最终回答，不要求课程所需的结构化输出。 */
export async function testTextConnection(config: TextModelConfig): Promise<boolean> {
  const { model, providerOptions } = languageModelFromConfig(config);
  const { text } = await generateText({
    model,
    providerOptions,
    system: '你是连接测试助手。',
    prompt: '请只回复"连接正常"四个字。',
  });
  return /连接正常/u.test(text);
}

/** 课程生成与连接测试复用供应商、地址、密钥及推理配置。 */
function languageModelFromConfig(config: TextModelConfig): { model: LanguageModel; providerOptions?: StructuredModelOptions['providerOptions'] } {
  const { provider, model: modelName, reasoningEffort: effort } = config;
  if (!modelName) throw new Error('还没有配置文本模型：请在设置页填写模型名称');
  const apiKey = config.apiKey || undefined;
  const baseURL = config.baseUrl || undefined;

  switch (provider) {
    case 'openai-compatible': {
      if (!baseURL) throw new Error('OpenAI 兼容格式需要填写接口地址');
      const compatible = createOpenAICompatible({ name: 'main', baseURL, apiKey, supportsStructuredOutputs: config.structuredOutputs });
      return {
        model: compatible.chatModel(modelName),
        providerOptions: effort ? { main: { reasoningEffort: effort } } : undefined,
      };
    }
    case 'anthropic': {
      const anthropic = createAnthropic({ baseURL, apiKey });
      return {
        model: anthropic(modelName),
        providerOptions: effort ? { anthropic: { effort } } : undefined,
      };
    }
    case 'google': {
      const google = createGoogle({ baseURL, apiKey });
      return {
        model: google(modelName),
        providerOptions: effort ? { google: { thinkingConfig: { thinkingLevel: googleThinkingLevel(effort) } } } : undefined,
      };
    }
    default:
      throw new Error(`不支持的模型供应商：${provider as string}（可选：${PROVIDERS.join('、')}）`);
  }
}

/** 画插画的模型接口：输入完整提示词，输出图片 */
export interface Illustrator {
  draw(request: { prompt: string; size: `${number}x${number}` }): Promise<{ data: Uint8Array; mediaType: string }>;
}

/**
 * 按配置构建画插画的模型。模型名为空时返回 undefined，讲解只用代码画的图。
 * 走 OpenAI 兼容的 /images/generations 接口；地址和密钥留空时沿用文本模型的配置。
 */
export function illustratorFromConfig(image: ImageModelConfig, text: TextModelConfig): Illustrator | undefined {
  if (!image.model) return undefined;
  const baseURL = image.baseUrl || text.baseUrl;
  if (!baseURL) throw new Error('画图模型需要填写接口地址');
  const compatible = createOpenAICompatible({ name: 'image', baseURL, apiKey: image.apiKey || text.apiKey || undefined });
  const model = compatible.imageModel(image.model);
  return {
    async draw({ prompt, size }) {
      const { image: result } = await generateImage({ model, prompt, size });
      return { data: result.uint8Array, mediaType: result.mediaType };
    },
  };
}

/** Gemini 的思考强度只有 low / medium / high 三档 */
function googleThinkingLevel(effort: string): 'low' | 'medium' | 'high' {
  if (effort === 'low' || effort === 'minimal') return 'low';
  if (effort === 'medium') return 'medium';
  return 'high';
}
