import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface SessionToolCall {
  name: string;
  args?: unknown;
  result?: unknown;
  error?: string;
}

export interface SessionMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  toolCalls?: SessionToolCall[];
  createdAt: number;
}

export interface Session {
  id: string;
  title: string;
  connectionId?: string;
  database?: string;
  /** 编辑器草稿，按会话保存，页面重新打开时恢复。 */
  draft?: string;
  messages: SessionMessage[];
  createdAt: number;
  updatedAt: number;
}

/** 会话列表使用的轻量结构，不携带完整消息。 */
export interface SessionSummary {
  id: string;
  title: string;
  connectionId?: string;
  database?: string;
  messageCount: number;
  lastMessage?: string;
  createdAt: number;
  updatedAt: number;
}

interface SessionFile {
  version: number;
  sessions: Session[];
}

const MAX_SESSIONS = 200;
const MAX_MESSAGES = 300;

/**
 * 对话会话存储。
 *
 * 数据写入 ~/.config/magpie/sqlens-page/sessions.json，与 magpie 的其他
 * 插件数据保持同一目录约定；采用临时文件 + rename，避免写入中断损坏文件。
 */
export class SessionStore {
  private filePath: string;

  constructor(filePath?: string) {
    this.filePath = filePath || join(configDir(), 'sessions.json');
  }

  /** 读取全部会话；文件缺失或损坏时返回空列表。 */
  list(): Session[] {
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<SessionFile>;
      if (Array.isArray(parsed.sessions)) {
        return parsed.sessions.sort((a, b) => b.updatedAt - a.updatedAt);
      }
    } catch {
      /* 首次运行或文件损坏，按空列表处理 */
    }
    return [];
  }

  /** 读取单个会话。 */
  get(id: string): Session | undefined {
    return this.list().find(session => session.id === id);
  }

  /**
   * 读取会话摘要。
   *
   * 列表只需要标题与最后一条消息；把完整消息留在 /sessions/:id，
   * 避免会话多时一次传输数百 KB。
   */
  summaries(): SessionSummary[] {
    return this.list().map(session => {
      const last = session.messages[session.messages.length - 1];
      return {
        id: session.id,
        title: session.title,
        connectionId: session.connectionId,
        database: session.database,
        messageCount: session.messages.length,
        lastMessage: last?.content?.slice(0, 120),
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
      };
    });
  }

  /** 新建会话并返回完整对象。 */
  create(input: { title?: string; connectionId?: string; database?: string } = {}): Session {
    const now = Date.now();
    const session: Session = {
      id: randomUUID(),
      title: input.title?.trim() || '新会话',
      connectionId: input.connectionId,
      database: input.database,
      messages: [],
      createdAt: now,
      updatedAt: now,
    };
    const sessions = this.list();
    sessions.unshift(session);
    this.write(sessions);
    return session;
  }

  /** 更新会话标题或绑定上下文。 */
  update(id: string, patch: Partial<Pick<Session, 'title' | 'connectionId' | 'database' | 'draft'>>): Session {
    const sessions = this.list();
    const index = sessions.findIndex(session => session.id === id);
    if (index < 0) {
      throw new Error(`Session not found: ${id}`);
    }
    sessions[index] = { ...sessions[index], ...patch, updatedAt: Date.now() };
    this.write(sessions);
    return sessions[index];
  }

  /** 追加一条消息；会话不存在时自动创建。 */
  append(id: string, message: Omit<SessionMessage, 'id' | 'createdAt'>): SessionMessage {
    const sessions = this.list();
    let index = sessions.findIndex(session => session.id === id);
    if (index < 0) {
      const created = this.create({ title: message.content.slice(0, 40) || '新会话' });
      sessions.unshift(created);
      index = 0;
    }
    const entry: SessionMessage = {
      ...message,
      id: randomUUID(),
      createdAt: Date.now(),
    };
    const session = sessions[index];
    session.messages.push(entry);
    if (session.messages.length > MAX_MESSAGES) {
      session.messages = session.messages.slice(-MAX_MESSAGES);
    }
    if (session.messages.length === 1 && session.title === '新会话' && message.role === 'user') {
      session.title = message.content.slice(0, 40) || '新会话';
    }
    session.updatedAt = Date.now();
    this.write(sessions);
    return entry;
  }

  /** 删除会话。 */
  remove(id: string): void {
    this.write(this.list().filter(session => session.id !== id));
  }

  /** 清空指定会话的消息，保留标题与连接上下文。 */
  clearMessages(id: string): Session {
    const sessions = this.list();
    const index = sessions.findIndex(session => session.id === id);
    if (index < 0) {
      throw new Error(`Session not found: ${id}`);
    }
    sessions[index] = { ...sessions[index], messages: [], updatedAt: Date.now() };
    this.write(sessions);
    return sessions[index];
  }

  /** 清空会话；用于设置页的“清除对话”。 */
  clear(): void {
    this.write([]);
  }

  /** 原子写入会话文件。 */
  private write(sessions: Session[]): void {
    const payload: SessionFile = {
      version: 1,
      sessions: sessions.slice(0, MAX_SESSIONS),
    };
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600 });
    renameSync(tmp, this.filePath);
  }
}

/**
 * 插件数据目录。
 *
 * 默认放在 magpie 的配置目录下；SQLENS_PAGE_CONFIG 供测试与便携部署改写。
 */
function configDir(): string {
  return process.env.SQLENS_PAGE_CONFIG
    || join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'magpie', 'sqlens-page');
}
