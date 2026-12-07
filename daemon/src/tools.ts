import type { ConnectionService } from './services/connections';
import type { QueryService } from './services/query';
import type { SettingsService } from './services/settings';

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolContext {
  connections: ConnectionService;
  queries: QueryService;
  settings: SettingsService;
}

/**
 * 规范化 schema 参数。
 *
 * SQLite 的 schema 只有 main，模型容易把数据库文件名当作 schema；
 * 当取值等于当前数据库文件名时直接忽略，回退到驱动默认 schema。
 */
function normalizeSchema(
  ctx: ToolContext,
  connectionId: string | undefined,
  schema: unknown,
): string | undefined {
  const value = typeof schema === 'string' ? schema.trim() : '';
  if (!value) { return undefined; }
  try {
    const entry = ctx.connections.getDriver(connectionId);
    if (entry.driver.driverType === 'sqlite') {
      const database = entry.config.database;
      const fileName = database ? database.split(/[\\/]/).pop() : undefined;
      if (value === database || value === fileName) {
        // 文件名不是 schema，忽略后让 SQLite 使用 main。
        return undefined;
      }
    }
  } catch {
    /* 连接未打开时保留原值，由后续调用返回明确错误 */
  }
  return value;
}

/**
 * 插件向 magpie 暴露的工具集合。
 *
 * 与 sqlens 自带 MCP 的命名保持一致，便于已有提示词直接迁移；
 * 由 magpie 自动注册到 Library 的 MCP 页签，无需手写 mcp.json。
 */
export function toolDefinitions(): ToolDefinition[] {
  const connectionArg = {
    type: 'string',
    description: 'Connection id from list_connections. Omit to use the active connection.',
  };
  const schemaArg = {
    type: 'string',
    description:
      'Logical schema from list_schemas. SQLite uses "main" (not the database file name); MySQL and ClickHouse use the database name. Omit to use the default schema.',
  };
  return [
    {
      name: 'list_connections',
      description: 'List database connections available in Sqlens. Returns id, name, type and database; credentials are never returned.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: 'list_databases',
      description: 'List databases on an open connection. Call connect first when the connection is closed. For MySQL and ClickHouse this is also the schema namespace; for SQLite it returns the database file name.',
      parameters: {
        type: 'object',
        properties: { connectionId: connectionArg },
        additionalProperties: false,
      },
    },
    {
      name: 'list_schemas',
      description: 'List logical schemas on an open connection. SQLite returns "main"; MySQL and ClickHouse return none because the database is the namespace.',
      parameters: {
        type: 'object',
        properties: {
          connectionId: connectionArg,
          database: {
            type: 'string',
            description:
              'Database name from list_databases used to scope the listing. Omit for file-based connections such as SQLite.',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'list_tables',
      description: 'List tables and views in a schema. Omit schema to use the default schema.',
      parameters: {
        type: 'object',
        properties: { connectionId: connectionArg, schema: schemaArg },
        additionalProperties: false,
      },
    },
    {
      name: 'describe_table',
      description: 'Describe columns, primary key and indexes of a table.',
      parameters: {
        type: 'object',
        properties: {
          connectionId: connectionArg,
          table: { type: 'string', description: 'Table name.' },
          schema: schemaArg,
        },
        required: ['table'],
        additionalProperties: false,
      },
    },
    {
      name: 'search_schema',
      description: 'Search table and column names by keyword in the current schema.',
      parameters: {
        type: 'object',
        properties: {
          connectionId: connectionArg,
          keyword: { type: 'string', description: 'Table or column name fragment.' },
          schema: schemaArg,
        },
        required: ['keyword'],
        additionalProperties: false,
      },
    },
    {
      name: 'run_query',
      description: 'Run one read-only SQL statement. Results are capped by maxRows. Use LIMIT for large tables.',
      parameters: {
        type: 'object',
        properties: {
          connectionId: connectionArg,
          sql: { type: 'string' },
          maxRows: { type: 'number', minimum: 1, maximum: 1000 },
        },
        required: ['sql'],
        additionalProperties: false,
      },
    },
    {
      name: 'write_query',
      description: 'Run one write statement. Disabled unless allowWrite is on in the plugin settings; UPDATE/DELETE must have a WHERE clause.',
      parameters: {
        type: 'object',
        properties: { connectionId: connectionArg, sql: { type: 'string' } },
        required: ['sql'],
        additionalProperties: false,
      },
    },
  ];
}

/** 把工具定义转换为 OpenAI chat completions 需要的 function 结构。 */
export function openAiTools(): Array<{ type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }> {
  return toolDefinitions().map(tool => ({
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }));
}

/**
 * 执行一个工具调用。
 *
 * magpie 工具钩子与 MCP 调用共用这一入口，保证调用行为一致。
 */
export async function executeTool(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<unknown> {
  const connectionId = typeof args.connectionId === 'string' ? args.connectionId : undefined;
  switch (name) {
    case 'list_connections':
      return { connections: ctx.connections.list() };
    case 'list_databases':
      return { databases: await ctx.connections.listDatabases(connectionId) };
    case 'list_schemas':
      return {
        schemas: await ctx.connections.listSchemas(
          connectionId,
          typeof args.database === 'string' ? args.database : undefined,
        ),
      };
    case 'list_tables':
      return {
        tables: await ctx.connections.listTables(
          connectionId,
          normalizeSchema(ctx, connectionId, args.schema),
        ),
      };
    case 'describe_table': {
      const table = String(args.table ?? '');
      if (!table) { throw new Error('table is required'); }
      const schema = normalizeSchema(ctx, connectionId, args.schema);
      const entry = ctx.connections.getDriver(connectionId);
      const [columns, primaryKey, indexes] = await Promise.all([
        entry.driver.getColumns(table, schema),
        entry.driver.getPrimaryKey(table, schema),
        entry.driver.getIndexes(table, schema),
      ]);
      return { table, schema, columns, primaryKey, indexes };
    }
    case 'search_schema': {
      const keyword = String(args.keyword ?? '').trim().toLowerCase();
      if (!keyword) { throw new Error('keyword is required'); }
      const schema = normalizeSchema(ctx, connectionId, args.schema);
      const entry = ctx.connections.getDriver(connectionId);
      const tables = await entry.driver.getTables(schema);
      const hits: Array<{ table: string; columns: string[] }> = [];
      for (const table of tables) {
        if (table.name.toLowerCase().includes(keyword)) {
          hits.push({ table: table.name, columns: [] });
          continue;
        }
        const columns = await entry.driver.getColumns(table.name, schema).catch(() => []);
        const matched = columns.filter(column => column.name.toLowerCase().includes(keyword)).map(column => column.name);
        if (matched.length) {
          hits.push({ table: table.name, columns: matched });
        }
      }
      return { keyword, matches: hits.slice(0, 50) };
    }
    case 'run_query':
      return ctx.queries.run(connectionId, String(args.sql ?? ''), {
        maxRows: typeof args.maxRows === 'number' ? args.maxRows : ctx.settings.get().maxRows,
        timeoutMs: ctx.settings.get().timeoutMs,
        guard: { readOnly: true, allowWrite: false },
      });
    case 'write_query': {
      const settings = ctx.settings.get();
      return ctx.queries.run(connectionId, String(args.sql ?? ''), {
        maxRows: settings.maxRows,
        timeoutMs: settings.timeoutMs,
        guard: {
          readOnly: false,
          allowWrite: settings.allowWrite,
          allowDdl: settings.allowDdl,
        },
      });
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}
