/** A loopback Anthropic endpoint: Claude owns the agent loop, DSH owns provider calls and credentials. */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { z } from 'zod';
import { createMessage, ToolCallId, type ContentBlock, type GenerateOptions, type LlmRuntime, type LlmResolvedModelInfo, type RequestMessage, type TokenUsage } from '@deepseek-ai/dsh-llm';
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment';
import { harnessModelRefSchema, harnessThinkingOptionIdSchema, type HostUsage, type HarnessModelCatalog, type HarnessModelRef } from './contracts.js';

const PREFIX = 'dsh~';
export const isDshModel = (model?: HarnessModelRef) => model?.id.startsWith(PREFIX) === true;
export const dshModelId = (provider: string, model: string) => PREFIX + Buffer.from(JSON.stringify([provider, model])).toString('base64url');
export function dshModelRoute(id: string): [string, string] {
  try {
    if (!id.startsWith(PREFIX)) throw new Error('Invalid external model');
    return z.tuple([z.string().min(1), z.string().min(1)]).parse(JSON.parse(Buffer.from(id.slice(PREFIX.length), 'base64url').toString('utf8')));
  } catch { throw new GatewayError(404, 'DSH 未配置这个模型'); }
}
export const dshThinkingId = (provider: string, model: string, effort: string) => harnessThinkingOptionIdSchema.parse(PREFIX + createHash('sha256').update(JSON.stringify([provider, model, effort])).digest('base64url'));
const blockSchema = z.object({ type: z.string() }).loose();
const requestSchema = z.object({
  model: z.string().min(1), max_tokens: z.number().int().positive(), stream: z.boolean().optional(),
  system: z.union([z.string(), z.array(blockSchema)]).optional(),
  messages: z.array(z.object({ role: z.enum(['user', 'assistant', 'system', 'developer']), content: z.union([z.string(), z.array(blockSchema)]) })),
  tools: z.array(z.object({ name: z.string().min(1), type: z.string().optional(), description: z.string().optional(), input_schema: z.record(z.string(), z.unknown()).optional() }).loose()).optional(),
  temperature: z.number().optional(), stop_sequences: z.array(z.string()).optional(),
  tool_choice: z.object({ type: z.string() }).loose().optional(),
}).loose();
const responsesRequestSchema = z.object({
  model: z.string().min(1),
  input: z.union([z.string(), z.array(blockSchema)]),
  instructions: z.string().nullable().optional(),
  tools: z.array(blockSchema).optional(),
  tool_choice: z.union([z.string(), z.object({ type: z.string() }).loose()]).nullable().optional(),
  previous_response_id: z.string().nullable().optional(),
  max_output_tokens: z.number().int().positive().nullable().optional(),
  temperature: z.number().nullable().optional(),
  stream: z.boolean().nullable().optional(),
}).loose();
type Block = z.infer<typeof blockSchema>;
class GatewayError extends Error { constructor(readonly status: number, message: string) { super(message); } }
const object = (value: unknown) => z.record(z.string(), z.unknown()).parse(value);
const string = (value: unknown) => z.string().parse(value);
const blocks = (value: string | Block[]) => typeof value === 'string' ? [{ type: 'text', text: value }] : value;
const wireUsage = (usage: TokenUsage) => ({ input_tokens: usage.inputTokens, output_tokens: usage.outputTokens,
  cache_read_input_tokens: usage.cacheReadTokens ?? 0, cache_creation_input_tokens: usage.cacheWriteTokens ?? 0 });
const wireResponsesUsage = (usage: TokenUsage) => ({
  input_tokens: usage.inputTokens, output_tokens: usage.outputTokens, total_tokens: usage.inputTokens + usage.outputTokens,
  input_tokens_details: { cached_tokens: usage.cacheReadTokens ?? 0 }, output_tokens_details: { reasoning_tokens: 0 },
});
const DATA_IMAGE_URL = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i;

export class ClaudeDshModels {
  readonly #token = randomBytes(32).toString('hex');
  readonly #requests = new Set<AbortController>();
  readonly #server = createServer((request, response) => {
    void this.#handle(request, response).catch(cause => {
      if (response.destroyed) return;
      const status = cause instanceof GatewayError ? cause.status : cause instanceof z.ZodError || cause instanceof SyntaxError ? 400 : 502;
      const message = status === 502 ? 'DSH 模型调用失败，请检查服务商配置。' : cause instanceof Error ? cause.message : '请求失败';
      if (request.url?.split('?')[0]?.endsWith('/v1/responses')) {
        const code = status === 401 ? 'invalid_api_key' : status === 400 ? 'invalid_request_error' : status === 404 ? 'model_not_found' : 'server_error';
        if (response.headersSent) {
          response.write(`event: error\ndata: ${JSON.stringify({ type: 'error', code, message })}\n\n`);
          response.write(`event: response.failed\ndata: ${JSON.stringify({ type: 'response.failed', response: { id: 'resp_error', object: 'response', status: 'failed', error: { code, message } } })}\n\n`);
          response.end();
        } else {
          response.writeHead(status, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ error: { type: code, code, message } }));
        }
        return;
      }
      const error = { type: 'error', error: { type: status === 401 ? 'authentication_error' : status === 400 ? 'invalid_request_error' : 'api_error', message } };
      if (response.headersSent) { response.write(`event: error\ndata: ${JSON.stringify(error)}\n\n`); response.end(); }
      else { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(error)); }
    });
  });
  #listening?: Promise<string>;
  #closing?: Promise<void>;
  #closed = false;
  constructor(readonly llm: Pick<LlmRuntime, 'listProviders' | 'listModels' | 'resolveModelInfo' | 'stream'>, readonly attachments?: Pick<AttachmentStore, 'saveImage'>) {}

  async catalog(): Promise<HarnessModelCatalog> {
    const entries = (await Promise.all(this.llm.listProviders().map(async provider => Promise.all((await this.llm.listModels(provider.id)).map(async model => {
      const info = await this.llm.resolveModelInfo(provider.id, model.id);
      const thinkingOptions = (info.reasoning?.efforts ?? []).map(effort => ({ id: dshThinkingId(provider.id, model.id, effort.id), label: effort.name }));
      return { model: {
        ref: harnessModelRefSchema.parse({ id: dshModelId(provider.id, model.id) }), label: model.name,
        resolvedModelLabel: `${provider.name} (DSH) · ${model.id}`, supportedThinkingOptionIds: thinkingOptions.map(option => option.id),
        ...(info.reasoning?.defaultEffort !== undefined ? { defaultThinkingOptionId: dshThinkingId(provider.id, model.id, info.reasoning.defaultEffort) } : {}),
      }, thinkingOptions };
    }))))).flat();
    return { models: entries.map(entry => entry.model), thinkingOptions: entries.flatMap(entry => entry.thinkingOptions) };
  }
  async #model(id: string): Promise<LlmResolvedModelInfo> {
    const [provider, model] = dshModelRoute(id);
    if (!id.startsWith(PREFIX) || !this.llm.listProviders().some(entry => entry.id === provider)
      || !(await this.llm.listModels(provider)).some(entry => entry.id === model)) throw new GatewayError(404, 'DSH 未配置这个模型');
    return this.llm.resolveModelInfo(provider, model);
  }
  #effort(info: LlmResolvedModelInfo, thinking?: string) {
    if (thinking === undefined) return info.reasoning?.defaultEffort;
    const effort = info.reasoning?.efforts.find(effort => dshThinkingId(info.provider, info.id, effort.id) === thinking);
    if (!effort) throw new GatewayError(400, '当前模型不支持这个推理强度');
    return effort.id;
  }
  #listen(): Promise<string> {
    return this.#listening ??= (async () => {
      this.#server.listen(0, '127.0.0.1');
      await once(this.#server, 'listening');
      this.#server.unref();
      const address = this.#server.address();
      if (!address || typeof address === 'string') throw new Error('无法启动 DSH 模型转接');
      return `http://127.0.0.1:${address.port}`;
    })();
  }
  async environment(id: string, thinking?: string): Promise<NodeJS.ProcessEnv> {
    if (this.#closed) throw new Error('DSH 模型转接已关闭');
    const info = await this.#model(id);
    this.#effort(info, thinking);
    if (this.#closed) throw new Error('DSH 模型转接已关闭');
    return {
      ANTHROPIC_BASE_URL: await this.#listen() + (thinking ? `/thinking/${thinking}` : ''), ANTHROPIC_API_KEY: this.#token, ANTHROPIC_AUTH_TOKEN: this.#token,
      CLAUDE_CODE_OAUTH_TOKEN: '', CLAUDE_CODE_USE_BEDROCK: '', CLAUDE_CODE_USE_VERTEX: '', CLAUDE_CODE_USE_FOUNDRY: '',
      ANTHROPIC_MODEL: id, ANTHROPIC_SMALL_FAST_MODEL: id,
      ANTHROPIC_DEFAULT_OPUS_MODEL: id, ANTHROPIC_DEFAULT_SONNET_MODEL: id, ANTHROPIC_DEFAULT_HAIKU_MODEL: id,
      ANTHROPIC_CUSTOM_MODEL_OPTION: id, ANTHROPIC_CUSTOM_MODEL_OPTION_NAME: 'DSH 外部模型',
      // The id above is opaque to Claude Code, which otherwise assumes 200k (claude-agent-acp acp-agent.js:79) and
      // auto-compacts there. The DSH catalog knows the real window.
      ...info.context?.contextWindow ? { CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(info.context.contextWindow) } : {},
      ENABLE_TOOL_SEARCH: 'false', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    };
  }
  async codexEnvironment(id: string, thinking?: string): Promise<NodeJS.ProcessEnv> {
    if (this.#closed) throw new Error('DSH 模型转接已关闭');
    const info = await this.#model(id);
    this.#effort(info, thinking);
    if (this.#closed) throw new Error('DSH 模型转接已关闭');
    return {
      DSH_CODEX_GATEWAY_URL: `${await this.#listen()}${thinking ? `/thinking/${thinking}` : ''}/v1`,
      DSH_CODEX_GATEWAY_TOKEN: this.#token,
      DSH_CODEX_MODEL: id,
      ...info.context?.contextWindow ? { DSH_CODEX_CONTEXT_WINDOW: String(info.context.contextWindow) } : {},
    };
  }
  /** Pi reaches the gateway's Anthropic Messages route through the bundled `pi-dsh-provider` extension, which reads these. */
  async piEnvironment(id: string, thinking?: string): Promise<NodeJS.ProcessEnv> {
    if (this.#closed) throw new Error('DSH 模型转接已关闭');
    const info = await this.#model(id);
    this.#effort(info, thinking);
    if (this.#closed) throw new Error('DSH 模型转接已关闭');
    return {
      DSH_PI_GATEWAY_URL: await this.#listen() + (thinking ? `/thinking/${thinking}` : ''), DSH_PI_GATEWAY_TOKEN: this.#token,
      DSH_PI_MODEL: id, DSH_PI_MODEL_NAME: info.name,
      ...info.context?.contextWindow ? { DSH_PI_CONTEXT_WINDOW: String(info.context.contextWindow) } : {},
      ...info.defaultMaxTokens ? { DSH_PI_MAX_TOKENS: String(info.defaultMaxTokens) } : {},
      ...info.inputModalities && !info.inputModalities.includes('image') ? { DSH_PI_TEXT_ONLY: '1' } : {},
    };
  }
  close() {
    this.#closed = true;
    for (const controller of this.#requests) controller.abort();
    return this.#closing ??= (async () => {
      if (!this.#listening) return;
      await this.#listening;
      this.#server.closeAllConnections();
      await new Promise<void>((resolve, reject) => this.#server.close(error => error ? reject(error) : resolve()));
    })();
  }

  async #content(block: Block): Promise<ContentBlock[]> {
    switch (block.type) {
      case 'text': return [{ type: 'text', text: string(block.text) }];
      case 'thinking': return [{ type: 'reasoning', text: string(block.thinking) }];
      case 'redacted_thinking': return [];
      case 'tool_use': return [{ type: 'tool-call', id: ToolCallId(string(block.id)), name: string(block.name), arguments: JSON.stringify(object(block.input)) }];
      case 'image': {
        const source = object(block.source);
        if (source.type !== 'base64' || !this.attachments) throw new GatewayError(400, 'DSH 转接仅支持内嵌图片');
        const mediaType = z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']).parse(source.media_type);
        return [{ type: 'image', attachment: await this.attachments.saveImage({ data: Buffer.from(string(source.data), 'base64'), mediaType }) }];
      }
      default: throw new GatewayError(400, `DSH 无法转换内容类型：${block.type}`);
    }
  }
  async #options(body: z.infer<typeof requestSchema>, signal: AbortSignal, thinking?: string): Promise<GenerateOptions> {
    const info = await this.#model(body.model);
    const { provider, id: model } = info;
    const reasoningEffort = this.#effort(info, thinking);
    if (body.tool_choice && !['auto', 'none'].includes(body.tool_choice.type)) throw new GatewayError(400, 'DSH 转接不支持强制工具选择');
    const messages: RequestMessage[] = [];
    for (const message of body.messages) {
      let content: ContentBlock[] = [];
      const flush = () => {
        if (!content.length) return;
        if (message.role === 'user') messages.push({ role: 'user', content });
        else if (message.role === 'assistant') messages.push(createMessage({ role: 'assistant', content, source: { kind: 'model', provider, model } }));
        else messages.push(createMessage({ role: message.role, content, source: { kind: 'system-prompt' } }));
        content = [];
      };
      for (const block of blocks(message.content)) {
        if (block.type === 'tool_result' && message.role === 'user') {
          flush();
          const result = block.content === undefined ? [] : blocks(z.union([z.string(), z.array(blockSchema)]).parse(block.content));
          const toolCallId = ToolCallId(string(block.tool_use_id));
          messages.push(createMessage({ role: 'tool', toolCallId, source: { kind: 'tool', callId: toolCallId },
            content: (await Promise.all(result.map(value => this.#content(blockSchema.parse(value))))).flat(),
            ...(block.is_error === true ? { isError: true } : {}) }));
        } else content.push(...await this.#content(block));
      }
      flush();
    }
    const tools = (body.tools ?? []).map(tool => {
      if ((tool.type && tool.type !== 'custom') || !tool.input_schema) throw new GatewayError(400, `DSH 无法转换工具：${tool.name}`);
      return { name: tool.name, description: tool.description ?? '', parameters: tool.input_schema };
    });
    const system = body.system === undefined ? undefined : blocks(body.system).map(block => {
      if (block.type !== 'text') throw new GatewayError(400, 'DSH 系统提示仅支持文本');
      return string(block.text);
    }).join('\n\n');
    return { provider, model, messages, signal, ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      ...(system !== undefined ? { system } : {}), tools: body.tool_choice?.type === 'none' ? [] : tools,
      maxTokens: body.max_tokens, ...(body.temperature !== undefined ? { temperature: body.temperature } : {}), ...(body.stop_sequences ? { stop: body.stop_sequences } : {}) };
  }

  async #responsesContent(part: Block): Promise<ContentBlock[]> {
    switch (part.type) {
      case 'input_text':
      case 'output_text':
      case 'text':
        return [{ type: 'text', text: string(part.text) }];
      case 'refusal':
        return [{ type: 'text', text: string(part.refusal) }];
      case 'input_image': {
        const match = typeof part.image_url === 'string' ? DATA_IMAGE_URL.exec(part.image_url) : null;
        if (!match || !this.attachments) throw new GatewayError(400, 'DSH 转接仅支持内嵌图片');
        const mediaType = match[1]!.toLowerCase() as 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
        return [{ type: 'image', attachment: await this.attachments.saveImage({ data: Buffer.from(match[2]!, 'base64'), mediaType }) }];
      }
      default:
        throw new GatewayError(400, `DSH 无法转换内容类型：${part.type}`);
    }
  }

  async #responsesOptions(body: z.infer<typeof responsesRequestSchema>, signal: AbortSignal, thinking?: string) {
    const info = await this.#model(body.model);
    const { provider, id: model } = info;
    const reasoningEffort = this.#effort(info, thinking);
    if (body.previous_response_id) throw new GatewayError(400, 'DSH 转接不支持 previous_response_id 服务端状态延续');
    const choice = typeof body.tool_choice === 'string' ? body.tool_choice : body.tool_choice?.type;
    if (choice && !['auto', 'none'].includes(choice)) throw new GatewayError(400, 'DSH 转接不支持强制工具选择');

    const customTools = new Set<string>();
    const namespacedTools = new Map<string, { namespace: string; name: string }>();
    const toFlatName = new Map<string, string>();
    const usedNames = new Set<string>();
    const tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }> = [];
    const deferredNamespaces: Array<{ ns: string; items: Block[] }> = [];

    for (const tool of body.tools ?? []) {
      const type = typeof tool.type === 'string' ? tool.type : '';
      if (type === 'web_search' || type === 'web_search_preview') continue;
      if (type === 'function') {
        const name = string(tool.name);
        usedNames.add(name);
        const params = tool.parameters !== undefined && tool.parameters !== null ? object(tool.parameters) : { type: 'object', properties: {} };
        tools.push({ name, description: typeof tool.description === 'string' ? tool.description : '', parameters: params });
      } else if (type === 'custom') {
        const name = string(tool.name);
        usedNames.add(name);
        customTools.add(name);
        tools.push({
          name,
          description: typeof tool.description === 'string' ? tool.description : '',
          parameters: { type: 'object', properties: { input: { type: 'string', description: 'Tool input' } }, required: ['input'], additionalProperties: false },
        });
      } else if (type === 'namespace') {
        const ns = string(tool.name);
        const items = z.array(blockSchema).parse(tool.tools ?? []);
        deferredNamespaces.push({ ns, items });
      } else {
        throw new GatewayError(400, `DSH 无法转换工具：${typeof tool.name === 'string' ? tool.name : type || 'unknown'}`);
      }
    }
    for (const { ns, items } of deferredNamespaces) {
      for (const nested of items) {
        if (nested.type !== 'function') throw new GatewayError(400, `DSH 无法转换命名空间工具：${ns}.${typeof nested.name === 'string' ? nested.name : nested.type}`);
        const rawName = string(nested.name);
        const base = `${ns}__${rawName}`;
        let flat = base, suffix = 2;
        while (usedNames.has(flat)) flat = `${base}_${suffix++}`;
        usedNames.add(flat);
        toFlatName.set(`${ns}\0${rawName}`, flat);
        namespacedTools.set(flat, { namespace: ns, name: rawName });
        const params = nested.parameters !== undefined && nested.parameters !== null ? object(nested.parameters) : { type: 'object', properties: {} };
        tools.push({ name: flat, description: typeof nested.description === 'string' ? nested.description : '', parameters: params });
      }
    }

    const messages: RequestMessage[] = [];
    if (typeof body.input === 'string') {
      messages.push({ role: 'user', content: [{ type: 'text', text: body.input }] });
    } else {
      let assistant: ContentBlock[] = [];
      const flushAssistant = () => {
        if (!assistant.length) return;
        messages.push(createMessage({ role: 'assistant', content: assistant, source: { kind: 'model', provider, model } }));
        assistant = [];
      };
      for (const item of body.input) {
        const type = typeof item.type === 'string' ? item.type : typeof item.role === 'string' ? 'message' : '';
        if (type === 'message') {
          const role = z.enum(['user', 'assistant', 'system', 'developer']).parse(item.role);
          const rawContent = item.content;
          const converted = typeof rawContent === 'string'
            ? [{ type: 'text' as const, text: rawContent }]
            : (await Promise.all(z.array(blockSchema).parse(rawContent).map(part => this.#responsesContent(part)))).flat();
          if (role === 'assistant') {
            assistant.push(...converted);
          } else {
            flushAssistant();
            if (role === 'user') messages.push({ role: 'user', content: converted });
            // dsh-llm's withoutDeveloperMessages drops role:'developer'; promote Codex developer instructions to system so they reach the provider.
            else messages.push(createMessage({ role: 'system', content: converted, source: { kind: 'system-prompt' } }));
          }
        } else if (type === 'function_call') {
          const rawName = string(item.name);
          const ns = typeof item.namespace === 'string' ? item.namespace : undefined;
          const name = ns ? (toFlatName.get(`${ns}\0${rawName}`) ?? `${ns}__${rawName}`) : rawName;
          assistant.push({ type: 'tool-call', id: ToolCallId(string(item.call_id)), name, arguments: string(item.arguments) });
        } else if (type === 'custom_tool_call') {
          assistant.push({ type: 'tool-call', id: ToolCallId(string(item.call_id)), name: string(item.name), arguments: JSON.stringify({ input: string(item.input) }) });
        } else if (type === 'function_call_output' || type === 'custom_tool_call_output') {
          flushAssistant();
          const toolCallId = ToolCallId(string(item.call_id));
          const rawOutput = item.output;
          const converted = rawOutput === undefined ? []
            : typeof rawOutput === 'string' ? [{ type: 'text' as const, text: rawOutput }]
            : (await Promise.all(z.array(blockSchema).parse(rawOutput).map(part => this.#responsesContent(part)))).flat();
          messages.push(createMessage({ role: 'tool', toolCallId, source: { kind: 'tool', callId: toolCallId }, content: converted }));
        } else if (type === 'reasoning') {
          continue;
        } else {
          throw new GatewayError(400, `DSH 无法转换输入类型：${type || 'unknown'}`);
        }
      }
      flushAssistant();
    }

    const system = typeof body.instructions === 'string' && body.instructions ? body.instructions : undefined;
    const options: GenerateOptions = {
      provider, model, messages, signal,
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      ...(system !== undefined ? { system } : {}),
      tools: choice === 'none' ? [] : tools,
      ...(body.max_output_tokens != null ? { maxTokens: body.max_output_tokens } : {}),
      ...(body.temperature != null ? { temperature: body.temperature } : {}),
    };
    return { options, customTools, namespacedTools };
  }

  async #handleResponses(rawBody: unknown, signal: AbortSignal, thinking: string | undefined, response: ServerResponse) {
    const body = responsesRequestSchema.parse(rawBody);
    const { options, customTools, namespacedTools } = await this.#responsesOptions(body, signal, thinking);
    const stream = body.stream === true;
    const rid = 'resp_' + randomUUID();
    const baseResponse = { id: rid, object: 'response', created_at: Math.floor(Date.now() / 1000), model: body.model };
    const output: Record<string, unknown>[] = [];
    let usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
    let finishKind: 'stop' | 'length' | 'tool-calls' | 'max-tokens' | 'content-filter' | 'other' | undefined;
    let sequence = 0;
    const emit = (name: string, payload: Record<string, unknown>) => {
      if (stream) response.write(`event: ${name}\ndata: ${JSON.stringify({ type: name, sequence_number: sequence++, ...payload })}\n\n`);
    };
    if (stream) {
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      emit('response.created', { response: { ...baseResponse, status: 'in_progress', output: [] } });
      emit('response.in_progress', { response: { ...baseResponse, status: 'in_progress', output: [] } });
    }
    const opened = new Map<number, { outputIndex: number; itemId: string; text: string }>();
    const ensureText = (index: number) => {
      let entry = opened.get(index);
      if (!entry) {
        const itemId = 'msg_' + randomUUID();
        const outputIndex = output.length;
        entry = { outputIndex, itemId, text: '' };
        opened.set(index, entry);
        output.push({ id: itemId, type: 'message', status: 'in_progress', role: 'assistant', content: [{ type: 'output_text', text: '', annotations: [] }] });
        emit('response.output_item.added', { output_index: outputIndex, item: { id: itemId, type: 'message', status: 'in_progress', role: 'assistant', content: [] } });
        emit('response.content_part.added', { item_id: itemId, output_index: outputIndex, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
      }
      return entry;
    };
    const pushDelta = (index: number, text: string) => {
      const entry = ensureText(index);
      entry.text += text;
      (output[entry.outputIndex]!.content as Array<{ text: string }>)[0]!.text = entry.text;
      emit('response.output_text.delta', { item_id: entry.itemId, output_index: entry.outputIndex, content_index: 0, delta: text });
    };
    for await (const chunk of this.llm.stream(options)) {
      if (signal.aborted) return;
      if (chunk.type === 'text-delta') {
        pushDelta(chunk.index, chunk.text);
      } else if (chunk.type === 'block-end') {
        const block = chunk.block;
        // External reasoning carries no OpenAI encrypted item state and must not pollute Codex thread history.
        if (block.type === 'reasoning') continue;
        if (block.type === 'text') {
          const entry = opened.get(chunk.index);
          if (!entry) pushDelta(chunk.index, block.text);
          else if (entry.text !== block.text) throw new GatewayError(502, 'DSH 模型返回的流式内容不一致');
          const resolved = opened.get(chunk.index)!;
          const part = { type: 'output_text', text: block.text, annotations: [] };
          const doneItem = { id: resolved.itemId, type: 'message', status: 'completed', role: 'assistant', content: [part] };
          output[resolved.outputIndex] = doneItem;
          emit('response.output_text.done', { item_id: resolved.itemId, output_index: resolved.outputIndex, content_index: 0, text: block.text });
          emit('response.content_part.done', { item_id: resolved.itemId, output_index: resolved.outputIndex, content_index: 0, part });
          emit('response.output_item.done', { output_index: resolved.outputIndex, item: doneItem });
        } else if (block.type === 'tool-call') {
          let parsed: Record<string, unknown>;
          try { parsed = object(JSON.parse(block.arguments)); }
          catch { throw new GatewayError(502, 'DSH 模型返回了无效的工具参数'); }
          const outputIndex = output.length;
          if (customTools.has(block.name)) {
            const inputText = typeof parsed.input === 'string' ? parsed.input : block.arguments;
            const itemId = 'ctc_' + randomUUID();
            emit('response.output_item.added', { output_index: outputIndex, item: { id: itemId, type: 'custom_tool_call', status: 'in_progress', call_id: block.id, name: block.name, input: '' } });
            emit('response.custom_tool_call_input.delta', { item_id: itemId, output_index: outputIndex, delta: inputText });
            emit('response.custom_tool_call_input.done', { item_id: itemId, output_index: outputIndex, input: inputText });
            const doneItem = { id: itemId, type: 'custom_tool_call', status: 'completed', call_id: block.id, name: block.name, input: inputText };
            output.push(doneItem);
            emit('response.output_item.done', { output_index: outputIndex, item: doneItem });
          } else {
            const ns = namespacedTools.get(block.name);
            const itemId = 'fc_' + randomUUID();
            const base = { id: itemId, type: 'function_call', call_id: block.id, name: ns ? ns.name : block.name, ...(ns ? { namespace: ns.namespace } : {}) };
            emit('response.output_item.added', { output_index: outputIndex, item: { ...base, status: 'in_progress', arguments: '' } });
            emit('response.function_call_arguments.delta', { item_id: itemId, output_index: outputIndex, delta: block.arguments });
            emit('response.function_call_arguments.done', { item_id: itemId, output_index: outputIndex, arguments: block.arguments });
            const doneItem = { ...base, status: 'completed', arguments: block.arguments };
            output.push(doneItem);
            emit('response.output_item.done', { output_index: outputIndex, item: doneItem });
          }
        } else {
          throw new GatewayError(502, `DSH 无法转换响应类型：${block.type}`);
        }
      } else if (chunk.type === 'usage') {
        usage = chunk.usage;
      } else if (chunk.type === 'finish') {
        if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') throw new GatewayError(chunk.reason.failure.status ?? 502, 'DSH 模型请求失败：' + chunk.reason.failure.code);
        finishKind = chunk.reason.kind;
      }
    }
    if (!finishKind) throw new GatewayError(502, 'DSH 模型响应意外中断');
    const status = finishKind === 'max-tokens' ? 'incomplete' : 'completed';
    const finalResponse = { ...baseResponse, status, ...(status === 'incomplete' ? { incomplete_details: { reason: 'max_output_tokens' } } : {}), output, usage: wireResponsesUsage(usage) };
    if (stream) {
      emit(status === 'incomplete' ? 'response.incomplete' : 'response.completed', { response: finalResponse });
      response.end();
    } else {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(finalResponse));
    }
  }

  // Native ACP skips usage updates for model ids outside WorkBuddy's catalog.
  readonly #chatUsage = new Map<string, (usage: TokenUsage) => void>();
  observeChat(context: number, publish: (delta: HostUsage) => void) {
    const id = randomUUID();
    this.#chatUsage.set(id, usage => publish({ inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
      cachedInputTokens: usage.cacheReadTokens, cacheWriteInputTokens: usage.cacheWriteTokens,
      ...(context > 0 ? { contextWindowTokens: context, contextUsedTokens: usage.inputTokens } : {}) }));
    return { id, cleanup: () => { this.#chatUsage.delete(id); } };
  }

  /** WorkBuddy uses Chat Completions, including assistant tool calls followed by role:tool messages. */
  async #handleChat(raw: unknown, signal: AbortSignal, thinking: string | undefined, response: ServerResponse, session?: string) {
    const body = object(raw);
    const input: Block[] = [];
    for (const message of z.array(z.record(z.string(), z.unknown())).parse(body.messages)) {
      const role = z.enum(['system', 'developer', 'assistant', 'user', 'tool']).parse(message.role);
      const content = Array.isArray(message.content) ? z.array(blockSchema).parse(message.content).map(part =>
        part.type === 'image_url' ? { type: 'input_image', image_url: string(object(part.image_url).url) } : part) : message.content;
      if (role === 'tool') input.push({ type: 'function_call_output', call_id: message.tool_call_id, output: content });
      else if (content != null) input.push({ type: 'message', role, content });
      if (role === 'assistant' && message.tool_calls) {
        for (const call of z.array(blockSchema).parse(message.tool_calls)) {
          const fn = object(call.function);
          input.push({ type: 'function_call', call_id: call.id, name: fn.name, arguments: fn.arguments });
        }
      }
    }
    const tools = z.array(blockSchema).nullish().parse(body.tools)?.map(tool => {
      if (tool.type !== 'function') throw new GatewayError(400, 'WorkBuddy 转接仅支持函数工具');
      return { ...object(tool.function), type: 'function' };
    });
    const request = responsesRequestSchema.parse({ model: body.model, input, tools, tool_choice: body.tool_choice,
      stream: body.stream, max_output_tokens: body.max_completion_tokens ?? body.max_tokens, temperature: body.temperature });
    const { options } = await this.#responsesOptions(request, signal, thinking);
    const base = { id: 'chatcmpl-' + randomUUID(), created: Math.floor(Date.now() / 1000), model: request.model };
    const send = (delta: object, finish_reason: string | null = null, usage?: object) => {
      if (request.stream) response.write('data: ' + JSON.stringify({ ...base, object: 'chat.completion.chunk',
        choices: [{ index: 0, delta, finish_reason }], usage }) + '\n\n');
    };
    let content = '', reasoning = '', finish: string | undefined;
    const calls: object[] = [];
    const streamed = new Set<number>();
    let usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
    for await (const chunk of this.llm.stream(options)) {
      if (signal.aborted) return;
      if (chunk.type === 'finish') {
        if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') throw new GatewayError(chunk.reason.failure.status ?? 502, 'DSH 模型请求失败：' + chunk.reason.failure.code);
        finish = chunk.reason.kind === 'tool-calls' ? 'tool_calls' : chunk.reason.kind === 'max-tokens' ? 'length' : 'stop';
      } else if (chunk.type === 'usage') usage = chunk.usage;
      else if (chunk.type === 'text-delta' || chunk.type === 'block-end') {
        if (request.stream && !response.headersSent) {
          response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
          send({ role: 'assistant' });
        }
        if (chunk.type === 'text-delta') {
          content += chunk.text; streamed.add(chunk.index); send({ content: chunk.text });
        } else if (chunk.block.type === 'text') {
          if (!streamed.has(chunk.index)) { content += chunk.block.text; send({ content: chunk.block.text }); }
        } else if (chunk.block.type === 'reasoning') {
          reasoning += chunk.block.text; send({ reasoning_content: chunk.block.text });
        } else if (chunk.block.type === 'tool-call') {
          const call = { id: chunk.block.id, type: 'function', function: { name: chunk.block.name, arguments: chunk.block.arguments } };
          send({ tool_calls: [{ index: calls.length, ...call }] }); calls.push(call);
        } else throw new GatewayError(502, 'WorkBuddy 不支持该响应类型');
      }
    }
    if (!finish) throw new GatewayError(502, 'DSH 模型响应意外中断');
    if (session) this.#chatUsage.get(session)?.(usage);
    const counts = { prompt_tokens: usage.inputTokens, completion_tokens: usage.outputTokens,
      total_tokens: usage.inputTokens + usage.outputTokens, prompt_tokens_details: { cached_tokens: usage.cacheReadTokens ?? 0 } };
    if (request.stream) {
      if (!response.headersSent) response.writeHead(200, { 'content-type': 'text/event-stream' });
      send({}, finish, counts);
      response.end('data: [DONE]\n\n');
    } else {
      const message = { role: 'assistant', content, ...(reasoning ? { reasoning_content: reasoning } : {}), ...(calls.length ? { tool_calls: calls } : {}) };
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: finish }], usage: counts }));
    }
  }

  async #handle(request: import('node:http').IncomingMessage, response: ServerResponse) {
    const credential = request.headers['x-api-key'] ?? request.headers.authorization?.replace(/^Bearer /, '');
    if (typeof credential !== 'string' || !/^[a-f0-9]{64}$/.test(credential) || !timingSafeEqual(Buffer.from(credential), Buffer.from(this.#token))) throw new GatewayError(401, '无效的本机转接凭据');
    const urlPath = request.url?.split('?')[0] ?? '';
    const match = /^(?:\/thinking\/([A-Za-z0-9._~-]+))?(?:\/workbuddy\/(?<session>[a-f0-9-]+))?\/v1\/(messages|responses|chat\/completions)$/.exec(urlPath);
    if (request.method !== 'POST' || !match) throw new GatewayError(404, '不支持的本机转接接口');
    const controller = new AbortController();
    this.#requests.add(controller);
    const abort = () => controller.abort();
    response.on('close', abort);
    try {
      const chunks: Buffer[] = []; let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 32 * 1024 * 1024) throw new GatewayError(413, 'DSH 转接请求超过 32 MiB');
        chunks.push(chunk);
      }
      const rawBody = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
      if (match[3] === 'chat/completions') return await this.#handleChat(rawBody, controller.signal, match[1], response, match.groups?.session);
      if (match[3] === 'responses') {
        await this.#handleResponses(rawBody, controller.signal, match[1], response);
        return;
      }
      const body = requestSchema.parse(rawBody);
      const options = await this.#options(body, controller.signal, match[1]);
      const id = 'msg_' + randomUUID();
      const content: Record<string, unknown>[] = [];
      let usage: TokenUsage = { inputTokens: 0, outputTokens: 0 }, stop: string | undefined;
      const opened = new Map<number, { index: number; text: string }>();
      const event = (name: string, value: unknown) => { if (body.stream) response.write(`event: ${name}\ndata: ${JSON.stringify({ type: name, ...object(value) })}\n\n`); };
      if (body.stream) {
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        event('message_start', { message: { id, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: wireUsage(usage) } });
      }
      const delta = (index: number, text: string) => {
        let entry = opened.get(index);
        if (!entry) {
          entry = { index: content.length, text: '' }; opened.set(index, entry);
          const block = { type: 'text', text: '' };
          content.push(block); event('content_block_start', { index: entry.index, content_block: block });
        }
        entry.text += text;
        content[entry.index]!.text = entry.text;
        event('content_block_delta', { index: entry.index, delta: { type: 'text_delta', text } });
      };
      for await (const chunk of this.llm.stream(options)) {
        if (controller.signal.aborted) return;
        if (chunk.type === 'text-delta') delta(chunk.index, chunk.text);
        else if (chunk.type === 'block-end') {
          const block = chunk.block;
          // External reasoning has no Claude signature and must not poison history when switching back to Claude.
          if (block.type === 'reasoning') continue;
          if (block.type === 'text') {
            const entry = opened.get(chunk.index);
            if (!entry) delta(chunk.index, block.text);
            else if (entry.text !== block.text) throw new GatewayError(502, 'DSH 模型返回的流式内容不一致');
            event('content_block_stop', { index: opened.get(chunk.index)!.index });
          } else if (block.type === 'tool-call') {
            let input: Record<string, unknown>;
            try { input = object(JSON.parse(block.arguments)); }
            catch { throw new GatewayError(502, 'DSH 模型返回了无效的工具参数'); }
            const index = content.length, tool = { type: 'tool_use', id: block.id, name: block.name, input };
            content.push(tool);
            event('content_block_start', { index, content_block: { ...tool, input: {} } });
            event('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: block.arguments } });
            event('content_block_stop', { index });
          } else throw new GatewayError(502, `DSH 无法转换响应类型：${block.type}`);
        } else if (chunk.type === 'usage') usage = chunk.usage;
        else if (chunk.type === 'finish') {
          if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') throw new GatewayError(chunk.reason.failure.status ?? 502, 'DSH 模型请求失败：' + chunk.reason.failure.code);
          stop = chunk.reason.kind === 'tool-calls' ? 'tool_use' : chunk.reason.kind === 'max-tokens' ? 'max_tokens' : 'end_turn';
        }
      }
      if (!stop) throw new GatewayError(502, 'DSH 模型响应意外中断');
      if (body.stream) {
        event('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: wireUsage(usage) });
        event('message_stop', {}); response.end();
      } else {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ id, type: 'message', role: 'assistant', model: body.model, content, stop_reason: stop, stop_sequence: null, usage: wireUsage(usage) }));
      }
    } finally { response.off('close', abort); this.#requests.delete(controller); }
  }
}
