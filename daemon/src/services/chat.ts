import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Session, SessionMessage, SessionToolCall } from './sessions';
import type { SessionStore } from './sessions';
import { executeTool, openAiTools, type ToolContext } from '../tools';

export interface ChatRequest {
  sessionId: string;
  message: string;
  model?: string;
  agent?: string;
  /** 思考强度；空值表示由网关按模型默认值决定。 */
  effort?: string;
}

export type ChatEvent =
  | { type: 'start'; sessionId: string }
  | { type: 'delta'; text: string }
  | { type: 'tool_start'; name: string; args: unknown }
  | { type: 'tool_end'; name: string; ok: boolean; summary: string }
  | { type: 'done'; message: SessionMessage }
  | { type: 'aborted' }
  | { type: 'error'; message: string };

interface GatewayToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: GatewayToolCall[];
  tool_call_id?: string;
}

const MAX_TOOL_ROUNDS = 5;
const MAX_HISTORY_MESSAGES = 40;
const MAX_TOOL_RESULT_CHARS = 60_000;

/**
 * magpie 网关的 OpenAI 兼容客户端。
 *
 * 负责解析网关地址与本地调用 key；桌面版网关不要求 key，但带上也无害。
 */
export class GatewayClient {
  private baseUrl?: string;
  private apiKey?: string;

  /** 返回网关根地址，优先使用 MAGPIE_ADDR，其次读取 magpie 配置端口。 */
  url(): string {
    if (this.baseUrl) { return this.baseUrl; }
    const candidates: string[] = [];
    const addr = process.env.MAGPIE_ADDR;
    if (addr && /^[\w.-]+:\d+$/.test(addr)) {
      candidates.push(`http://${addr}`);
    }
    const configDir = process.env.MAGPIE_CONFIG_DIR
      || (process.env.XDG_CONFIG_HOME ? join(process.env.XDG_CONFIG_HOME, 'magpie') : join(homedir(), '.config', 'magpie'));
    try {
      const settings = JSON.parse(readFileSync(join(configDir, 'settings.json'), 'utf8')) as Record<string, unknown>;
      const port = Number(settings.port ?? settings.gatewayPort ?? settings.listen);
      if (Number.isFinite(port) && port > 0) {
        candidates.push(`http://127.0.0.1:${port}`);
      }
    } catch {
      /* 便携版或首次运行没有 settings.json */
    }
    candidates.push('http://127.0.0.1:3425');
    this.baseUrl = candidates[0].replace(/\/+$/, '');
    return this.baseUrl;
  }

  /** 读取网关 key：优先环境变量，其次 magpie 的 caller-keys.json。 */
  key(): string {
    if (this.apiKey !== undefined) { return this.apiKey; }
    this.apiKey = process.env.MAGPIE_API_KEY || process.env.MAGPIE_GATEWAY_KEY || '';
    if (this.apiKey) { return this.apiKey; }
    try {
      const dir = process.env.XDG_CONFIG_HOME
        ? join(process.env.XDG_CONFIG_HOME, 'magpie')
        : join(homedir(), '.config', 'magpie');
      const list = JSON.parse(readFileSync(join(dir, 'caller-keys.json'), 'utf8')) as Array<Record<string, unknown>>;
      const hit = Array.isArray(list)
        ? list.find(item => typeof item.secret === 'string' && item.name) || list.find(item => typeof item.secret === 'string')
        : undefined;
      if (hit?.secret) { this.apiKey = String(hit.secret); }
    } catch {
      /* 没有 key 文件时留空 */
    }
    return this.apiKey || '';
  }

  /** 统一构造请求头。 */
  headers(): Record<string, string> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    const key = this.key();
    if (key) { headers.authorization = `Bearer ${key}`; }
    return headers;
  }

  /** 列出网关可用模型，并保留展示名与思考强度元数据。 */
  async models(): Promise<Array<{
    id: string;
    name?: string;
    displayName?: string;
    magpie_label?: string;
    reasoningLevels?: string[];
    reasoning_levels?: string[];
    supported_reasoning_levels?: Array<{ effort?: string }>;
  }>> {
    const response = await fetch(`${this.url()}/v1/models`, {
      headers: this.headers(),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      throw new Error(`Magpie gateway ${response.status}: ${(await response.text()).slice(0, 300)}`);
    }
    const body = await response.json() as {
      data?: Array<{
        id?: string;
        name?: string;
        display_name?: string;
        magpie_label?: string;
        reasoning_levels?: string[];
        supported_reasoning_levels?: Array<{ effort?: string }>;
      }>;
    };
    return (body.data || [])
      .filter(item => typeof item.id === 'string')
      .map(item => {
        const levels = Array.isArray(item.reasoning_levels)
          ? item.reasoning_levels.filter(Boolean).map(String)
          : [];
        const supported = Array.isArray(item.supported_reasoning_levels)
          ? item.supported_reasoning_levels
            .map(level => String(level?.effort || ''))
            .filter(Boolean)
          : [];
        return {
          id: item.id as string,
          name: item.name,
          displayName: item.display_name,
          magpie_label: item.magpie_label,
          reasoningLevels: levels.length ? levels : supported,
          reasoning_levels: item.reasoning_levels,
          supported_reasoning_levels: item.supported_reasoning_levels,
        };
      });
  }
}

/**
 * 对话编排。
 *
 * 采用标准 chat completions 流式协议，服务端完成工具循环后再把最终回答
 * 落库；页面只消费 SSE 事件，不接触模型密钥与数据库凭据。
 */
export class ChatService {
  private gateway = new GatewayClient();
  private tools = openAiTools();

  constructor(
    private sessions: SessionStore,
    private toolContext: ToolContext,
  ) {}

  /** 列出可用模型，供页面选择。 */
  async models() {
    return this.gateway.models();
  }

  /**
   * 执行一轮对话并通过 emit 推送流式事件。
   *
   * 工具最多循环 MAX_TOOL_ROUNDS 轮，防止模型反复调用导致请求失控。
   */
  async run(
    request: ChatRequest,
    emit: (event: ChatEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const session = this.sessions.get(request.sessionId);
    if (!session) {
      throw new Error(`Session not found: ${request.sessionId}`);
    }
    const userMessage = request.message?.trim();
    if (!userMessage) {
      throw new Error('Message is empty');
    }

    const storedUser = this.sessions.append(session.id, { role: 'user', content: userMessage });
    const messages: ChatMessage[] = this.buildHistory({ ...session, messages: [...session.messages, storedUser] }, request.agent);
    const model = request.model?.trim() || (await this.pickModel());

    emit({ type: 'start', sessionId: session.id });

    const toolCalls: SessionToolCall[] = [];
    let answer = '';
    try {
      for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
        if (signal?.aborted) {
          emit({ type: 'aborted' });
          return;
        }
        const result = await this.streamOne(model, messages, emit, signal, request.effort);
        answer += result.text;
        if (!result.calls.length) { break; }
        if (round === MAX_TOOL_ROUNDS) {
          throw new Error('Tool loop exceeded the maximum number of rounds');
        }

        messages.push({
          role: 'assistant',
          content: result.text || null,
          tool_calls: result.calls,
        });

        for (const call of result.calls) {
          if (signal?.aborted) {
            emit({ type: 'aborted' });
            return;
          }
          const parsed = this.parseArgs(call.function.arguments);
          emit({ type: 'tool_start', name: call.function.name, args: parsed });
          try {
            const output = await executeTool(call.function.name, parsed, this.toolContext);
            const text = this.limit(JSON.stringify(output));
            toolCalls.push({ name: call.function.name, args: parsed, result: output });
            emit({ type: 'tool_end', name: call.function.name, ok: true, summary: this.summarize(output) });
            messages.push({ role: 'tool', tool_call_id: call.id, content: text });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            toolCalls.push({ name: call.function.name, args: parsed, error: message });
            emit({ type: 'tool_end', name: call.function.name, ok: false, summary: message });
            messages.push({ role: 'tool', tool_call_id: call.id, content: `Error: ${message}` });
          }
        }
      }

      const saved = this.sessions.append(session.id, {
        role: 'assistant',
        content: answer || '（本轮没有返回文本）',
        toolCalls: toolCalls.length ? toolCalls : undefined,
      });
      emit({ type: 'done', message: saved });
    } catch (error) {
      if (signal?.aborted) {
        emit({ type: 'aborted' });
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      emit({ type: 'error', message });
    }
  }

  /** 组装系统提示与最近若干轮对话，并按助手角色调整回答侧重。 */
  private buildHistory(session: Session, agent?: string): ChatMessage[] {
    const binding: string[] = [];
    if (session.connectionId) {
      binding.push(`当前会话绑定的连接 id 是 ${session.connectionId}，调用工具时优先使用该连接。`);
    }
    if (session.database) {
      binding.push(`当前数据库是 ${session.database}。`);
    }
    const system: ChatMessage = {
      role: 'system',
      content: [
        '你是 Sqlens 数据库助手，运行在 magpie 的 Sqlens 页面中。',
        this.agentInstruction(agent),
        '你可以调用工具查看连接、数据库、schema、表和列，并执行只读 SQL。',
        '回答使用中文，先给结论，再给必要依据；SQL 使用 fenced code block。',
        '不要编造表名或字段名，不确定时先调用 search_schema 或 describe_table。',
        'list_schemas 返回逻辑 schema；list_tables、describe_table、search_schema 的 schema 参数应使用该逻辑 schema（SQLite 通常为 main），不要传数据库文件名。',
        '写操作默认关闭；需要写入时提示用户在页面中手动执行或调整插件设置。',
        ...binding,
      ].join('\n'),
    };
    const history = session.messages
      .slice(-MAX_HISTORY_MESSAGES)
      .filter(message => message.role !== 'system')
      .map<ChatMessage>(message => ({
        role: message.role,
        content: message.content,
      }));
    return [system, ...history];
  }

  /** 返回助手角色的附加提示；未知角色回退到通用助手。 */
  private agentInstruction(agent?: string): string {
    if (agent === 'analyst') {
      return '当前角色是数据分析助手：优先确认指标口径、时间范围与聚合维度，给出可复核的统计 SQL，并解释结果含义。';
    }
    if (agent === 'tuner') {
      return '当前角色是 SQL 调优助手：关注执行计划、索引命中、扫描行数与改写方式，先指出瓶颈，再给出可验证的优化建议。';
    }
    return '当前角色是通用助手：兼顾结构说明、SQL 生成与错误排查，回答保持简明。';
  }

  /** 没有指定模型时，取网关返回的第一个模型。 */
  private async pickModel(): Promise<string> {
    const models = await this.gateway.models();
    if (!models.length) {
      throw new Error('Magpie gateway has no available model');
    }
    return models[0].id;
  }

  /**
   * 发起一次流式请求，边转发文本增量边累积工具调用。
   */
  private async streamOne(
    model: string,
    messages: ChatMessage[],
    emit: (event: ChatEvent) => void,
    signal?: AbortSignal,
    effort?: string,
  ): Promise<{ text: string; calls: GatewayToolCall[] }> {
    const timeout = AbortSignal.timeout(180_000);
    const payload: Record<string, unknown> = { model, messages, tools: this.tools, stream: true };
    // 空字符串表示自动，不向网关发送该字段，避免覆盖模型默认值。
    if (effort && effort.trim()) { payload.reasoning_effort = effort.trim(); }
    const response = await fetch(`${this.gateway.url()}/v1/chat/completions`, {
      method: 'POST',
      headers: this.gateway.headers(),
      body: JSON.stringify(payload),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Magpie gateway ${response.status}: ${body.slice(0, 400)}`);
    }
    if (!response.body) {
      throw new Error('Magpie gateway returned an empty stream');
    }

    const decoder = new TextDecoder();
    const calls = new Map<number, { id: string; name: string; arguments: string }>();
    let buffer = '';
    let text = '';
    let done = false;

    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      if (signal?.aborted) {
        break;
      }
      buffer += decoder.decode(chunk, { stream: true });
      let boundary = buffer.indexOf('\n\n');
      while (boundary >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const line = block.split('\n').find(item => item.startsWith('data:'));
        if (line) {
          const payload = line.slice(5).trim();
          if (payload === '[DONE]') {
            done = true;
          } else if (payload) {
            const parsed = this.parseChunk(payload);
            const delta = parsed?.choices?.[0]?.delta;
            if (typeof delta?.content === 'string' && delta.content) {
              text += delta.content;
              emit({ type: 'delta', text: delta.content });
            }
            if (Array.isArray(delta?.tool_calls)) {
              for (const item of delta.tool_calls) {
                const index = Number(item.index ?? 0);
                const current = calls.get(index) || { id: '', name: '', arguments: '' };
                if (typeof item.id === 'string' && item.id) { current.id = item.id; }
                if (typeof item.function?.name === 'string') { current.name += item.function.name; }
                if (typeof item.function?.arguments === 'string') { current.arguments += item.function.arguments; }
                calls.set(index, current);
              }
            }
          }
        }
        if (done) { break; }
        boundary = buffer.indexOf('\n\n');
      }
      if (done) { break; }
    }

    return {
      text,
      calls: [...calls.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([index, value]) => ({
          id: value.id || `call_${index}`,
          type: 'function' as const,
          function: { name: value.name, arguments: value.arguments || '{}' },
        }))
        .filter(call => call.function.name),
    };
  }

  /** 安全解析 SSE 数据块，忽略心跳与非 JSON 行。 */
  private parseChunk(payload: string): { choices?: Array<{ delta?: { content?: string; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> } }> } | undefined {
    try {
      return JSON.parse(payload);
    } catch {
      return undefined;
    }
  }

  /** 解析工具参数；模型偶尔返回空串或非对象。 */
  private parseArgs(raw: string): Record<string, unknown> {
    try {
      const parsed = JSON.parse(raw || '{}');
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  /** 限制回传给模型的工具结果长度，避免超出上下文。 */
  private limit(value: string): string {
    return value.length > MAX_TOOL_RESULT_CHARS
      ? `${value.slice(0, MAX_TOOL_RESULT_CHARS)}\n…(truncated)`
      : value;
  }

  /** 为页面生成简短的工具执行摘要。 */
  private summarize(output: unknown): string {
    if (Array.isArray(output)) { return `${output.length} rows`; }
    if (output && typeof output === 'object') {
      const record = output as Record<string, unknown>;
      for (const key of ['rows', 'tables', 'databases', 'schemas', 'connections', 'columns', 'matches']) {
        const value = record[key];
        if (Array.isArray(value)) { return `${value.length} ${key}`; }
      }
      if (typeof record.affectedRows === 'number') { return `${record.affectedRows} affected`; }
    }
    return 'ok';
  }
}
