import type { QueryResult } from '../core/types';
import { SecurityGuard } from '../core/mcp/SecurityGuard';
import { Logger } from '../core/utils/Logger';
import type { ConnectionService } from './connections';

export interface QueryOptions {
  maxRows?: number;
  timeoutMs?: number;
  /** AI 工具调用时开启安全校验。 */
  guard?: {
    readOnly: boolean;
    allowWrite: boolean;
    allowDdl?: boolean;
  };
}

/**
 * 查询执行服务。
 *
 * 负责超时、取消、行数截断与 AI 侧安全校验；驱动本身只关心数据库协议。
 */
export class QueryService {
  private guard = new SecurityGuard();
  private logger = Logger.getInstance();

  constructor(private connections: ConnectionService) {}

  /**
   * 执行一条语句。
   *
   * guard 存在时按只读/可写策略校验，并对敏感列做掩码；
   * 页面手动执行不传 guard，保持与 VS Code 扩展一致的直接执行体验。
   */
  async run(connectionId: string | undefined, sql: string, options: QueryOptions = {}): Promise<QueryResult> {
    const entry = this.connections.getDriver(connectionId);
    const trimmed = String(sql ?? '').trim();
    if (!trimmed) {
      throw new Error('SQL is empty');
    }

    if (options.guard) {
      const verdict = this.guard.validate(trimmed, {
        readOnly: options.guard.readOnly,
        allowWrite: options.guard.allowWrite,
        allowDdl: options.guard.allowDdl,
        driverType: entry.driver.driverType,
      });
      if (!verdict.ok) {
        throw new Error(verdict.reason || 'Statement blocked by security policy');
      }
    }

    const timeoutMs = Number.isFinite(options.timeoutMs) && Number(options.timeoutMs) > 0
      ? Number(options.timeoutMs)
      : 60_000;
    const started = Date.now();
    let result: QueryResult;

    try {
      result = await this.withTimeout(entry.driver.query(trimmed), timeoutMs, () => entry.driver.cancelQuery());
    } catch (error) {
      this.logger.logError(`Query failed on ${entry.config.name}`, error);
      throw error;
    }

    this.logger.logSQL(trimmed, Date.now() - started);

    const maxRows = Number.isFinite(options.maxRows) && Number(options.maxRows) > 0
      ? Math.floor(Number(options.maxRows))
      : 1000;
    if (result.rows.length > maxRows) {
      result = { ...result, rows: result.rows.slice(0, maxRows), truncated: true };
    }

    if (options.guard) {
      const columnNames = result.columns.map(column => column.name);
      const masked = this.guard.maskRows(columnNames, result.rows);
      if (masked.maskedCount > 0) {
        result = { ...result, rows: masked.rows };
      }
    }

    return result;
  }

  /** 取消指定连接上正在执行的语句。 */
  async cancel(connectionId?: string): Promise<void> {
    const entry = this.connections.getDriver(connectionId);
    await entry.driver.cancelQuery();
  }

  /** 超过时限后触发驱动取消，并把超时错误抛给调用方。 */
  private async withTimeout<T>(task: Promise<T>, timeoutMs: number, cancel: () => Promise<void>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        void cancel().catch(() => undefined);
        reject(new Error(`Query timed out after ${timeoutMs} ms`));
      }, timeoutMs);
    });
    try {
      return await Promise.race([task, timeout]);
    } finally {
      if (timer) { clearTimeout(timer); }
    }
  }
}
