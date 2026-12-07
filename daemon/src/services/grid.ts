import type { ColumnHeader } from '../core/types';
import type { DatabaseDriver, RowEdit } from '../core/drivers/DatabaseDriver';
import { Logger } from '../core/utils/Logger';
import type { ConnectionService } from './connections';

/** 前端提交的单行变更。 */
export interface GridRowChange {
  status: 'modified' | 'added' | 'deleted' | 'unchanged';
  data: unknown[];
  original: unknown[];
  changedCols: number[];
}

/** 预览或保存所需的上下文。 */
export interface GridEditRequest {
  connectionId?: string;
  table?: string;
  schema?: string;
  querySql?: string;
  columns: ColumnHeader[];
  rows: GridRowChange[];
}

/** 编辑目标解析结果。 */
export interface GridEditTarget {
  tableName?: string;
  schemaName?: string;
}

/**
 * 从简单单表 SELECT 中解析目标表。
 *
 * 只要语句包含 JOIN、UNION、GROUP BY、HAVING、DISTINCT、INTERSECT
 * 或 EXCEPT，就无法确定行与物理表的对应关系，直接返回 undefined。
 */
export function extractSingleTableFromQuery(sql: string | undefined): string | undefined {
  if (!sql) { return undefined; }
  const cleaned = sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ');
  if (/\b(join|union|group\s+by|having|distinct|intersect|except)\b/i.test(cleaned)) {
    return undefined;
  }
  const ident = '(?:`[^`]+`|"[^"]+"|\\[[^\\]]+\\]|[A-Za-z_][\\w$]*)';
  const match = cleaned.match(new RegExp(`\\bfrom\\s+(${ident}(?:\\s*\\.\\s*${ident})?)`, 'i'));
  if (!match) { return undefined; }
  return match[1].replace(/[`"[\]]/g, '');
}

/**
 * 解析网格编辑对应的物理表。
 *
 * 表页签直接携带表名；临时查询页签只有 SQL，此时从单表 SELECT 中解析。
 */
export function resolveGridEditTarget(
  tableName: string | undefined,
  schemaName: string | undefined,
  querySql: string | undefined,
): GridEditTarget {
  if (tableName) { return { tableName, schemaName }; }
  const parsed = extractSingleTableFromQuery(querySql);
  if (!parsed) { return { tableName: undefined, schemaName }; }
  if (parsed.includes('.')) {
    const [schema, table] = parsed.split('.');
    return { tableName: table, schemaName: schema };
  }
  return { tableName: parsed, schemaName };
}

/**
 * 网格编辑服务。
 *
 * 负责把页面提交的变更转换为 UPDATE/INSERT/DELETE，或交给驱动自身的
 * 行编辑实现；预览与保存共用同一套目标解析和 SQL 生成逻辑，保证两者
 * 始终一致。
 */
export class GridService {
  private readonly logger = Logger.getInstance();

  constructor(private readonly connections: ConnectionService) {}

  /**
   * 生成变更预览 SQL。
   *
   * 只做字符串拼接，不执行任何语句；目标表无法确定时直接报错。
   */
  preview(request: GridEditRequest): { sql: string; count: number } {
    const { driver, target, columns, rows } = this.prepare(request);
    const statements = this.buildStatements(driver, target, columns, rows);
    const sql = statements.length
      ? `-- Preview: ${statements.length} changes\n\n${statements.join('\n\n')}\n`
      : '';
    return { sql, count: statements.length };
  }

  /**
   * 应用变更。
   *
   * 驱动实现 applyRowEdits 时优先使用驱动能力；否则逐条执行生成的 DML。
   * 返回实际执行的语句数与驱动报告的应用行数。
   */
  async apply(request: GridEditRequest): Promise<{ applied: number; statements: number; sql: string }> {
    const { driver, target, columns, rows } = this.prepare(request);
    const rowEditor = driver as DatabaseDriver & {
      applyRowEdits?: (
        table: string,
        changes: RowEdit[],
        columns: string[],
        pkColumns: string[],
        schema?: string,
      ) => Promise<number>;
    };

    if (typeof rowEditor.applyRowEdits === 'function') {
      const pkColumns = columns.filter(column => column.isPrimaryKey).map(column => column.name);
      const applied = await rowEditor.applyRowEdits(
        target.tableName as string,
        rows as RowEdit[],
        columns.map(column => column.name),
        pkColumns,
        target.schemaName,
      );
      this.logger.logInfo(`Grid edits applied by driver: ${applied} row(s)`);
      return { applied, statements: applied, sql: '' };
    }

    const statements = this.buildStatements(driver, target, columns, rows);
    if (!statements.length) {
      return { applied: 0, statements: 0, sql: '' };
    }
    for (const statement of statements) {
      await driver.query(statement);
    }
    this.logger.logInfo(`Grid edits applied: ${statements.length} statement(s)`);
    return { applied: statements.length, statements: statements.length, sql: statements.join('\n\n') };
  }

  /** 校验请求并解析连接、驱动与目标表。 */
  private prepare(request: GridEditRequest): {
    driver: DatabaseDriver;
    target: Required<Pick<GridEditTarget, 'tableName'>> & GridEditTarget;
    columns: ColumnHeader[];
    rows: GridRowChange[];
  } {
    const columns = Array.isArray(request.columns) ? request.columns : [];
    const rows = Array.isArray(request.rows) ? request.rows : [];
    if (!columns.length) {
      throw new Error('结果列信息缺失，无法编辑');
    }
    if (!rows.length) {
      throw new Error('没有需要保存的变更');
    }
    const target = resolveGridEditTarget(request.table, request.schema, request.querySql);
    if (!target.tableName) {
      throw new Error('仅支持简单单表查询（不含 JOIN / UNION / GROUP BY）的结果编辑');
    }
    const { driver } = this.connections.getDriver(request.connectionId);
    return {
      driver,
      target: { ...target, tableName: target.tableName },
      columns,
      rows,
    };
  }

  /**
   * 把行变更转换为 DML 语句。
   *
   * 修改与删除优先使用主键定位；无主键时退回全部列，并要求原始值
   * 完整匹配。插入跳过 null 列，让数据库使用默认值。
   */
  private buildStatements(
    driver: DatabaseDriver,
    target: GridEditTarget,
    columns: ColumnHeader[],
    rows: GridRowChange[],
  ): string[] {
    const tableName = target.tableName as string;
    const escapedTable = target.schemaName
      ? `${driver.escapeIdentifier(target.schemaName)}.${driver.escapeIdentifier(tableName)}`
      : driver.escapeIdentifier(tableName);
    const columnNames = columns.map(column => column.name);
    const pkColumns = columns.filter(column => column.isPrimaryKey).map(column => column.name);
    const identityColumns = columns.filter(column => column.isAutoIncrement).map(column => column.name);
    const whereColumns = pkColumns.length > 0 ? pkColumns : columnNames;
    const statements: string[] = [];

    for (const row of rows) {
      if (row.status === 'modified') {
        const sets = (row.changedCols || [])
          .filter(index => Number.isInteger(index) && index >= 0 && index < columnNames.length)
          .map(index => `${driver.escapeIdentifier(columnNames[index])} = ${driver.escapeValue(row.data[index])}`)
          .join(', ');
        if (!sets) { continue; }
        statements.push(`UPDATE ${escapedTable} SET ${sets} WHERE ${this.buildWhere(driver, whereColumns, columnNames, row.original)}`);
      } else if (row.status === 'added') {
        const values = columnNames
          .map((name, index) => ({ name, value: row.data[index] }))
          .filter(item => item.value !== null && item.value !== undefined);
        if (!values.length) { continue; }
        const insert = `INSERT INTO ${escapedTable} (${values.map(item => driver.escapeIdentifier(item.name)).join(', ')}) VALUES (${values.map(item => driver.escapeValue(item.value)).join(', ')})`;
        const writesIdentity = driver.driverType === 'mssql'
          && values.some(item => identityColumns.includes(item.name));
        if (writesIdentity) {
          statements.push(`SET IDENTITY_INSERT ${escapedTable} ON`);
          statements.push(insert);
          statements.push(`SET IDENTITY_INSERT ${escapedTable} OFF`);
        } else {
          statements.push(insert);
        }
      } else if (row.status === 'deleted') {
        statements.push(`DELETE FROM ${escapedTable} WHERE ${this.buildWhere(driver, whereColumns, columnNames, row.original)}`);
      }
    }
    return statements;
  }

  /** 按定位列生成 WHERE 子句，null 使用 IS NULL。 */
  private buildWhere(
    driver: DatabaseDriver,
    whereColumns: string[],
    columnNames: string[],
    original: unknown[],
  ): string {
    return whereColumns.map(column => {
      const index = columnNames.indexOf(column);
      const value = original?.[index];
      return value === null || value === undefined
        ? `${driver.escapeIdentifier(column)} IS NULL`
        : `${driver.escapeIdentifier(column)} = ${driver.escapeValue(value)}`;
    }).join(' AND ');
  }
}
