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

/** 执行计划结果，格式与 React 计划面板的 PlanData 一致。 */
export interface ExplainResult {
  driverType: string;
  plan: {
    format: 'json' | 'text' | 'sqlite';
    raw: unknown;
  };
}

/**
 * 把单元格值转换为可 JSON 序列化的形式。
 *
 * 与源扩展的 serializeQueryResult 保持一致：Buffer 转 UTF-8 文本，
 * BigInt 转字符串，其余对象尽量序列化为 JSON，避免 HTTP 响应阶段
 * JSON.stringify 因特殊值失败。
 */
function serializeCell(value: unknown): unknown {
  if (value === null || value === undefined) { return null; }
  if (Buffer.isBuffer(value)) { return value.toString('utf8'); }
  if (typeof value === 'bigint') { return value.toString(); }
  if (typeof value === 'object') {
    try { return JSON.stringify(value); } catch { return String(value); }
  }
  return value;
}

/**
 * 序列化查询结果及其附加结果集。
 *
 * 驱动可能直接返回 Date、Buffer、BigInt 或嵌套对象；统一在此处转换，
 * 让 /query、/grid/page 等 HTTP 接口共享同一套传输格式。
 */
export function serializeQueryResult(result: QueryResult): QueryResult {
  const serializeRows = (rows: unknown[][]): unknown[][] =>
    rows.map(row => row.map(serializeCell));

  return {
    ...result,
    rows: serializeRows(result.rows),
    ...(result.resultSets
      ? { resultSets: result.resultSets.map(set => ({ columns: set.columns, rows: serializeRows(set.rows) })) }
      : {}),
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

    return serializeQueryResult(result);
  }

  /**
   * 依次执行多条语句。
   *
   * 结构编辑生成的 DDL 往往包含多条语句，逐条执行可精确到失败的那一步；
   * 任一条失败立即中止并抛出原始错误，由页面提示用户。
   */
  async runMultiple(connectionId: string | undefined, sql: string, options: QueryOptions = {}): Promise<QueryResult[]> {
    const entry = this.connections.getDriver(connectionId);
    const text = String(sql ?? '').trim();
    if (!text) {
      throw new Error('SQL is empty');
    }

    if (options.guard) {
      const verdict = this.guard.validate(text, {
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
    let results: QueryResult[];

    try {
      results = await this.withTimeout(
        entry.driver.queryMultiple(text),
        timeoutMs,
        () => entry.driver.cancelQuery(),
      );
    } catch (error) {
      this.logger.logError(`Batch execution failed on ${entry.config.name}`, error);
      throw error;
    }

    this.logger.logSQL(text, Date.now() - started);
    return results.map(result => serializeQueryResult(result));
  }

  /**
   * 生成执行计划。
   *
   * 各驱动的 EXPLAIN 语法不同：PostgreSQL 与 MySQL 优先取 JSON 计划，
   * 失败时回退到文本；MSSQL、MongoDB 与 Elasticsearch 调用驱动专用方法；
   * SQLite 使用 EXPLAIN QUERY PLAN，供计划面板绘制树形结构。
   */
  async explain(
    connectionId: string | undefined,
    sql: string,
    options: QueryOptions = {},
  ): Promise<ExplainResult> {
    const entry = this.connections.getDriver(connectionId);
    const text = String(sql ?? '').trim();
    if (!text) {
      throw new Error('SQL is empty');
    }

    const driverType = entry.driver.driverType;
    const timeoutMs = Number.isFinite(options.timeoutMs) && Number(options.timeoutMs) > 0
      ? Number(options.timeoutMs)
      : 60_000;
    const started = Date.now();

    /** 执行一条 EXPLAIN 语句，并复用查询超时与取消逻辑。 */
    const runSql = (statement: string): Promise<QueryResult> =>
      this.withTimeout(entry.driver.query(statement), timeoutMs, () => entry.driver.cancelQuery());

    /** 把二维行拼成便于阅读的文本计划。 */
    const textPlan = (result: QueryResult): string =>
      result.rows.map(row => row.map(value => String(value)).join(' | ')).join('\n');

    try {
      let plan: ExplainResult['plan'];
      switch (driverType) {
        case 'postgresql': {
          try {
            const result = await runSql(`EXPLAIN (FORMAT JSON) ${text}`);
            plan = { format: 'json', raw: result.rows[0]?.[0] };
          } catch {
            const result = await runSql(`EXPLAIN ${text}`);
            plan = { format: 'text', raw: result.rows.map(row => row[0]).join('\n') };
          }
          break;
        }
        case 'mysql':
        case 'mariadb': {
          try {
            const result = await runSql(`EXPLAIN FORMAT=JSON ${text}`);
            plan = { format: 'json', raw: result.rows[0]?.[0] || result.rows[0]?.[1] };
          } catch {
            const result = await runSql(`EXPLAIN ${text}`);
            plan = { format: 'text', raw: result.rows.map(row => JSON.stringify(row)).join('\n') };
          }
          break;
        }
        case 'mssql': {
          const result = await (entry.driver as unknown as {
            explainQuery: (statement: string) => Promise<QueryResult>;
          }).explainQuery(text);
          plan = { format: 'text', raw: textPlan(result) };
          break;
        }
        case 'mongodb': {
          const result = await (entry.driver as unknown as {
            explainQuery: (statement: string) => Promise<QueryResult>;
          }).explainQuery(text);
          plan = { format: 'json', raw: result.rows[0]?.[0] };
          break;
        }
        case 'elasticsearch': {
          const index = text.match(/^\s*(?:GET|POST)\s+\/?([^/\s?]+)\/_search/i)?.[1] || '_all';
          const body = text.match(/\{[\s\S]*\}\s*$/)?.[0] || '';
          const result = await (entry.driver as unknown as {
            explainSearch: (index: string, bodyJson: string) => Promise<QueryResult>;
          }).explainSearch(index, body);
          plan = { format: 'json', raw: result.rows[0]?.[0] };
          break;
        }
        case 'sqlite': {
          const result = await runSql(`EXPLAIN QUERY PLAN ${text}`);
          plan = { format: 'sqlite', raw: result.rows };
          break;
        }
        case 'clickhouse': {
          const result = await runSql(`EXPLAIN ${text}`);
          plan = { format: 'text', raw: textPlan(result) };
          break;
        }
        default:
          throw new Error(`当前连接类型 ${driverType} 暂不支持执行计划`);
      }

      this.logger.logSQL(`EXPLAIN ${text}`, Date.now() - started);
      return { driverType, plan };
    } catch (error) {
      this.logger.logError(`EXPLAIN failed on ${entry.config.name}`, error);
      throw error;
    }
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
