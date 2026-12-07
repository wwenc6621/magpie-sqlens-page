import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
var __require = /* @__PURE__ */ ((x) => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {
  get: (a, b) => (typeof require !== "undefined" ? require : a)[b]
}) : x)(function(x) {
  if (typeof require !== "undefined") return require.apply(this, arguments);
  throw Error('Dynamic require of "' + x + '" is not supported');
});

// daemon/src/server.ts
import http from "node:http";
import { randomBytes as randomBytes2 } from "node:crypto";

// daemon/src/core/drivers/DatabaseDriver.ts
var BaseDriver = class {
  _isConnected = false;
  _config = null;
  get isConnected() {
    return this._isConnected;
  }
  async queryMultiple(sql) {
    const statements = this.splitStatements(sql);
    const results = [];
    for (const stmt of statements) {
      const trimmed = stmt.trim();
      if (trimmed) {
        results.push(await this.query(trimmed));
      }
    }
    return results;
  }
  paginationSQL(limit, offset) {
    return `LIMIT ${limit} OFFSET ${offset}`;
  }
  /**
   * Split SQL text into individual statements by semicolons.
   * Respects string literals and comments.
   */
  splitStatements(sql) {
    const statements = [];
    let current = "";
    let inSingleQuote = false;
    let inDoubleQuote = false;
    let inLineComment = false;
    let inBlockComment = false;
    for (let i = 0; i < sql.length; i++) {
      const char = sql[i];
      const next = sql[i + 1];
      if (inLineComment) {
        current += char;
        if (char === "\n") {
          inLineComment = false;
        }
        continue;
      }
      if (inBlockComment) {
        current += char;
        if (char === "*" && next === "/") {
          current += "/";
          i++;
          inBlockComment = false;
        }
        continue;
      }
      if (inSingleQuote) {
        current += char;
        if (char === "'" && next === "'") {
          current += "'";
          i++;
        } else if (char === "'") {
          inSingleQuote = false;
        }
        continue;
      }
      if (inDoubleQuote) {
        current += char;
        if (char === '"') {
          inDoubleQuote = false;
        }
        continue;
      }
      if (char === "-" && next === "-") {
        current += "--";
        i++;
        inLineComment = true;
        continue;
      }
      if (char === "/" && next === "*") {
        current += "/*";
        i++;
        inBlockComment = true;
        continue;
      }
      if (char === "'") {
        inSingleQuote = true;
        current += char;
        continue;
      }
      if (char === '"') {
        inDoubleQuote = true;
        current += char;
        continue;
      }
      if (char === ";") {
        const trimmed2 = current.trim();
        if (trimmed2) {
          statements.push(trimmed2);
        }
        current = "";
        continue;
      }
      current += char;
    }
    const trimmed = current.trim();
    if (trimmed) {
      statements.push(trimmed);
    }
    return statements;
  }
  ensureConnected() {
    if (!this._isConnected) {
      throw new Error("Not connected to database");
    }
  }
};

// daemon/src/core/drivers/MySQLDriver.ts
import * as mysql from "mysql2/promise";

// daemon/src/core/utils/Logger.ts
var Logger = class _Logger {
  static instance;
  logs = [];
  listeners = /* @__PURE__ */ new Set();
  /** 取全局单例，保证各驱动写入同一份日志。 */
  static getInstance() {
    if (!_Logger.instance) {
      _Logger.instance = new _Logger();
    }
    return _Logger.instance;
  }
  /** 订阅新日志，供 daemon 推送到页面。 */
  onDidAddLog(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  /** 记录普通信息。 */
  logInfo(message) {
    this.addEntry({ timestamp: /* @__PURE__ */ new Date(), type: "info", message });
  }
  /** 记录异常，保留堆栈便于定位驱动问题。 */
  logError(message, error) {
    const details = error instanceof Error ? error.stack || error.message : String(error);
    this.addEntry({ timestamp: /* @__PURE__ */ new Date(), type: "error", message, details });
  }
  /** 记录 SQL 及其耗时。 */
  logSQL(sql, executionTime, error) {
    this.addEntry({ timestamp: /* @__PURE__ */ new Date(), type: "sql", message: sql, executionTime, details: error });
  }
  /** 返回最近的日志副本，避免调用方修改内部数组。 */
  getLogs() {
    return this.logs.slice();
  }
  /** 清空内存日志。 */
  clear() {
    this.logs = [];
  }
  /** 兼容原接口；独立进程没有输出面板可打开。 */
  showOutput() {
  }
  /** 写入一条日志并通知订阅者，最多保留 1000 条。 */
  addEntry(entry) {
    this.logs.unshift(entry);
    if (this.logs.length > 1e3) {
      this.logs.pop();
    }
    for (const listener of this.listeners) {
      try {
        listener(entry);
      } catch {
      }
    }
  }
};

// daemon/src/core/drivers/MySQLDriver.ts
var MySQLDriver = class extends BaseDriver {
  driverType = "mysql";
  pool = null;
  currentDb = "";
  /** Connection thread running the active query, for KILL QUERY cancellation. */
  activeThreadId;
  async connect(config) {
    const poolConfig = {
      host: config.host,
      port: config.port,
      user: config.username,
      password: config.password,
      database: config.database || void 0,
      waitForConnections: true,
      connectionLimit: 5,
      queueLimit: 0,
      connectTimeout: 1e4,
      multipleStatements: true,
      dateStrings: true
    };
    if (config.ssl.mode !== "disabled") {
      poolConfig.ssl = this.buildSSLOptions(config);
    }
    try {
      this.pool = mysql.createPool(poolConfig);
      const conn = await this.pool.getConnection();
      conn.release();
    } catch (err) {
      if (config.ssl.mode === "preferred" && err instanceof Error && (err.message.includes("does not support secure connection") || err.message.includes("SSL"))) {
        Logger.getInstance().logInfo("MySQL server does not support secure connection. Falling back to unencrypted connection.");
        delete poolConfig.ssl;
        if (this.pool) {
          await this.pool.end().catch(() => {
          });
        }
        this.pool = mysql.createPool(poolConfig);
        const conn = await this.pool.getConnection();
        conn.release();
      } else {
        throw err;
      }
    }
    this.currentDb = config.database || "";
    this._config = config;
    this._isConnected = true;
  }
  async disconnect() {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
    this._isConnected = false;
    this._config = null;
  }
  async testConnection(config) {
    let testPool = null;
    try {
      const poolConfig = {
        host: config.host,
        port: config.port,
        user: config.username,
        password: config.password,
        database: config.database || void 0,
        connectTimeout: 1e4,
        connectionLimit: 1
      };
      if (config.ssl.mode !== "disabled") {
        poolConfig.ssl = this.buildSSLOptions(config);
      }
      let conn;
      try {
        testPool = mysql.createPool(poolConfig);
        conn = await testPool.getConnection();
      } catch (err) {
        if (config.ssl.mode === "preferred" && err instanceof Error && (err.message.includes("does not support secure connection") || err.message.includes("SSL"))) {
          Logger.getInstance().logInfo("MySQL server does not support secure connection during test. Falling back to unencrypted connection.");
          delete poolConfig.ssl;
          if (testPool) {
            await testPool.end().catch(() => {
            });
          }
          testPool = mysql.createPool(poolConfig);
          conn = await testPool.getConnection();
        } else {
          throw err;
        }
      }
      const [versionRows] = await conn.query("SELECT VERSION() as version");
      const version = versionRows[0]?.version || "unknown";
      conn.release();
      return {
        success: true,
        message: `Connected to MySQL ${version}`,
        serverInfo: { version }
      };
    } catch (err) {
      return {
        success: false,
        message: err instanceof Error ? err.message : String(err)
      };
    } finally {
      if (testPool) {
        await testPool.end().catch(() => {
        });
      }
    }
  }
  async query(sql, params) {
    this.ensureConnected();
    const start = performance.now();
    const conn = await this.pool.getConnection();
    try {
      if (this.currentDb) {
        await conn.query(`USE ${this.escapeIdentifier(this.currentDb)}`);
      }
      this.activeThreadId = conn.threadId;
      const [rows, fields] = await conn.query(sql, params);
      const executionTime = Math.round(performance.now() - start);
      if (!Array.isArray(rows)) {
        const result = rows;
        const queryRes2 = {
          columns: [],
          rows: [],
          affectedRows: result.affectedRows || 0,
          executionTime,
          truncated: false,
          messages: [result.info || ""].filter(Boolean)
        };
        Logger.getInstance().logSQL(sql, executionTime);
        return queryRes2;
      }
      const columns = fields.map((f) => ({
        name: f.name,
        type: this.fieldTypeToString(f.type),
        normalizedType: this.normalizeType(f.type, f.flags),
        nullable: !(f.flags & 1),
        // NOT_NULL_FLAG
        isPrimaryKey: !!(f.flags & 2),
        // PRI_KEY_FLAG
        isAutoIncrement: !!(f.flags & 512),
        // AUTO_INCREMENT_FLAG
        defaultValue: null,
        // NOTE: f.length is a byte budget, not the declared length, so it is
        // deliberately not used here. The declared type is resolved from
        // information_schema when the source table is known.
        rawType: this.fieldTypeToString(f.type),
        table: f.table,
        schema: f.db
      }));
      const dataRows = rows.map(
        (row) => columns.map((col) => row[col.name])
      );
      const queryRes = {
        columns,
        rows: dataRows,
        affectedRows: 0,
        executionTime,
        truncated: false,
        messages: []
      };
      Logger.getInstance().logSQL(sql, executionTime);
      return queryRes;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      Logger.getInstance().logSQL(sql, void 0, errMsg);
      throw err;
    } finally {
      this.activeThreadId = void 0;
      conn.release();
    }
  }
  /** Cancel the running statement with KILL QUERY on a second connection. */
  async cancelQuery() {
    const threadId = this.activeThreadId;
    if (!this.pool || !threadId) {
      return;
    }
    try {
      await this.pool.query(`KILL QUERY ${Number(threadId)}`);
    } catch {
    }
  }
  async getDatabases() {
    this.ensureConnected();
    const result = await this.query("SHOW DATABASES");
    return result.rows.map((row) => ({
      name: row[0]
    }));
  }
  async getSchemas() {
    return [];
  }
  /**
   * Fast, stats-free table listing (`SHOW FULL TABLES`). On MySQL-compatible
   * distributed databases (e.g. OceanBase) information_schema.TABLES can take
   * many seconds because it aggregates internal statistics; this query returns
   * in milliseconds so UIs can render the list immediately and hydrate the
   * stats afterwards via getTables().
   *
   * `FULL` is what makes views discoverable up front: it adds a
   * `Tables_in_<db>` / `Table_type` pair (BASE TABLE | VIEW), so a view lands in
   * its own group instead of sitting under "Tables" until the stats query
   * corrects its type.
   */
  async getTableNames(schema) {
    this.ensureConnected();
    const db = schema || this.currentDb;
    if (!db) {
      return [];
    }
    const result = await this.query(`SHOW FULL TABLES FROM ${this.escapeIdentifier(db)}`);
    return result.rows.map((row) => ({
      name: row[0],
      type: String(row[1] ?? "").toUpperCase() === "VIEW" ? "view" : "table"
    }));
  }
  async getTables(schema) {
    this.ensureConnected();
    const db = schema || this.currentDb;
    if (!db) {
      return [];
    }
    const result = await this.query(`
      SELECT
        TABLE_NAME as name,
        TABLE_TYPE as type,
        ENGINE as engine,
        TABLE_ROWS as row_count,
        DATA_LENGTH as data_size,
        TABLE_COMMENT as comment
      FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ?
      ORDER BY TABLE_NAME
    `, [db]);
    return result.rows.map((row) => ({
      name: row[0],
      schema: db,
      type: row[1] === "VIEW" ? "view" : "table",
      engine: row[2],
      rowCount: row[3],
      dataSize: row[4],
      comment: row[5]
    }));
  }
  async getColumns(table, schema) {
    this.ensureConnected();
    const db = schema || this.currentDb;
    const result = await this.query(`
      SELECT
        COLUMN_NAME,
        COLUMN_TYPE,
        DATA_TYPE,
        IS_NULLABLE,
        COLUMN_DEFAULT,
        COLUMN_KEY,
        EXTRA,
        CHARACTER_MAXIMUM_LENGTH,
        NUMERIC_PRECISION,
        NUMERIC_SCALE,
        COLUMN_COMMENT,
        ORDINAL_POSITION
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
      ORDER BY ORDINAL_POSITION
    `, [db, table]);
    return result.rows.map((row) => ({
      name: row[0],
      type: row[1],
      normalizedType: this.normalizeDataType(row[2]),
      nullable: row[3] === "YES",
      defaultValue: row[4],
      isPrimaryKey: row[5] === "PRI",
      isAutoIncrement: (row[6] || "").includes("auto_increment"),
      isUnique: row[5] === "UNI",
      maxLength: row[7],
      precision: row[8],
      scale: row[9],
      comment: row[10],
      ordinalPosition: row[11]
    }));
  }
  async getIndexes(table, schema) {
    this.ensureConnected();
    const db = schema || this.currentDb;
    const result = await this.query(`
      SELECT
        INDEX_NAME,
        GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) as columns,
        NON_UNIQUE,
        INDEX_TYPE,
        INDEX_COMMENT
      FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
      GROUP BY INDEX_NAME, NON_UNIQUE, INDEX_TYPE, INDEX_COMMENT
      ORDER BY INDEX_NAME
    `, [db, table]);
    return result.rows.map((row) => ({
      name: row[0],
      columns: row[1].split(","),
      unique: row[2] === 0,
      type: row[3],
      comment: row[4]
    }));
  }
  async getForeignKeys(table, schema) {
    this.ensureConnected();
    const db = schema || this.currentDb;
    const result = await this.query(`
      SELECT
        kcu.CONSTRAINT_NAME,
        GROUP_CONCAT(kcu.COLUMN_NAME ORDER BY kcu.ORDINAL_POSITION) as columns,
        kcu.REFERENCED_TABLE_NAME,
        kcu.REFERENCED_TABLE_SCHEMA,
        GROUP_CONCAT(kcu.REFERENCED_COLUMN_NAME ORDER BY kcu.ORDINAL_POSITION) as ref_columns,
        rc.DELETE_RULE,
        rc.UPDATE_RULE
      FROM information_schema.KEY_COLUMN_USAGE kcu
      JOIN information_schema.REFERENTIAL_CONSTRAINTS rc
        ON kcu.CONSTRAINT_NAME = rc.CONSTRAINT_NAME
        AND kcu.TABLE_SCHEMA = rc.CONSTRAINT_SCHEMA
      WHERE kcu.TABLE_SCHEMA = ? AND kcu.TABLE_NAME = ?
        AND kcu.REFERENCED_TABLE_NAME IS NOT NULL
      GROUP BY kcu.CONSTRAINT_NAME, kcu.REFERENCED_TABLE_NAME,
               kcu.REFERENCED_TABLE_SCHEMA, rc.DELETE_RULE, rc.UPDATE_RULE
    `, [db, table]);
    return result.rows.map((row) => ({
      name: row[0],
      columns: row[1].split(","),
      referencedTable: row[2],
      referencedSchema: row[3],
      referencedColumns: row[4].split(","),
      onDelete: row[5],
      onUpdate: row[6]
    }));
  }
  async getPrimaryKey(table, schema) {
    this.ensureConnected();
    const db = schema || this.currentDb;
    const result = await this.query(`
      SELECT COLUMN_NAME
      FROM information_schema.KEY_COLUMN_USAGE
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND CONSTRAINT_NAME = 'PRIMARY'
      ORDER BY ORDINAL_POSITION
    `, [db, table]);
    return result.rows.map((row) => row[0]);
  }
  async switchDatabase(database) {
    this.ensureConnected();
    await this.query(`USE ${this.escapeIdentifier(database)}`);
    this.currentDb = database;
  }
  async getServerInfo() {
    this.ensureConnected();
    const result = await this.query("SELECT VERSION() as v, @@max_connections as mc");
    const row = result.rows[0];
    return {
      version: row[0],
      maxConnections: row[1]
    };
  }
  async getCurrentDatabase() {
    if (!this._isConnected) {
      return "";
    }
    const result = await this.query("SELECT DATABASE() as db");
    return result.rows[0]?.[0] || "";
  }
  async getCurrentSchema() {
    return void 0;
  }
  escapeIdentifier(name) {
    return "`" + name.replace(/`/g, "``") + "`";
  }
  escapeValue(value) {
    if (value === null || value === void 0) {
      return "NULL";
    }
    if (typeof value === "number") {
      return String(value);
    }
    if (typeof value === "boolean") {
      return value ? "1" : "0";
    }
    return "'" + String(value).replace(/'/g, "''") + "'";
  }
  // ── Private helpers ──
  buildSSLOptions(config) {
    const ssl = {};
    if (config.ssl.mode === "preferred" || config.ssl.mode === "required") {
      ssl.rejectUnauthorized = false;
    } else if (config.ssl.mode === "verify-ca" || config.ssl.mode === "verify-full") {
      ssl.rejectUnauthorized = true;
    }
    if (config.ssl.caPath) {
      ssl.ca = config.ssl.caPath;
    }
    if (config.ssl.certPath) {
      ssl.cert = config.ssl.certPath;
    }
    if (config.ssl.keyPath) {
      ssl.key = config.ssl.keyPath;
    }
    return ssl;
  }
  fieldTypeToString(type) {
    const map = {
      0: "DECIMAL",
      1: "TINYINT",
      2: "SMALLINT",
      3: "INT",
      4: "FLOAT",
      5: "DOUBLE",
      6: "NULL",
      7: "TIMESTAMP",
      8: "BIGINT",
      9: "MEDIUMINT",
      10: "DATE",
      11: "TIME",
      12: "DATETIME",
      13: "YEAR",
      14: "NEWDATE",
      15: "VARCHAR",
      16: "BIT",
      245: "JSON",
      246: "NEWDECIMAL",
      247: "ENUM",
      248: "SET",
      249: "TINY_BLOB",
      250: "MEDIUM_BLOB",
      251: "LONG_BLOB",
      252: "BLOB",
      253: "VAR_STRING",
      254: "STRING",
      255: "GEOMETRY"
    };
    return map[type ?? -1] || "UNKNOWN";
  }
  normalizeType(type, flags) {
    if (flags && flags & 512) {
    }
    switch (type) {
      case 1:
      case 2:
      case 3:
      case 8:
      case 9:
      case 13:
        return "integer" /* Integer */;
      case 0:
      case 246:
        return "decimal" /* Decimal */;
      case 4:
      case 5:
        return "float" /* Float */;
      case 10:
      case 14:
        return "date" /* Date */;
      case 7:
      case 12:
        return "datetime" /* DateTime */;
      case 11:
        return "time" /* Time */;
      case 16:
        return "integer" /* Integer */;
      case 245:
        return "json" /* JSON */;
      case 247:
        return "enum" /* Enum */;
      case 249:
      case 250:
      case 251:
      case 252:
        return "binary" /* Binary */;
      case 15:
      case 253:
      case 254:
        return "string" /* String */;
      default:
        return "unknown" /* Unknown */;
    }
  }
  normalizeDataType(dataType) {
    const lower = dataType.toLowerCase();
    if (["int", "tinyint", "smallint", "mediumint", "bigint", "year"].includes(lower)) {
      return "integer" /* Integer */;
    }
    if (["decimal", "numeric"].includes(lower)) {
      return "decimal" /* Decimal */;
    }
    if (["float", "double", "real"].includes(lower)) {
      return "float" /* Float */;
    }
    if (["date"].includes(lower)) {
      return "date" /* Date */;
    }
    if (["datetime", "timestamp"].includes(lower)) {
      return "datetime" /* DateTime */;
    }
    if (["time"].includes(lower)) {
      return "time" /* Time */;
    }
    if (["json"].includes(lower)) {
      return "json" /* JSON */;
    }
    if (["enum"].includes(lower)) {
      return "enum" /* Enum */;
    }
    if (["binary", "varbinary", "blob", "tinyblob", "mediumblob", "longblob"].includes(lower)) {
      return "binary" /* Binary */;
    }
    if (["char", "varchar", "text", "tinytext", "mediumtext", "longtext"].includes(lower)) {
      return "string" /* String */;
    }
    if (["bit", "boolean", "bool"].includes(lower)) {
      return "boolean" /* Boolean */;
    }
    return "unknown" /* Unknown */;
  }
};

// daemon/src/core/drivers/PostgreSQLDriver.ts
import { Client, Pool, types } from "pg";
types.setTypeParser(1082, (val) => val);
types.setTypeParser(1114, (val) => val);
types.setTypeParser(1184, (val) => val);
types.setTypeParser(1083, (val) => val);
types.setTypeParser(1266, (val) => val);
types.setTypeParser(20, (val) => val);
var PostgreSQLDriver = class extends BaseDriver {
  driverType = "postgresql";
  pool = null;
  currentDb = "";
  currentSchema = "public";
  /** Client running the active query, so cancelQuery() can target its pid. */
  activeClient = null;
  async connect(config) {
    const poolConfig = {
      host: config.host,
      port: config.port,
      user: config.username,
      password: config.password,
      database: config.database || "postgres",
      max: 5,
      idleTimeoutMillis: 6e4,
      connectionTimeoutMillis: 1e4,
      ssl: this.buildSSLConfig(config)
    };
    try {
      this.pool = new Pool(poolConfig);
      const client = await this.pool.connect();
      client.release();
    } catch (err) {
      if (config.ssl.mode === "preferred" && err instanceof Error && (err.message.includes("does not support SSL") || err.message.includes("secure connection"))) {
        Logger.getInstance().logInfo("PostgreSQL server does not support secure connection. Falling back to unencrypted connection.");
        delete poolConfig.ssl;
        if (this.pool) {
          await this.pool.end().catch(() => {
          });
        }
        this.pool = new Pool(poolConfig);
        const client = await this.pool.connect();
        client.release();
      } else {
        throw err;
      }
    }
    this.currentDb = config.database || "postgres";
    this._config = config;
    this._isConnected = true;
  }
  async disconnect() {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
    this._isConnected = false;
    this._config = null;
  }
  async testConnection(config) {
    let client = null;
    try {
      try {
        client = new Client({
          host: config.host,
          port: config.port,
          user: config.username,
          password: config.password,
          database: config.database || "postgres",
          connectionTimeoutMillis: 1e4,
          ssl: this.buildSSLConfig(config)
        });
        await client.connect();
      } catch (err) {
        if (config.ssl.mode === "preferred" && err instanceof Error && (err.message.includes("does not support SSL") || err.message.includes("secure connection"))) {
          Logger.getInstance().logInfo("PostgreSQL server does not support secure connection during test. Falling back to unencrypted connection.");
          if (client) {
            await client.end().catch(() => {
            });
          }
          client = new Client({
            host: config.host,
            port: config.port,
            user: config.username,
            password: config.password,
            database: config.database || "postgres",
            connectionTimeoutMillis: 1e4,
            ssl: false
          });
          await client.connect();
        } else {
          throw err;
        }
      }
      const res = await client.query("SELECT version()");
      const version = res.rows[0]?.version || "unknown";
      return {
        success: true,
        message: `Connected: ${version}`,
        serverInfo: { version }
      };
    } catch (err) {
      return {
        success: false,
        message: err instanceof Error ? err.message : String(err)
      };
    } finally {
      if (client) {
        await client.end().catch(() => {
        });
      }
    }
  }
  async query(sql, params) {
    this.ensureConnected();
    const start = performance.now();
    const client = await this.pool.connect();
    this.activeClient = client;
    try {
      const result = await client.query(sql, params);
      const executionTime = Math.round(performance.now() - start);
      if (!result.fields || result.fields.length === 0) {
        const queryRes2 = {
          columns: [],
          rows: [],
          affectedRows: result.rowCount || 0,
          executionTime,
          truncated: false,
          messages: result.command ? [`${result.command}: ${result.rowCount} rows`] : []
        };
        Logger.getInstance().logSQL(sql, executionTime);
        return queryRes2;
      }
      const columns = result.fields.map((f) => ({
        name: f.name,
        type: this.oidToType(f.dataTypeID),
        normalizedType: this.normalizeOid(f.dataTypeID),
        nullable: true,
        isPrimaryKey: false,
        isAutoIncrement: false,
        defaultValue: null,
        rawType: this.oidToType(f.dataTypeID),
        // table holds the pg_class OID; columnId holds pg_attribute.attnum.
        // Both are resolved to a real declared type on demand.
        table: f.tableID ? String(f.tableID) : void 0,
        columnId: f.columnID
      }));
      const dataRows = result.rows.map(
        (row) => columns.map((col) => row[col.name])
      );
      const queryRes = {
        columns,
        rows: dataRows,
        affectedRows: 0,
        executionTime,
        truncated: false,
        messages: []
      };
      Logger.getInstance().logSQL(sql, executionTime);
      return queryRes;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      Logger.getInstance().logSQL(sql, void 0, errMsg);
      throw err;
    } finally {
      this.activeClient = null;
      client.release();
    }
  }
  /**
   * Cancel the running query through `pg_cancel_backend` on a second
   * connection (PostgreSQL has no out-of-band cancel in the pg driver).
   */
  async cancelQuery() {
    const client = this.activeClient;
    if (!client || !this.pool) {
      return;
    }
    try {
      const pid = client.processID;
      if (pid) {
        await this.pool.query("SELECT pg_cancel_backend($1)", [pid]);
      }
    } catch {
    }
  }
  async getDatabases() {
    this.ensureConnected();
    const result = await this.query(`
      SELECT datname, pg_database_size(datname) as size, pg_encoding_to_char(encoding) as encoding
      FROM pg_database
      WHERE datistemplate = false
      ORDER BY datname
    `);
    return result.rows.map((row) => ({
      name: row[0],
      size: row[1],
      encoding: row[2]
    }));
  }
  async getSchemas() {
    this.ensureConnected();
    const result = await this.query(`
      SELECT schema_name
      FROM information_schema.schemata
      WHERE schema_name NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
      ORDER BY schema_name
    `);
    return result.rows.map((row) => ({
      name: row[0],
      isDefault: row[0] === "public"
    }));
  }
  async getTables(schema) {
    this.ensureConnected();
    const s = schema || this.currentSchema;
    const result = await this.query(`
      SELECT
        t.table_name,
        t.table_type,
        COALESCE(pg_stat.n_live_tup, 0) as row_count,
        pg_total_relation_size(quote_ident(t.table_schema) || '.' || quote_ident(t.table_name))::bigint as data_size,
        obj_description((quote_ident(t.table_schema) || '.' || quote_ident(t.table_name))::regclass, 'pg_class') as comment
      FROM information_schema.tables t
      LEFT JOIN pg_stat_user_tables pg_stat
        ON pg_stat.schemaname = t.table_schema AND pg_stat.relname = t.table_name
      WHERE t.table_schema = $1
      ORDER BY t.table_name
    `, [s]);
    return result.rows.map((row) => ({
      name: row[0],
      schema: s,
      type: this.mapTableType(row[1]),
      rowCount: row[2],
      dataSize: row[3],
      comment: row[4]
    }));
  }
  async getColumns(table, schema) {
    this.ensureConnected();
    const s = schema || this.currentSchema;
    const result = await this.query(`
      SELECT
        c.column_name,
        c.data_type,
        c.udt_name,
        c.is_nullable,
        c.column_default,
        c.character_maximum_length,
        c.numeric_precision,
        c.numeric_scale,
        c.ordinal_position,
        col_description((quote_ident($1) || '.' || quote_ident($2))::regclass, c.ordinal_position) as comment,
        CASE WHEN pk.column_name IS NOT NULL THEN true ELSE false END as is_pk,
        CASE WHEN c.column_default LIKE 'nextval%' THEN true ELSE false END as is_serial
      FROM information_schema.columns c
      LEFT JOIN (
        SELECT ku.column_name
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage ku
          ON tc.constraint_name = ku.constraint_name AND tc.table_schema = ku.table_schema
        WHERE tc.table_schema = $1 AND tc.table_name = $2 AND tc.constraint_type = 'PRIMARY KEY'
      ) pk ON pk.column_name = c.column_name
      WHERE c.table_schema = $1 AND c.table_name = $2
      ORDER BY c.ordinal_position
    `, [s, table]);
    return result.rows.map((row) => {
      const dataType = row[1];
      const udtName = row[2];
      return {
        name: row[0],
        type: dataType === "USER-DEFINED" ? udtName : dataType,
        normalizedType: this.normalizeDataType(dataType, udtName),
        nullable: row[3] === "YES",
        defaultValue: row[4],
        isPrimaryKey: row[10],
        isAutoIncrement: row[11],
        isUnique: false,
        maxLength: row[5],
        precision: row[6],
        scale: row[7],
        comment: row[9],
        ordinalPosition: row[8]
      };
    });
  }
  async getIndexes(table, schema) {
    this.ensureConnected();
    const s = schema || this.currentSchema;
    const result = await this.query(`
      SELECT
        i.relname as index_name,
        array_to_string(array_agg(a.attname ORDER BY k.ordinality), ',') as columns,
        ix.indisunique as is_unique,
        am.amname as index_type,
        obj_description(i.oid) as comment
      FROM pg_index ix
      JOIN pg_class i ON i.oid = ix.indexrelid
      JOIN pg_class t ON t.oid = ix.indrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      JOIN pg_am am ON am.oid = i.relam
      CROSS JOIN LATERAL unnest(ix.indkey) WITH ORDINALITY AS k(attnum, ordinality)
      JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
      WHERE n.nspname = $1 AND t.relname = $2
      GROUP BY i.relname, ix.indisunique, am.amname, i.oid
      ORDER BY i.relname
    `, [s, table]);
    return result.rows.map((row) => ({
      name: row[0],
      columns: row[1].split(","),
      unique: row[2],
      type: row[3],
      comment: row[4]
    }));
  }
  async getForeignKeys(table, schema) {
    this.ensureConnected();
    const s = schema || this.currentSchema;
    const result = await this.query(`
      SELECT
        tc.constraint_name,
        string_agg(kcu.column_name, ',' ORDER BY kcu.ordinal_position) as columns,
        ccu.table_name as ref_table,
        ccu.table_schema as ref_schema,
        string_agg(ccu.column_name, ',' ORDER BY kcu.ordinal_position) as ref_columns,
        rc.delete_rule,
        rc.update_rule
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu
        ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
      JOIN information_schema.constraint_column_usage ccu
        ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
      JOIN information_schema.referential_constraints rc
        ON rc.constraint_name = tc.constraint_name AND rc.constraint_schema = tc.table_schema
      WHERE tc.table_schema = $1 AND tc.table_name = $2 AND tc.constraint_type = 'FOREIGN KEY'
      GROUP BY tc.constraint_name, ccu.table_name, ccu.table_schema, rc.delete_rule, rc.update_rule
    `, [s, table]);
    return result.rows.map((row) => ({
      name: row[0],
      columns: row[1].split(","),
      referencedTable: row[2],
      referencedSchema: row[3],
      referencedColumns: row[4].split(","),
      onDelete: row[5],
      onUpdate: row[6]
    }));
  }
  async getPrimaryKey(table, schema) {
    this.ensureConnected();
    const s = schema || this.currentSchema;
    const result = await this.query(`
      SELECT ku.column_name
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage ku
        ON tc.constraint_name = ku.constraint_name AND tc.table_schema = ku.table_schema
      WHERE tc.table_schema = $1 AND tc.table_name = $2 AND tc.constraint_type = 'PRIMARY KEY'
      ORDER BY ku.ordinal_position
    `, [s, table]);
    return result.rows.map((row) => row[0]);
  }
  async switchDatabase(database) {
    if (!this._config) {
      throw new Error("No connection config");
    }
    await this.disconnect();
    await this.connect({ ...this._config, database });
    this.currentDb = database;
  }
  async getServerInfo() {
    this.ensureConnected();
    const result = await this.query(`
      SELECT version(),
             current_setting('max_connections')::int,
             (SELECT count(*) FROM pg_stat_activity)::int as current_connections
    `);
    const row = result.rows[0];
    return {
      version: row[0],
      maxConnections: row[1],
      currentConnections: row[2]
    };
  }
  async getCurrentDatabase() {
    if (!this._isConnected) {
      return "";
    }
    const result = await this.query("SELECT current_database()");
    return result.rows[0]?.[0] || "";
  }
  async getCurrentSchema() {
    if (!this._isConnected) {
      return void 0;
    }
    const result = await this.query("SELECT current_schema()");
    return result.rows[0]?.[0] || "public";
  }
  escapeIdentifier(name) {
    return '"' + name.replace(/"/g, '""') + '"';
  }
  escapeValue(value) {
    if (value === null || value === void 0) {
      return "NULL";
    }
    if (typeof value === "number") {
      return String(value);
    }
    if (typeof value === "boolean") {
      return value ? "TRUE" : "FALSE";
    }
    return "'" + String(value).replace(/'/g, "''") + "'";
  }
  // ── Private helpers ──
  buildSSLConfig(config) {
    switch (config.ssl.mode) {
      case "disabled":
        return false;
      case "preferred":
        return { rejectUnauthorized: false };
      case "required":
        return { rejectUnauthorized: false };
      case "verify-ca":
        return { rejectUnauthorized: true, ca: config.ssl.caPath };
      case "verify-full":
        return { rejectUnauthorized: true, ca: config.ssl.caPath, cert: config.ssl.certPath, key: config.ssl.keyPath };
      default:
        return void 0;
    }
  }
  mapTableType(pgType) {
    switch (pgType) {
      case "VIEW":
        return "view";
      case "FOREIGN TABLE":
        return "foreignTable";
      default:
        return "table";
    }
  }
  oidToType(oid) {
    const map = {
      16: "bool",
      20: "int8",
      21: "int2",
      23: "int4",
      25: "text",
      26: "oid",
      700: "float4",
      701: "float8",
      1042: "bpchar",
      1043: "varchar",
      1082: "date",
      1083: "time",
      1114: "timestamp",
      1184: "timestamptz",
      1266: "timetz",
      1700: "numeric",
      2950: "uuid",
      3802: "jsonb",
      114: "json",
      17: "bytea",
      1015: "varchar[]",
      1009: "text[]",
      1007: "int4[]"
    };
    return map[oid] || `oid:${oid}`;
  }
  normalizeOid(oid) {
    switch (oid) {
      case 16:
        return "boolean" /* Boolean */;
      case 20:
      case 21:
      case 23:
      case 26:
        return "integer" /* Integer */;
      case 700:
      case 701:
        return "float" /* Float */;
      case 1700:
        return "decimal" /* Decimal */;
      case 25:
      case 1042:
      case 1043:
        return "string" /* String */;
      case 1082:
        return "date" /* Date */;
      case 1114:
      case 1184:
        return "datetime" /* DateTime */;
      case 1083:
      case 1266:
        return "time" /* Time */;
      case 2950:
        return "uuid" /* UUID */;
      case 114:
      case 3802:
        return "json" /* JSON */;
      case 17:
        return "binary" /* Binary */;
      default:
        return "unknown" /* Unknown */;
    }
  }
  normalizeDataType(dataType, udtName) {
    const dt = dataType.toLowerCase();
    if (["integer", "smallint", "bigint", "serial", "bigserial", "smallserial"].includes(dt)) {
      return "integer" /* Integer */;
    }
    if (["numeric", "decimal", "money"].includes(dt)) {
      return "decimal" /* Decimal */;
    }
    if (["real", "double precision"].includes(dt)) {
      return "float" /* Float */;
    }
    if (dt === "boolean") {
      return "boolean" /* Boolean */;
    }
    if (["character varying", "character", "text"].includes(dt)) {
      return "string" /* String */;
    }
    if (dt === "date") {
      return "date" /* Date */;
    }
    if (dt.includes("timestamp")) {
      return "datetime" /* DateTime */;
    }
    if (dt.includes("time")) {
      return "time" /* Time */;
    }
    if (dt === "uuid") {
      return "uuid" /* UUID */;
    }
    if (["json", "jsonb"].includes(dt)) {
      return "json" /* JSON */;
    }
    if (dt === "bytea") {
      return "binary" /* Binary */;
    }
    if (dt === "ARRAY") {
      return "array" /* Array */;
    }
    if (dt === "USER-DEFINED" && udtName === "geometry") {
      return "unknown" /* Unknown */;
    }
    return "unknown" /* Unknown */;
  }
};

// daemon/src/core/drivers/SQLiteDriver.ts
import * as path from "path";
var SQLiteDriver = class extends BaseDriver {
  driverType = "sqlite";
  db = null;
  filePath = "";
  SQL = null;
  async connect(config) {
    const filePath = config.filepath || config.database || "";
    if (!filePath) {
      throw new Error("SQLite file path is required");
    }
    const initSqlJs = await this.loadSqlJs();
    this.SQL = initSqlJs;
    const fs4 = await import("fs");
    if (fs4.existsSync(filePath)) {
      const fileBuffer = fs4.readFileSync(filePath);
      this.db = new this.SQL.Database(fileBuffer);
    } else {
      this.db = new this.SQL.Database();
    }
    this.db.run("PRAGMA journal_mode=WAL");
    this.db.run("PRAGMA foreign_keys=ON");
    this.filePath = filePath;
    this._config = config;
    this._isConnected = true;
  }
  async disconnect() {
    if (this.db) {
      await this.saveToFile();
      this.db.close();
      this.db = null;
    }
    this._isConnected = false;
    this._config = null;
  }
  async testConnection(config) {
    try {
      const filePath = config.filepath || config.database || "";
      if (!filePath) {
        return { success: false, message: "File path is required" };
      }
      const fs4 = await import("fs");
      if (!fs4.existsSync(filePath)) {
        return {
          success: true,
          message: "File does not exist yet. A new database will be created.",
          serverInfo: { version: "SQLite (new)" }
        };
      }
      const initSqlJs = await this.loadSqlJs();
      const fileBuffer = fs4.readFileSync(filePath);
      const testDb = new initSqlJs.Database(fileBuffer);
      const result = testDb.exec("SELECT sqlite_version()");
      const version = result[0]?.values[0]?.[0] || "unknown";
      testDb.close();
      return {
        success: true,
        message: `Connected to SQLite ${version}`,
        serverInfo: { version: `SQLite ${version}` }
      };
    } catch (err) {
      return {
        success: false,
        message: err instanceof Error ? err.message : String(err)
      };
    }
  }
  async query(sql, params) {
    this.ensureConnected();
    const start = performance.now();
    try {
      const trimmed = sql.trim().toUpperCase();
      const isSelect = trimmed.startsWith("SELECT") || trimmed.startsWith("PRAGMA") || trimmed.startsWith("EXPLAIN") || trimmed.startsWith("WITH");
      if (isSelect) {
        const results = this.db.exec(sql, params);
        const executionTime = Math.round(performance.now() - start);
        if (results.length === 0) {
          const queryRes2 = {
            columns: [],
            rows: [],
            affectedRows: 0,
            executionTime,
            truncated: false,
            messages: []
          };
          Logger.getInstance().logSQL(sql, executionTime);
          return queryRes2;
        }
        const result = results[0];
        const columns = result.columns.map((name) => ({
          name,
          type: "TEXT",
          // SQLite is dynamically typed
          normalizedType: "string" /* String */,
          nullable: true,
          isPrimaryKey: false,
          isAutoIncrement: false,
          defaultValue: null,
          rawType: "TEXT"
        }));
        const queryRes = {
          columns,
          rows: result.values,
          affectedRows: 0,
          executionTime,
          truncated: false,
          messages: []
        };
        Logger.getInstance().logSQL(sql, executionTime);
        return queryRes;
      } else {
        this.db.run(sql, params);
        const affectedRows = this.db.getRowsModified();
        const executionTime = Math.round(performance.now() - start);
        await this.saveToFile();
        const queryRes = {
          columns: [],
          rows: [],
          affectedRows,
          executionTime,
          truncated: false,
          messages: [`${affectedRows} rows affected`]
        };
        Logger.getInstance().logSQL(sql, executionTime);
        return queryRes;
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      Logger.getInstance().logSQL(sql, void 0, errMsg);
      throw new Error(`SQLite error: ${errMsg}`);
    }
  }
  /**
   * sql.js runs synchronously in-process, so a statement cannot be
   * interrupted mid-flight — cancellation is a no-op by design.
   */
  async cancelQuery() {
  }
  async getDatabases() {
    return [{ name: path.basename(this.filePath) }];
  }
  async getSchemas() {
    return [{ name: "main", isDefault: true }];
  }
  async getTables(schema) {
    this.ensureConnected();
    const result = await this.query(`
      SELECT name, type
      FROM sqlite_master
      WHERE type IN ('table', 'view')
        AND name NOT LIKE 'sqlite_%'
      ORDER BY name
    `);
    return result.rows.map((row) => ({
      name: row[0],
      schema: schema || "main",
      type: row[1] === "view" ? "view" : "table"
    }));
  }
  async getColumns(table) {
    this.ensureConnected();
    const result = await this.query(`PRAGMA table_info(${this.escapeIdentifier(table)})`);
    return result.rows.map((row) => ({
      name: row[1],
      type: row[2],
      normalizedType: this.normalizeSQLiteType(row[2]),
      nullable: !row[3],
      defaultValue: row[4],
      isPrimaryKey: !!row[5],
      isAutoIncrement: false,
      // Need to check separately
      isUnique: false,
      ordinalPosition: row[0] + 1
    }));
  }
  async getIndexes(table) {
    this.ensureConnected();
    const result = await this.query(`PRAGMA index_list(${this.escapeIdentifier(table)})`);
    const indexes = [];
    for (const row of result.rows) {
      const indexName = row[1];
      const colResult = await this.query(`PRAGMA index_info(${this.escapeIdentifier(indexName)})`);
      indexes.push({
        name: indexName,
        columns: colResult.rows.map((r) => r[2]),
        unique: !!row[2],
        type: "BTREE"
      });
    }
    return indexes;
  }
  async getForeignKeys(table) {
    this.ensureConnected();
    const result = await this.query(`PRAGMA foreign_key_list(${this.escapeIdentifier(table)})`);
    const fkMap = /* @__PURE__ */ new Map();
    for (const row of result.rows) {
      const id = row[0];
      if (!fkMap.has(id)) {
        fkMap.set(id, {
          name: `fk_${table}_${id}`,
          columns: [],
          referencedTable: row[2],
          referencedColumns: [],
          onUpdate: row[5],
          onDelete: row[6]
        });
      }
      const fk = fkMap.get(id);
      fk.columns.push(row[3]);
      fk.referencedColumns.push(row[4]);
    }
    return Array.from(fkMap.values());
  }
  async getPrimaryKey(table) {
    const columns = await this.getColumns(table);
    return columns.filter((c) => c.isPrimaryKey).map((c) => c.name);
  }
  async switchDatabase() {
    throw new Error("SQLite does not support database switching");
  }
  async getServerInfo() {
    this.ensureConnected();
    const result = await this.query("SELECT sqlite_version()");
    return {
      version: `SQLite ${result.rows[0]?.[0] || "unknown"}`
    };
  }
  async getCurrentDatabase() {
    return path.basename(this.filePath);
  }
  async getCurrentSchema() {
    return "main";
  }
  escapeIdentifier(name) {
    return '"' + name.replace(/"/g, '""') + '"';
  }
  escapeValue(value) {
    if (value === null || value === void 0) {
      return "NULL";
    }
    if (typeof value === "number") {
      return String(value);
    }
    if (typeof value === "boolean") {
      return value ? "1" : "0";
    }
    return "'" + String(value).replace(/'/g, "''") + "'";
  }
  // ── Private helpers ──
  async loadSqlJs() {
    const initSqlJs = __require("sql.js");
    return await initSqlJs({
      locateFile: (file) => __require.resolve(`sql.js/dist/${file}`)
    });
  }
  async saveToFile() {
    if (!this.db || !this.filePath) {
      return;
    }
    try {
      const fs4 = await import("fs");
      const data = this.db.export();
      const buffer = Buffer.from(data);
      fs4.writeFileSync(this.filePath, buffer);
    } catch (err) {
      console.error("Failed to save SQLite database:", err);
    }
  }
  normalizeSQLiteType(type) {
    const upper = type.toUpperCase();
    if (upper.includes("INT")) {
      return "integer" /* Integer */;
    }
    if (upper.includes("REAL") || upper.includes("FLOAT") || upper.includes("DOUBLE")) {
      return "float" /* Float */;
    }
    if (upper.includes("DECIMAL") || upper.includes("NUMERIC")) {
      return "decimal" /* Decimal */;
    }
    if (upper.includes("BOOL")) {
      return "boolean" /* Boolean */;
    }
    if (upper.includes("DATE") && !upper.includes("DATETIME")) {
      return "date" /* Date */;
    }
    if (upper.includes("DATETIME") || upper.includes("TIMESTAMP")) {
      return "datetime" /* DateTime */;
    }
    if (upper.includes("TIME")) {
      return "time" /* Time */;
    }
    if (upper.includes("BLOB")) {
      return "binary" /* Binary */;
    }
    if (upper.includes("JSON")) {
      return "json" /* JSON */;
    }
    if (upper.includes("TEXT") || upper.includes("CHAR") || upper.includes("CLOB") || upper.includes("VARCHAR")) {
      return "string" /* String */;
    }
    return "unknown" /* Unknown */;
  }
};

// daemon/src/core/drivers/ClickHouseDriver.ts
import { createClient } from "@clickhouse/client";

// daemon/src/core/utils/settings.ts
function driverSetting(name, fallback) {
  try {
    const vscode = __require("vscode");
    const value = vscode.workspace?.getConfiguration?.("sqlens")?.get?.(name);
    return coerceSetting(value, fallback);
  } catch {
    return fallback;
  }
}
function coerceSetting(value, fallback) {
  if (value === void 0 || value === null) {
    return fallback;
  }
  if (Array.isArray(fallback)) {
    return Array.isArray(value) ? value : fallback;
  }
  const expected = typeof fallback;
  if (expected === "number" || expected === "boolean" || expected === "string") {
    return typeof value === expected ? value : fallback;
  }
  return value;
}
function driverSettingOrOption(name, optionValue, fallback) {
  if (optionValue !== void 0 && optionValue !== null) {
    return optionValue;
  }
  return driverSetting(name, fallback);
}

// daemon/src/core/drivers/ClickHouseDriver.ts
var ClickHouseDriver = class extends BaseDriver {
  driverType = "clickhouse";
  client = null;
  currentDb = "";
  /** Id of the in-flight result-set query, for KILL QUERY cancellation. */
  lastQueryId;
  /** Sorting key per `db.table`, captured by getPrimaryKey for stable paging. */
  sortKeyCache = /* @__PURE__ */ new Map();
  async connect(config) {
    this.client = createClient(this.buildClientConfig(config));
    try {
      await this.client.query({ query: "SELECT 1", format: "JSONEachRow" }).then((r) => r.text());
    } catch (err) {
      await this.client.close().catch(() => {
      });
      this.client = null;
      throw err;
    }
    this.currentDb = config.database || "default";
    this._config = config;
    this._isConnected = true;
  }
  async disconnect() {
    if (this.client) {
      await this.client.close().catch(() => {
      });
      this.client = null;
    }
    this._isConnected = false;
    this._config = null;
  }
  async testConnection(config) {
    let testClient = null;
    try {
      testClient = createClient({ ...this.buildClientConfig(config), request_timeout: 1e4 });
      const result = await testClient.query({
        query: "SELECT version() AS version, uptime() AS uptime",
        format: "JSONEachRow"
      });
      const rows = (await result.text()).split("\n").filter(Boolean).map((line) => JSON.parse(line));
      const version = rows[0]?.version || "unknown";
      return {
        success: true,
        message: `Connected to ClickHouse ${version}`,
        serverInfo: { version, uptime: Number(rows[0]?.uptime) || void 0 }
      };
    } catch (err) {
      return {
        success: false,
        message: err instanceof Error ? err.message : String(err)
      };
    } finally {
      if (testClient) {
        await testClient.close().catch(() => {
        });
      }
    }
  }
  async query(sql, _params) {
    this.ensureConnected();
    const start = performance.now();
    const stmt = sql.trim().replace(/;\s*$/, "");
    try {
      if (RESULT_SET_RE.test(stmt)) {
        const res = await this.runResultSet(stmt);
        res.executionTime = Math.round(performance.now() - start);
        Logger.getInstance().logSQL(sql, res.executionTime);
        return res;
      }
      const command = await this.client.command({ query: stmt });
      const executionTime = Math.round(performance.now() - start);
      const written = Number(command.summary?.written_rows ?? 0) || 0;
      Logger.getInstance().logSQL(sql, executionTime);
      return {
        columns: [],
        rows: [],
        affectedRows: written,
        executionTime,
        truncated: false,
        messages: [`OK. ${written} row(s) affected (mutations are asynchronous in ClickHouse).`]
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      Logger.getInstance().logSQL(sql, void 0, errMsg);
      throw err;
    }
  }
  async cancelQuery() {
    if (!this.client || !this.lastQueryId) {
      return;
    }
    try {
      await this.client.command({ query: `KILL QUERY WHERE query_id = ${this.escapeValue(this.lastQueryId)}` });
    } catch {
    }
  }
  // ── Schema introspection ──
  async getDatabases() {
    this.ensureConnected();
    const res = await this.query("SELECT name FROM system.databases ORDER BY name");
    const names = res.rows.map((row) => row[0]);
    const showSystem = driverSetting("clickhouse.showSystemDatabase", false);
    return names.filter((name) => showSystem || !SYSTEM_DATABASES.has(name.toLowerCase())).map((name) => ({ name }));
  }
  async getSchemas() {
    return [];
  }
  // ── In-grid editing (RowEditCapable) ──
  /**
   * Load one page of a table. ClickHouse pages need an ORDER BY to be stable,
   * so the sorting key is applied when the setting asks for it.
   */
  pageQuery(table, limit, schema, offset = 0) {
    const db = schema || this.currentDb;
    const requireOrder = driverSetting("clickhouse.requireOrderByPagination", true);
    const order = requireOrder ? this.sortKeyClause(table, db) : "";
    return `SELECT * FROM ${this.escapeIdentifier(db)}.${this.escapeIdentifier(table)}${order} LIMIT ${limit} OFFSET ${offset}`;
  }
  /** ` ORDER BY <sorting key>` when the sorting key is known, else ''. */
  sortKeyClause(table, db) {
    const names = this.sortKeyCache.get(`${db}.${table}`) || [];
    return names.length > 0 ? ` ORDER BY ${names.map((n) => this.escapeIdentifier(n)).join(", ")}` : "";
  }
  /**
   * Apply grid changes as ClickHouse mutations (`ALTER TABLE ... UPDATE/DELETE`)
   * plus plain INSERTs. Mutations are asynchronous and cannot be rolled back,
   * so editing is opt-in via `sqlens.clickhouse.allowMutations`.
   */
  async applyRowEdits(table, rows, columns, pkColumns, schema) {
    this.ensureConnected();
    if (!driverSetting("clickhouse.allowMutations", false)) {
      throw new Error('In-grid editing is disabled for ClickHouse. Enable "sqlens.clickhouse.allowMutations" to use mutations (asynchronous, not reversible).');
    }
    const target = `${this.escapeIdentifier(schema || this.currentDb)}.${this.escapeIdentifier(table)}`;
    const pk = pkColumns.length > 0 ? pkColumns : columns;
    const whereFor = (values) => pk.map((col) => {
      const i = columns.indexOf(col);
      const v = values[i];
      return v === null || v === void 0 ? `${this.escapeIdentifier(col)} IS NULL` : `${this.escapeIdentifier(col)} = ${this.escapeValue(v)}`;
    }).join(" AND ");
    let applied = 0;
    for (const row of rows) {
      if (row.status === "modified") {
        const sets = row.changedCols.filter((ci) => !pk.includes(columns[ci])).map((ci) => `${this.escapeIdentifier(columns[ci])} = ${this.escapeValue(row.data[ci])}`).join(", ");
        if (!sets) {
          continue;
        }
        await this.query(`ALTER TABLE ${target} UPDATE ${sets} WHERE ${whereFor(row.original)}`);
        applied++;
      } else if (row.status === "deleted") {
        await this.query(`ALTER TABLE ${target} DELETE WHERE ${whereFor(row.original)}`);
        applied++;
      } else if (row.status === "added") {
        const pairs = columns.map((name, i) => ({ name, value: row.data[i] })).filter((pair) => pair.value !== null && pair.value !== void 0);
        if (pairs.length === 0) {
          continue;
        }
        await this.query(
          `INSERT INTO ${target} (${pairs.map((p) => this.escapeIdentifier(p.name)).join(", ")}) VALUES (${pairs.map((p) => this.escapeValue(p.value)).join(", ")})`
        );
        applied++;
      }
    }
    return applied;
  }
  /**
   * Export a table (or a query) as text in the given ClickHouse FORMAT —
   * `JSONEachRow` (default), `CSV`, `TSV`, etc. (P4 Dump).
   */
  async exportTable(table, format = "JSONEachRow", schema) {
    this.ensureConnected();
    const db = schema || this.currentDb;
    const query = `SELECT * FROM ${this.escapeIdentifier(db)}.${this.escapeIdentifier(table)} FORMAT ${sanitizeFormat(format)}`;
    const { stream } = await this.client.exec({ query });
    let text = "";
    for await (const chunk of stream) {
      text += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    }
    return text;
  }
  /**
   * Fast table/view name listing for progressive tree loading: only names and
   * engines (no row counts / sizes), so the tree renders immediately.
   */
  async getTableNames(schema) {
    this.ensureConnected();
    const db = schema || this.currentDb;
    if (!db) {
      return [];
    }
    const res = await this.query(`
      SELECT name, engine FROM system.tables
      WHERE database = ${this.escapeValue(db)}
      ORDER BY name
    `);
    return res.rows.map((row) => ({
      name: row[0],
      type: isViewEngine(row[1]) ? "view" : "table"
    }));
  }
  async getTables(schema) {
    this.ensureConnected();
    const db = schema || this.currentDb;
    if (!db) {
      return [];
    }
    const res = await this.query(`
      SELECT name, engine, total_rows, total_bytes, comment
      FROM system.tables
      WHERE database = ${this.escapeValue(db)}
      ORDER BY name
    `);
    return res.rows.map((row) => ({
      name: row[0],
      schema: db,
      type: isViewEngine(row[1]) ? "view" : "table",
      engine: row[1],
      rowCount: toNumber(row[2]),
      dataSize: toNumber(row[3]),
      comment: row[4] || void 0
    }));
  }
  async getColumns(table, schema) {
    this.ensureConnected();
    const db = schema || this.currentDb;
    const res = await this.query(`
      SELECT name, type, default_expression, is_in_primary_key, comment, position
      FROM system.columns
      WHERE database = ${this.escapeValue(db)} AND table = ${this.escapeValue(table)}
      ORDER BY position
    `);
    return res.rows.map((row) => {
      const rawType = row[1];
      return {
        name: row[0],
        type: rawType,
        normalizedType: normalizeClickHouseType(rawType),
        nullable: rawType.startsWith("Nullable("),
        defaultValue: row[2] || null,
        isPrimaryKey: Number(row[3]) === 1,
        isAutoIncrement: false,
        isUnique: false,
        comment: row[4] || void 0,
        ordinalPosition: Number(row[5]) || 0
      };
    });
  }
  async getIndexes(table, schema) {
    this.ensureConnected();
    const db = schema || this.currentDb;
    const res = await this.query(`
      SELECT name, expr, type
      FROM system.data_skipping_indices
      WHERE database = ${this.escapeValue(db)} AND table = ${this.escapeValue(table)}
      ORDER BY name
    `);
    return res.rows.map((row) => ({
      name: row[0],
      columns: [row[1] || ""],
      unique: false,
      type: row[2] || "skip_index"
    }));
  }
  async getForeignKeys(_table, _schema) {
    return [];
  }
  async getPrimaryKey(table, schema) {
    this.ensureConnected();
    const db = schema || this.currentDb;
    const res = await this.query(`
      SELECT name
      FROM system.columns
      WHERE database = ${this.escapeValue(db)} AND table = ${this.escapeValue(table)} AND is_in_primary_key = 1
      ORDER BY position
    `);
    const keys = res.rows.map((row) => row[0]);
    if (keys.length > 0) {
      this.sortKeyCache.set(`${db}.${table}`, keys);
    }
    return keys;
  }
  // ── Database operations ──
  async switchDatabase(database) {
    this.ensureConnected();
    if (database === this.currentDb) {
      return;
    }
    this.currentDb = database;
    if (this._config) {
      await this.client?.close().catch(() => {
      });
      this.client = createClient(this.buildClientConfig({ ...this._config, database }));
    }
  }
  async getServerInfo() {
    this.ensureConnected();
    const res = await this.query("SELECT version() AS v, uptime() AS uptime");
    const row = res.rows[0];
    return {
      version: row?.[0] || "unknown",
      uptime: Number(row?.[1]) || void 0
    };
  }
  async getCurrentDatabase() {
    return this.currentDb;
  }
  async getCurrentSchema() {
    return void 0;
  }
  escapeIdentifier(name) {
    if (driverSetting("clickhouse.useBackticks", true)) {
      return "`" + name.replace(/`/g, "``") + "`";
    }
    return '"' + name.replace(/"/g, '""') + '"';
  }
  escapeValue(value) {
    if (value === null || value === void 0) {
      return "NULL";
    }
    if (typeof value === "number") {
      return String(value);
    }
    if (typeof value === "boolean") {
      return value ? "true" : "false";
    }
    return "'" + String(value).replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
  }
  // ── Private helpers ──
  buildClientConfig(config) {
    const tls = config.options?.tls === true;
    return {
      url: `${tls ? "https" : "http"}://${config.host}:${config.port}`,
      username: config.username || "default",
      password: config.password || "",
      database: config.database || void 0,
      request_timeout: 3e4
    };
  }
  /**
   * Run a result-set statement and build the QueryResult from a single
   * JSONCompactEachRowWithNamesAndTypes response: line 1 = column names,
   * line 2 = column types, the rest = data rows (JSON-typed values, so
   * Array/Map/Tuple columns arrive pre-parsed).
   */
  async runResultSet(stmt) {
    const query = stmt.replace(FORMAT_CLAUSE_RE, "");
    const result = await this.client.query({
      query,
      format: "JSONCompactEachRowWithNamesAndTypes"
    });
    this.lastQueryId = result.query_id;
    const text = await result.text();
    const lines = text.split("\n").filter((line) => line.trim() !== "");
    const names = lines.length > 0 ? JSON.parse(lines[0]) : [];
    const types2 = lines.length > 1 ? JSON.parse(lines[1]) : [];
    const dataRows = lines.slice(2).map((line) => JSON.parse(line));
    const columns = names.map((name, i) => {
      const rawType = types2[i] ?? "String";
      return {
        name,
        type: rawType,
        normalizedType: normalizeClickHouseType(rawType),
        nullable: rawType.startsWith("Nullable("),
        isPrimaryKey: false,
        isAutoIncrement: false,
        defaultValue: null,
        rawType
      };
    });
    const maxBytes = driverSetting("clickhouse.stringMaxBytes", 512);
    const stringCols = columns.map((c, i) => ({ c, i })).filter(({ c }) => /^(Nullable\()?(LowCardinality\()?(Fixed)?String/.test(c.rawType)).map(({ i }) => i);
    const cappedRows = stringCols.length === 0 ? dataRows : dataRows.map((row) => {
      const copy = [...row];
      for (const i of stringCols) {
        const v = copy[i];
        if (typeof v === "string" && Buffer.byteLength(v, "utf8") > maxBytes) {
          copy[i] = `${truncateUtf8(v, maxBytes)}\u2026 [truncated]`;
        }
      }
      return copy;
    });
    return {
      columns,
      rows: cappedRows,
      affectedRows: 0,
      executionTime: 0,
      truncated: false,
      messages: []
    };
  }
};
function sanitizeFormat(format) {
  const clean = (format || "JSONEachRow").replace(/[^A-Za-z0-9]/g, "");
  return clean || "JSONEachRow";
}
var SYSTEM_DATABASES = /* @__PURE__ */ new Set(["system", "information_schema", "information_schema_1", "information_schema_2"]);
var RESULT_SET_RE = /^\s*(SELECT|WITH|SHOW|DESCRIBE|DESC|EXPLAIN|EXISTS|CHECK)\b/i;
var FORMAT_CLAUSE_RE = /\bFORMAT\s+\w+\s*$/i;
function isViewEngine(engine) {
  return !!engine && /View$/i.test(engine);
}
function truncateUtf8(value, maxBytes) {
  const buf = Buffer.from(value, "utf8");
  if (buf.length <= maxBytes) {
    return value;
  }
  let end = maxBytes;
  while (end > 0 && (buf[end] & 192) === 128) {
    end--;
  }
  return buf.subarray(0, end).toString("utf8");
}
function toNumber(v) {
  if (v === null || v === void 0) {
    return void 0;
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : void 0;
}
function normalizeClickHouseType(rawType) {
  let type = rawType.trim();
  for (const wrapper of ["Nullable(", "LowCardinality("]) {
    while (type.startsWith(wrapper)) {
      const inner = type.slice(wrapper.length, -1);
      let depth = 1;
      let end = -1;
      for (let i = 0; i < inner.length; i++) {
        if (inner[i] === "(") {
          depth++;
        }
        if (inner[i] === ")") {
          depth--;
          if (depth === 0) {
            end = i;
            break;
          }
        }
      }
      type = end >= 0 ? inner.slice(0, end) : inner;
    }
  }
  const base = type.replace(/\(.*/, "").toLowerCase();
  if (/^(u?int\d*)$/.test(base)) {
    return "integer" /* Integer */;
  }
  if (base === "float" || base === "float32" || base === "float64") {
    return "float" /* Float */;
  }
  if (base === "decimal" || base.startsWith("decimal")) {
    return "decimal" /* Decimal */;
  }
  if (base === "bool" || base === "boolean") {
    return "boolean" /* Boolean */;
  }
  if (base === "date" || base === "date32") {
    return "date" /* Date */;
  }
  if (base === "datetime" || base === "datetime64" || base === "time") {
    return "datetime" /* DateTime */;
  }
  if (base === "uuid") {
    return "uuid" /* UUID */;
  }
  if (base === "enum8" || base === "enum16") {
    return "enum" /* Enum */;
  }
  if (["string", "fixedstring", "ipv4", "ipv6"].includes(base)) {
    return "string" /* String */;
  }
  if (["array", "tuple", "map", "nested", "json", "object", "aggregatefunction", "ring", "polygon", "point"].includes(base)) {
    return base === "array" ? "array" /* Array */ : "json" /* JSON */;
  }
  return "unknown" /* Unknown */;
}

// daemon/src/core/drivers/ElasticsearchDriver.ts
var ElasticsearchDriver = class extends BaseDriver {
  driverType = "elasticsearch";
  client = null;
  clusterName = "";
  /** search_after cursor per index, advanced as the grid pages forward. */
  cursorCache = /* @__PURE__ */ new Map();
  /** Test/diagnostic override for the from+size window. */
  maxResultWindowOverride;
  /** Override the deep-pagination window (0 keeps the setting). */
  setMaxResultWindow(n) {
    if (n > 0) {
      this.maxResultWindowOverride = n;
    }
  }
  // ── In-grid document editing (RowEditCapable) ──
  /**
   * Load one grid page. Pages inside the `from + size` window use plain
   * paging; a page beyond it continues from the cached `search_after` cursor
   * (kept per index while the user pages forward in order).
   */
  pageQuery(table, limit, _schema, offset = 0) {
    const window = this.maxResultWindowOverride ?? driverSetting("es.maxResultWindow", 1e4);
    if (offset + limit <= window) {
      return `GET /${table}/_search
{"from": ${offset}, "size": ${limit}, "sort": [{"_doc": "asc"}]}`;
    }
    const cursor = this.cursorCache.get(table);
    if (cursor && cursor.nextOffset === offset && cursor.sort) {
      return `POST /${table}/_search
${JSON.stringify({
        size: limit,
        query: { match_all: {} },
        sort: [{ _doc: "asc" }],
        search_after: cursor.sort
      })}`;
    }
    throw new Error(
      `Page ${Math.floor(offset / limit) + 1} is beyond the ${window} result window and no cursor is available. Page forward in order (a search_after cursor is kept automatically), or narrow the query.`
    );
  }
  /**
   * Apply grid changes as document operations: PUT _doc/<_id> replaces a
   * document, DELETE _doc/<_id> removes it, POST _doc inserts a new one.
   */
  async applyRowEdits(table, rows, columns, pkColumns) {
    this.ensureConnected();
    const idCol = pkColumns.includes("_id") ? columns.indexOf("_id") : 0;
    let applied = 0;
    for (const row of rows) {
      if (row.status === "modified") {
        const id = row.original[idCol];
        const doc = {};
        for (const ci of row.changedCols) {
          setNested(doc, columns[ci], row.data[ci]);
        }
        await this.query(`POST /${table}/_update/${encodeURIComponent(String(id))}
${JSON.stringify({ doc })}`);
        applied++;
      } else if (row.status === "deleted") {
        const id = row.original[idCol];
        await this.query(`DELETE /${table}/_doc/${encodeURIComponent(String(id))}`);
        applied++;
      } else if (row.status === "added") {
        const doc = {};
        columns.forEach((name, ci) => {
          if (name !== "_id" && row.data[ci] !== null && row.data[ci] !== void 0) {
            setNested(doc, name, row.data[ci]);
          }
        });
        await this.query(`POST /${table}/_doc
${JSON.stringify(doc)}`);
        applied++;
      }
    }
    return applied;
  }
  async connect(config) {
    this.client = createEsClient(this.buildClientOptions(config));
    try {
      const info = await this.client.info();
      this.clusterName = info.cluster_name || "elasticsearch";
    } catch (err) {
      await this.client.close().catch(() => {
      });
      this.client = null;
      throw err;
    }
    this._config = config;
    this._isConnected = true;
  }
  async disconnect() {
    if (this.client) {
      await this.client.close().catch(() => {
      });
      this.client = null;
    }
    this._isConnected = false;
    this._config = null;
  }
  async testConnection(config) {
    let testClient = null;
    try {
      testClient = createEsClient(this.buildClientOptions(config));
      const info = await testClient.info();
      const version = info.version?.number || "unknown";
      let clusterStatus = "";
      try {
        const health = await testClient.cluster.health();
        clusterStatus = health.status || "";
      } catch {
      }
      return {
        success: true,
        message: `Connected to Elasticsearch ${version}${clusterStatus ? ` (${clusterStatus})` : ""}`,
        serverInfo: { version }
      };
    } catch (err) {
      return {
        success: false,
        message: err instanceof Error ? err.message : String(err)
      };
    } finally {
      if (testClient) {
        await testClient.close().catch(() => {
        });
      }
    }
  }
  /**
   * Execute a REST request text (or a bare JSON search body) and wrap the
   * response into a QueryResult.
   */
  async query(text, _params) {
    this.ensureConnected();
    const start = performance.now();
    const parsedRequest = parseRequestText(text);
    const method = parsedRequest.method;
    const path5 = parsedRequest.path;
    let body = parsedRequest.body;
    if (/_search\b/.test(path5) && body && typeof body === "object") {
      const limit = driverSetting("es.maxResultWindow", 1e4);
      const from = Number(body.from ?? 0) || 0;
      const size = Number(body.size ?? 10) || 10;
      if (from + size > limit) {
        throw new Error(
          `from + size (${from + size}) exceeds the ${limit} result window. Use "search_after" with a "sort" for deep pagination.`
        );
      }
    }
    try {
      const options = typeof body === "string" ? { headers: { "content-type": "application/x-ndjson" } } : {};
      if (typeof body === "string" && !body.endsWith("\n")) {
        body = `${body}
`;
      }
      const response = await this.client.transport.request(
        { method, path: path5, body },
        options
      );
      const executionTime = Math.round(performance.now() - start);
      const result = this.wrapResponse(path5, response);
      result.executionTime = executionTime;
      this.updateCursor(path5, body, response);
      Logger.getInstance().logSQL(`${method} ${path5}`, executionTime);
      return result;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      Logger.getInstance().logSQL(`${method} ${path5}`, void 0, errMsg);
      const meta = err.meta;
      const reason = meta?.body?.error?.reason;
      throw new Error(reason ? `${errMsg} \u2014 ${reason}` : errMsg);
    }
  }
  /**
   * Split a request text into blocks at `METHOD /path` line boundaries
   * (semicolons are valid JSON content, so BaseDriver's SQL splitter cannot
   * be reused here).
   */
  async queryMultiple(text) {
    const blocks = splitRequestBlocks(text);
    const results = [];
    for (const block of blocks) {
      if (block.trim()) {
        results.push(await this.query(block));
      }
    }
    return results;
  }
  /**
   * Elasticsearch searches are cancellable through the tasks API, but only
   * when the request is sent with `wait_for_completion=false`; plain
   * requests are left to the server timeout.
   */
  async cancelQuery() {
  }
  // ── Schema introspection ──
  async getDatabases() {
    this.ensureConnected();
    return [{ name: this.clusterName || "elasticsearch" }];
  }
  async getSchemas() {
    return [];
  }
  // ── Index management + bulk transfer (P4) ──
  /** Create an index; `mappingJson` is an optional JSON mappings body. */
  async createIndex(name, mappingJson) {
    this.ensureConnected();
    const body = mappingJson?.trim() ? `
${mappingJson.trim()}` : "";
    await this.query(`PUT /${name}${body}`);
  }
  async deleteIndex(name) {
    this.ensureConnected();
    await this.query(`DELETE /${name}`);
  }
  /** Export documents as NDJSON so the file can be fed back into `_bulk`. */
  async exportNdjson(index, limit = 1e4) {
    this.ensureConnected();
    const res = await this.client.search({
      index,
      size: Math.min(limit, 1e4),
      body: { query: { match_all: {} } }
    });
    const hits = res.hits?.hits || [];
    return hits.length ? `${hits.map((hit) => JSON.stringify(hit._source ?? {})).join("\n")}
` : "";
  }
  /** Bulk-index NDJSON lines (plain documents or `_bulk` action pairs). */
  async importNdjson(index, ndjson) {
    this.ensureConnected();
    const lines = ndjson.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) {
      return 0;
    }
    const hasActionLines = /^\{"(index|create|update|delete)"/.test(lines[0]);
    const body = hasActionLines ? lines.join("\n") : lines.flatMap((doc) => [`{"index":{}}`, doc]).join("\n");
    await this.query(`POST /${index}/_bulk?refresh=true
${body}`);
    return hasActionLines ? body.split("\n").length / 2 : lines.length;
  }
  /** Run a search body with `profile: true` in the body (P4 EXPLAIN). */
  async explainSearch(index, bodyJson) {
    this.ensureConnected();
    let body = { query: { match_all: {} } };
    if (bodyJson?.trim()) {
      try {
        body = JSON.parse(bodyJson);
      } catch {
        body = { query: { match_all: {} } };
      }
    }
    body.profile = true;
    return this.query(`POST /${index}/_search
${JSON.stringify(body)}`);
  }
  /** Fast index name listing for progressive tree loading. */
  async getTableNames() {
    this.ensureConnected();
    const showSystem = driverSettingOrOption("es.showSystemIndices", this._config?.options?.showSystemIndices, false);
    const res = await this.client.cat.indices({ format: "json" });
    return (res || []).filter((idx) => idx.index && (showSystem || !idx.index.startsWith("."))).map((idx) => ({ name: idx.index, type: "table" }));
  }
  async getTables(_schema) {
    this.ensureConnected();
    const showSystem = driverSettingOrOption("es.showSystemIndices", this._config?.options?.showSystemIndices, false);
    const res = await this.client.cat.indices({ format: "json" });
    const indices = res;
    return (indices || []).filter((idx) => idx.index && (showSystem || !idx.index.startsWith("."))).map((idx) => ({
      name: idx.index,
      type: "table",
      engine: idx.health || void 0,
      rowCount: toNumber2(idx["docs.count"]),
      dataSize: parseByteSize(idx["store.size"]),
      comment: idx.status || void 0
    }));
  }
  async getColumns(index, _schema) {
    this.ensureConnected();
    const res = await this.client.indices.getMapping({ index });
    const mappings = Object.values(res)[0]?.mappings?.properties || {};
    const columns = [];
    let position = 0;
    const walk = (props, prefix) => {
      for (const [name, field] of Object.entries(props)) {
        const path5 = prefix ? `${prefix}.${name}` : name;
        position++;
        columns.push({
          name: path5,
          type: field.type || "object",
          normalizedType: normalizeEsType(field.type),
          nullable: true,
          defaultValue: null,
          isPrimaryKey: false,
          isAutoIncrement: false,
          isUnique: false,
          ordinalPosition: position
        });
        if (field.properties) {
          walk(field.properties, path5);
        }
      }
    };
    walk(mappings, "");
    return columns;
  }
  async getIndexes(_table, _schema) {
    return [];
  }
  async getForeignKeys(_table, _schema) {
    return [];
  }
  async getPrimaryKey(_table, _schema) {
    return ["_id"];
  }
  // ── Database operations ──
  async switchDatabase() {
  }
  async getServerInfo() {
    this.ensureConnected();
    const info = await this.client.info();
    const version = info.version?.number || "unknown";
    let currentConnections;
    try {
      const health = await this.client.cluster.health();
      currentConnections = void 0;
    } catch {
    }
    return { version, currentConnections };
  }
  async getCurrentDatabase() {
    return this.clusterName || "elasticsearch";
  }
  async getCurrentSchema() {
    return void 0;
  }
  escapeIdentifier(name) {
    return name;
  }
  escapeValue(value) {
    if (value === null || value === void 0) {
      return "null";
    }
    if (typeof value === "string") {
      return JSON.stringify(value);
    }
    return String(value);
  }
  // ── Private helpers ──
  buildClientOptions(config) {
    const node = config.host.startsWith("http") ? `${config.host.replace(/\/$/, "")}:${config.port}` : `http://${config.host}:${config.port}`;
    const options = {
      node,
      requestTimeout: driverSettingOrOption("es.requestTimeout", config.options?.requestTimeout, 3e4)
    };
    const cloudId = typeof config.options?.cloudId === "string" ? config.options.cloudId.trim() : "";
    if (cloudId) {
      options.cloud = { id: cloudId };
    }
    if (config.options?.apiKey) {
      options.auth = { apiKey: String(config.options.apiKey) };
    } else if (config.username) {
      options.auth = { username: config.username, password: config.password || "" };
    }
    if (config.options?.tlsVerify === false) {
      options.tls = { rejectUnauthorized: false };
    }
    return options;
  }
  /** Track the search_after cursor for a search response. */
  updateCursor(path5, body, response) {
    const index = path5.match(/^\/?([^/?]+)\/_search/)?.[1];
    if (!index) {
      return;
    }
    const hitsWrapper = response.hits;
    const hits = hitsWrapper?.hits || [];
    if (hits.length === 0) {
      return;
    }
    const bodyObj = body && typeof body === "object" ? body : {};
    const lastHit = hits[hits.length - 1];
    const sort = Array.isArray(lastHit.sort) ? lastHit.sort : void 0;
    const previous = this.cursorCache.get(index);
    const start = typeof bodyObj.from === "number" ? bodyObj.from : bodyObj.search_after ? previous?.nextOffset ?? 0 : 0;
    this.cursorCache.set(index, { sort: sort ?? previous?.sort, nextOffset: start + hits.length });
  }
  /** Wrap an ES response body into a QueryResult (§3.5 of the design doc). */
  wrapResponse(path5, body) {
    if (path5.includes("_search") && body && typeof body === "object" && "hits" in body) {
      const hits = body.hits?.hits || [];
      const rows = hits.map((hit) => {
        const source = flatten(hit._source || {});
        return { _id: hit._id, ...source };
      });
      const aggs = body.aggregations ?? body.aggs;
      if (rows.length === 0 && aggs && Object.keys(aggs).length > 0) {
        const aggRows = aggregationRows(aggs);
        if (aggRows.length > 0) {
          return objectRowsToResult(aggRows);
        }
      }
      return objectRowsToResult(rows);
    }
    if (Array.isArray(body)) {
      return objectRowsToResult(body);
    }
    if (body && typeof body === "object") {
      return objectRowsToResult([flatten(body)]);
    }
    return {
      columns: [],
      rows: [],
      affectedRows: 0,
      executionTime: 0,
      truncated: false,
      messages: [JSON.stringify(body)]
    };
  }
};
var REQUEST_LINE_RE = /^\s*(GET|POST|PUT|DELETE|HEAD)\s+\/(\S*)\s*$/im;
function parseRequestText(text) {
  const match = text.match(REQUEST_LINE_RE);
  if (!match) {
    const bodyText2 = text.trim();
    let body2;
    if (bodyText2) {
      try {
        body2 = JSON.parse(bodyText2);
      } catch {
        body2 = bodyText2;
      }
    }
    return { method: "POST", path: "_search", body: body2 };
  }
  const method = match[1].toUpperCase();
  const path5 = match[2];
  const bodyText = text.slice(match[0].length).trim();
  let body;
  if (bodyText) {
    try {
      body = JSON.parse(bodyText);
    } catch {
      body = bodyText;
    }
  }
  return { method, path: path5, body };
}
function splitRequestBlocks(text) {
  const blocks = [];
  let current = [];
  for (const line of text.split("\n")) {
    if (REQUEST_LINE_RE.test(line) && current.length > 0) {
      blocks.push(current.join("\n"));
      current = [];
    }
    current.push(line);
  }
  if (current.length > 0) {
    blocks.push(current.join("\n"));
  }
  return blocks;
}
function flatten(obj, prefix = "", depth = 0) {
  const out = {};
  for (const [key, value] of Object.entries(obj)) {
    const path5 = prefix ? `${prefix}.${key}` : key;
    if (value !== null && typeof value === "object" && !Array.isArray(value) && depth < 5) {
      Object.assign(out, flatten(value, path5, depth + 1));
    } else if (Array.isArray(value) || value !== null && typeof value === "object") {
      out[path5] = JSON.stringify(value);
    } else {
      out[path5] = value;
    }
  }
  return out;
}
function objectRowsToResult(rows) {
  const names = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!names.includes(key)) {
        names.push(key);
      }
    }
  }
  const columns = names.map((name) => {
    const value = rows.find((row) => row[name] !== null && row[name] !== void 0)?.[name];
    return {
      name,
      type: typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : "string",
      normalizedType: inferNormalizedType(value),
      nullable: true,
      isPrimaryKey: name === "_id",
      isAutoIncrement: false,
      defaultValue: null,
      rawType: typeof value
    };
  });
  return {
    columns,
    rows: rows.map((row) => names.map((name) => row[name] ?? null)),
    affectedRows: 0,
    executionTime: 0,
    truncated: false,
    messages: []
  };
}
function inferNormalizedType(value) {
  switch (typeof value) {
    case "number":
      return Number.isInteger(value) ? "integer" /* Integer */ : "float" /* Float */;
    case "boolean":
      return "boolean" /* Boolean */;
    default:
      return "string" /* String */;
  }
}
function normalizeEsType(type) {
  switch (type) {
    case "long":
    case "integer":
    case "short":
    case "byte":
      return "integer" /* Integer */;
    case "double":
    case "float":
    case "half_float":
    case "scaled_float":
      return "float" /* Float */;
    case "boolean":
      return "boolean" /* Boolean */;
    case "date":
    case "date_nanos":
      return "datetime" /* DateTime */;
    case "keyword":
    case "text":
    case "wildcard":
    case "search_as_you_type":
    case "ip":
      return "string" /* String */;
    case "object":
    case "nested":
    case "flattened":
    case "join":
      return "json" /* JSON */;
    default:
      return type ? "string" /* String */ : "unknown" /* Unknown */;
  }
}
function createEsClient(options) {
  const { Client: EsClient } = __require("@elastic/elasticsearch");
  return new EsClient(options);
}
function aggregationRows(aggs, prefix = "") {
  const rows = [];
  for (const [name, value] of Object.entries(aggs)) {
    const label = prefix ? `${prefix}.${name}` : name;
    if (value === null || typeof value !== "object") {
      continue;
    }
    const node = value;
    if (Array.isArray(node.buckets)) {
      const counts = node.buckets.map((b) => Number(b.doc_count) || 0);
      const maxCount = Math.max(1, ...counts);
      for (const bucket of node.buckets) {
        const count = Number(bucket.doc_count) || 0;
        const bars = Math.max(1, Math.round(count / maxCount * 30));
        const row = {
          aggregation: label,
          key: bucket.key_as_string ?? bucket.key,
          doc_count: count,
          bar: "\u2588".repeat(bars)
        };
        for (const [k, v] of Object.entries(bucket)) {
          if (["key", "key_as_string", "doc_count"].includes(k)) {
            continue;
          }
          if (v && typeof v === "object" && "value" in v) {
            row[k] = v.value;
          } else if (v && typeof v === "object" && Array.isArray(v.buckets)) {
            for (const nested of aggregationRows({ [k]: v }, label)) {
              rows.push(nested);
            }
            row[k] = `(${v.buckets.length} buckets)`;
          } else {
            row[k] = v;
          }
        }
        rows.push(row);
      }
      continue;
    }
    if ("value" in node) {
      rows.push({ aggregation: label, value: node.value, doc_count: node.doc_count });
    }
  }
  return rows;
}
function setNested(target, path5, value) {
  const parts = path5.split(".");
  let node = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (typeof node[key] !== "object" || node[key] === null) {
      node[key] = {};
    }
    node = node[key];
  }
  node[parts[parts.length - 1]] = value;
}
function toNumber2(v) {
  if (v === null || v === void 0) {
    return void 0;
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : void 0;
}
function parseByteSize(v) {
  if (!v) {
    return void 0;
  }
  const match = v.match(/^([\d.]+)\s*(b|kb|mb|gb|tb|pb)?$/i);
  if (!match) {
    return void 0;
  }
  const units = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4, pb: 1024 ** 5 };
  return Math.round(parseFloat(match[1]) * (units[(match[2] || "b").toLowerCase()] || 1));
}

// daemon/src/core/drivers/MongoDBDriver.ts
import { MongoClient, ObjectId } from "mongodb";
var MongoDBDriver = class extends BaseDriver {
  driverType = "mongodb";
  client = null;
  currentDb = "";
  /** Row cap applied by MCP (find without .limit(), aggregate gets a $limit). */
  rowLimit;
  /** `_id` range cursor per collection, advanced as the grid pages forward. */
  cursorCache = /* @__PURE__ */ new Map();
  /** Test/diagnostic override for the deep-skip threshold. */
  deepSkipOverride;
  /** Override the deep-skip threshold (0 keeps the default). */
  setDeepSkipThreshold(n) {
    if (n > 0) {
      this.deepSkipOverride = n;
    }
  }
  // ── In-grid document editing (RowEditCapable) ──
  /**
   * Load one grid page. Shallow pages use skip/limit; beyond the deep-skip
   * threshold the `_id` range cursor is used instead (fast and stable) when
   * the previous page was loaded in order.
   */
  pageQuery(table, limit, _schema, offset = 0) {
    const DEEP_SKIP = this.deepSkipOverride ?? 1e4;
    if (offset > DEEP_SKIP) {
      const cursor = this.cursorCache.get(table);
      if (cursor && cursor.nextOffset === offset && cursor.lastId !== void 0) {
        const id = typeof cursor.lastId === "string" && /^[0-9a-fA-F]{24}$/.test(cursor.lastId) ? `ObjectId('${cursor.lastId}')` : JSON.stringify(cursor.lastId);
        return `db.${table}.find({ _id: { $gt: ${id} } }).limit(${limit})`;
      }
    }
    const skip = offset > 0 ? `.skip(${offset})` : "";
    return `db.${table}.find({})${skip}.limit(${limit})`;
  }
  /**
   * Apply grid changes with $set (never whole-document replace, so concurrent
   * edits to other fields survive), insertOne and deleteOne.
   */
  async applyRowEdits(table, rows, columns, pkColumns) {
    this.ensureConnected();
    const coll = this.db().collection(table);
    const idCol = pkColumns.includes("_id") ? columns.indexOf("_id") : 0;
    let applied = 0;
    for (const row of rows) {
      if (row.status === "modified") {
        const idValue = row.original[idCol];
        const set = {};
        for (const ci of row.changedCols) {
          if (columns[ci] === "_id") {
            continue;
          }
          set[columns[ci]] = row.data[ci];
        }
        if (Object.keys(set).length === 0) {
          continue;
        }
        await coll.updateOne({ _id: toMongoId(idValue) }, { $set: set });
        applied++;
      } else if (row.status === "deleted") {
        await coll.deleteOne({ _id: toMongoId(row.original[idCol]) });
        applied++;
      } else if (row.status === "added") {
        const doc = {};
        columns.forEach((name, ci) => {
          if (name !== "_id" && row.data[ci] !== null && row.data[ci] !== void 0) {
            doc[name] = row.data[ci];
          }
        });
        await coll.insertOne(doc);
        applied++;
      }
    }
    return applied;
  }
  /** MCP maxRows → query limit for reads. */
  setRowLimit(n) {
    if (n > 0) {
      this.rowLimit = n;
    }
  }
  async connect(config) {
    this.client = new MongoClient(this.buildUri(config), { serverSelectionTimeoutMS: 1e4 });
    try {
      await this.client.connect();
      await this.client.db("admin").command({ ping: 1 });
    } catch (err) {
      await this.client.close().catch(() => {
      });
      this.client = null;
      throw err;
    }
    this.currentDb = config.database || "test";
    this._config = config;
    this._isConnected = true;
  }
  async disconnect() {
    if (this.client) {
      await this.client.close().catch(() => {
      });
      this.client = null;
    }
    this._isConnected = false;
    this._config = null;
  }
  async testConnection(config) {
    let testClient = null;
    try {
      testClient = new MongoClient(this.buildUri(config), { serverSelectionTimeoutMS: 1e4 });
      await testClient.connect();
      const build = await testClient.db("admin").command({ buildInfo: 1 });
      const version = build.version || "unknown";
      return {
        success: true,
        message: `Connected to MongoDB ${version}`,
        serverInfo: { version }
      };
    } catch (err) {
      return {
        success: false,
        message: err instanceof Error ? err.message : String(err)
      };
    } finally {
      if (testClient) {
        await testClient.close().catch(() => {
        });
      }
    }
  }
  /**
   * Execute a mongosh-style method call text, parsed structurally (no eval).
   */
  async query(text, _params) {
    this.ensureConnected();
    const start = performance.now();
    const parsed = parseMongoCall(text);
    const executionTime = () => Math.round(performance.now() - start);
    try {
      if (parsed.kind === "use") {
        await this.switchDatabase(parsed.database ?? "");
        Logger.getInstance().logSQL(text, executionTime());
        return {
          columns: [{ name: "result", type: "string", normalizedType: "string" /* String */, nullable: false, isPrimaryKey: false, isAutoIncrement: false, defaultValue: null, rawType: "string" }],
          rows: [[`Switched to db ${parsed.database}`]],
          affectedRows: 0,
          executionTime: executionTime(),
          truncated: false,
          messages: []
        };
      }
      const db = parsed.database ? this.client.db(parsed.database) : this.db();
      const coll = db.collection(parsed.collection);
      let result;
      switch (parsed.method) {
        case "find": {
          let cursor = coll.find(parsed.args[0] ?? {}, parsed.args[1] ? { projection: parsed.args[1] } : void 0);
          const opts = parsed.chain;
          if (opts.sort) {
            cursor = cursor.sort(opts.sort);
          }
          if (opts.skip !== void 0) {
            cursor = cursor.skip(opts.skip);
          }
          const limit = opts.limit ?? this.rowLimit;
          if (limit !== void 0) {
            cursor = cursor.limit(limit);
          }
          const docs = await cursor.toArray();
          result = docsToResult(docs);
          const lastDoc = docs[docs.length - 1];
          if (lastDoc?._id !== void 0) {
            this.cursorCache.set(parsed.collection, {
              lastId: lastDoc._id instanceof ObjectId ? lastDoc._id.toHexString() : lastDoc._id,
              nextOffset: (opts.skip ?? 0) + docs.length
            });
          }
          if ((opts.skip ?? 0) > 1e4) {
            result.messages.push("Deep pagination: skip becomes slow \u2014 paging forward in order switches to a fast _id range cursor automatically.");
          }
          break;
        }
        case "findOne": {
          const doc = await coll.findOne(parsed.args[0]);
          result = docsToResult(doc ? [doc] : []);
          break;
        }
        case "countDocuments": {
          const n = await coll.countDocuments(parsed.args[0] ?? {});
          result = {
            columns: [{ name: "count", type: "number", normalizedType: "integer" /* Integer */, nullable: false, isPrimaryKey: false, isAutoIncrement: false, defaultValue: null, rawType: "number" }],
            rows: [[n]],
            affectedRows: 0,
            executionTime: 0,
            truncated: false,
            messages: []
          };
          break;
        }
        case "distinct": {
          const values = await coll.distinct(parsed.args[0], parsed.args[1]);
          result = {
            columns: [{ name: `distinct ${parsed.args[0]}`, type: "string", normalizedType: "string" /* String */, nullable: true, isPrimaryKey: false, isAutoIncrement: false, defaultValue: null, rawType: "array" }],
            rows: [values.map((v) => bsonToGrid(v))],
            affectedRows: 0,
            executionTime: 0,
            truncated: false,
            messages: []
          };
          break;
        }
        case "aggregate": {
          const pipeline = [...parsed.args[0] ?? []];
          if (this.rowLimit && !pipeline.some((stage) => stage && typeof stage === "object" && "$limit" in stage)) {
            pipeline.push({ $limit: this.rowLimit });
          }
          const docs = await coll.aggregate(pipeline).toArray();
          result = docsToResult(docs);
          break;
        }
        case "insertOne": {
          const r = await coll.insertOne(parsed.args[0]);
          result = ackToResult(`Inserted ${r.acknowledged ? "1" : "0"} document`, [{ insertedId: r.insertedId.toString() }]);
          break;
        }
        case "insertMany": {
          const r = await coll.insertMany(parsed.args[0]);
          result = ackToResult(`Inserted ${r.insertedCount} documents`, [{ insertedCount: r.insertedCount }]);
          break;
        }
        case "updateOne":
        case "updateMany": {
          const r = await (parsed.method === "updateOne" ? coll.updateOne(parsed.args[0], parsed.args[1]) : coll.updateMany(parsed.args[0], parsed.args[1]));
          result = ackToResult(`Matched ${r.matchedCount}, modified ${r.modifiedCount}`, [
            { matchedCount: r.matchedCount, modifiedCount: r.modifiedCount }
          ]);
          break;
        }
        case "replaceOne": {
          const r = await coll.replaceOne(parsed.args[0], parsed.args[1]);
          result = ackToResult(`Matched ${r.matchedCount}, modified ${r.modifiedCount}`, [
            { matchedCount: r.matchedCount, modifiedCount: r.modifiedCount }
          ]);
          break;
        }
        case "deleteOne":
        case "deleteMany": {
          const r = parsed.method === "deleteOne" ? await coll.deleteOne(parsed.args[0]) : await coll.deleteMany(parsed.args[0]);
          result = ackToResult(`Deleted ${r.deletedCount} document(s)`, [{ deletedCount: r.deletedCount }]);
          break;
        }
        default:
          throw new Error(`Unsupported method: ${parsed.method}. Supported: find, findOne, countDocuments, distinct, aggregate, insertOne, insertMany, updateOne, updateMany, replaceOne, deleteOne, deleteMany, use <db>`);
      }
      result.executionTime = executionTime();
      Logger.getInstance().logSQL(text, result.executionTime);
      return result;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      Logger.getInstance().logSQL(text, void 0, errMsg);
      throw err;
    }
  }
  /** Split multiple mongosh calls — semicolons are valid inside JSON, so a
   *  line-boundary based split on `db.` / `use ` statements is used. */
  async queryMultiple(text) {
    const blocks = splitMongoStatements(text);
    const results = [];
    for (const block of blocks) {
      if (block.trim()) {
        results.push(await this.query(block));
      }
    }
    return results;
  }
  /**
   * MongoDB cancellation needs the server-side operation id (killOp), which
   * the driver only exposes via currentOp lookups; the query is left to time
   * out server-side instead.
   */
  async cancelQuery() {
  }
  // ── Collection management, transfer, explain (P4) ──
  async createCollection(name) {
    this.ensureConnected();
    await this.db().createCollection(name);
  }
  /** Create an index from a JSON key spec, e.g. `{ "status": 1 }`. */
  async createIndex(collection, keyJson, unique = false) {
    this.ensureConnected();
    let keys;
    try {
      keys = JSON.parse(keyJson);
    } catch {
      throw new Error(`Index key must be JSON, e.g. { "field": 1 }. Got: ${keyJson.slice(0, 60)}`);
    }
    return this.db().collection(collection).createIndex(keys, unique ? { unique: true } : {});
  }
  /** Export documents (optionally filtered) as plain JSON documents. */
  async exportJson(collection, filterJson, limit = 1e3) {
    this.ensureConnected();
    let filter = {};
    if (filterJson?.trim()) {
      try {
        filter = JSON.parse(filterJson);
      } catch {
        throw new Error(`Filter must be JSON, e.g. { "status": "PAID" }. Got: ${filterJson.slice(0, 60)}`);
      }
    }
    return this.db().collection(collection).find(filter).limit(limit).toArray();
  }
  async importJson(collection, docs) {
    this.ensureConnected();
    if (!Array.isArray(docs) || docs.length === 0) {
      return 0;
    }
    const result = await this.db().collection(collection).insertMany(docs);
    return result.insertedCount;
  }
  /** Explain a mongosh read call — `db.<coll>.find({...})` etc. */
  async explainQuery(text) {
    this.ensureConnected();
    const parsed = parseMongoCall(text);
    if (parsed.kind !== "call" || !parsed.collection || !parsed.method) {
      throw new Error('EXPLAIN needs a mongosh call, e.g. db.orders.find({ status: "PAID" }).');
    }
    const coll = this.db(parsed.database || void 0).collection(parsed.collection);
    let cursor;
    switch (parsed.method) {
      case "find":
      case "countDocuments":
        cursor = coll.find(parsed.args[0] ?? {});
        break;
      case "aggregate":
        cursor = coll.aggregate(parsed.args[0]);
        break;
      default:
        throw new Error(`EXPLAIN is not supported for ${parsed.method}. Use find/aggregate.`);
    }
    const plan = await cursor.explain();
    return {
      columns: [{
        name: "plan",
        type: "json",
        normalizedType: "json" /* JSON */,
        nullable: false,
        isPrimaryKey: false,
        isAutoIncrement: false,
        defaultValue: null,
        rawType: "json"
      }],
      rows: [[JSON.stringify(plan, null, 2)]],
      affectedRows: 0,
      executionTime: 0,
      truncated: false,
      messages: []
    };
  }
  /**
   * Extra mongosh methods beyond the structured subset, gated by
   * `sqlens.mongo.allowShellEval` (never an arbitrary JS evaluator — only the
   * whitelist below is translated to driver calls).
   */
  async evalShell(text) {
    this.ensureConnected();
    if (!driverSetting("mongo.allowShellEval", false)) {
      throw new Error('Full mongosh passthrough is disabled. Set "sqlens.mongo.allowShellEval" to true to enable the extended method whitelist.');
    }
    const match = text.trim().match(/^db\.([\w$.-]+)\.(\w+)\(([\s\S]*)\)$/);
    if (!match) {
      throw new Error("Passthrough expects `db.<collection>.<method>(...)`.");
    }
    const [, collection, method, rawArgs] = match;
    const coll = this.db().collection(collection);
    const rows = [];
    let columns = ["result"];
    switch (method.toLowerCase()) {
      case "stats": {
        const stats = await coll.aggregate([{ $collStats: { storageStats: {} } }]).toArray();
        columns = ["stats"];
        rows.push([JSON.stringify(stats[0] ?? {}, null, 2)]);
        break;
      }
      case "listindexes":
      case "indexes": {
        const indexes = await coll.listIndexes().toArray();
        columns = ["indexes"];
        rows.push([JSON.stringify(indexes, null, 2)]);
        break;
      }
      case "validate": {
        const validated = await this.db().command({ validate: collection });
        columns = ["validate"];
        rows.push([JSON.stringify(validated, null, 2)]);
        break;
      }
      case "drop": {
        await coll.drop();
        rows.push(["collection dropped"]);
        break;
      }
      case "renamecollection": {
        const target = JSON.parse(rawArgs.replace(/([{,]\s*)([A-Za-z_$][\w$]*)(\s*:)/g, '$1"$2"$3').replace(/'/g, '"') || "{}");
        await this.db().renameCollection(collection, String(target.to ?? ""), { dropTarget: false });
        rows.push([`renamed to ${target.to ?? "?"}`]);
        break;
      }
      default:
        throw new Error(`Method "${method}" is not in the passthrough whitelist (stats, listIndexes, validate, drop, renameCollection).`);
    }
    const columnHeaders = columns.map((name) => ({
      name,
      type: "json",
      normalizedType: "json" /* JSON */,
      nullable: false,
      isPrimaryKey: false,
      isAutoIncrement: false,
      defaultValue: null,
      rawType: "json"
    }));
    return {
      columns: columnHeaders,
      rows,
      affectedRows: 0,
      executionTime: 0,
      truncated: false,
      messages: []
    };
  }
  // ── Schema introspection ──
  async getDatabases() {
    this.ensureConnected();
    const res = await this.client.db("admin").command({ listDatabases: 1 });
    return (res.databases || []).map((d) => ({ name: d.name }));
  }
  async getSchemas() {
    return [];
  }
  /** Fast collection name listing for progressive tree loading. */
  async getTableNames(schema) {
    this.ensureConnected();
    const collections = await this.db(schema || void 0).listCollections().toArray();
    return collections.map((coll) => ({
      name: coll.name,
      type: coll.type === "view" ? "view" : "table"
    }));
  }
  async getTables(schema) {
    this.ensureConnected();
    const db = this.db(schema || void 0);
    const collections = await db.listCollections().toArray();
    return Promise.all(collections.map(async (coll) => {
      let rowCount;
      if (coll.type !== "view") {
        try {
          const stats = await db.collection(coll.name).aggregate([{ $collStats: { count: {} } }]).toArray();
          rowCount = stats[0]?.count;
        } catch {
          rowCount = void 0;
        }
      }
      return {
        name: coll.name,
        schema: schema || this.currentDb,
        type: coll.type === "view" ? "view" : "table",
        engine: coll.type === "view" ? "view" : "collection",
        rowCount
      };
    }));
  }
  /**
   * Sample documents and derive the field union (dot paths) with types —
   * MongoDB has no fixed schema.
   */
  async getColumns(collection, schema) {
    this.ensureConnected();
    const sampleSize = driverSettingOrOption("mongo.sampleSize", this._config?.options?.sampleSize, 100);
    const docs = await this.db(schema || void 0).collection(collection).find({}).limit(sampleSize).toArray();
    const fieldTypes = /* @__PURE__ */ new Map();
    for (const doc of docs) {
      collectFieldTypes(doc, "", fieldTypes);
    }
    return [...fieldTypes.entries()].map(([name, type], i) => ({
      name,
      type,
      normalizedType: bsonTypeNameToNormalized(type),
      nullable: true,
      defaultValue: null,
      isPrimaryKey: name === "_id",
      isAutoIncrement: false,
      isUnique: false,
      ordinalPosition: i + 1
    }));
  }
  async getIndexes(collection, schema) {
    this.ensureConnected();
    const indexes = await this.db(schema || void 0).collection(collection).listIndexes().toArray();
    return indexes.map((idx) => ({
      name: idx.name || "",
      columns: Object.keys(idx.key || {}),
      unique: !!idx.unique,
      type: "index"
    }));
  }
  async getForeignKeys(_table, _schema) {
    return [];
  }
  async getPrimaryKey(_table, _schema) {
    return ["_id"];
  }
  // ── Database operations ──
  async switchDatabase(database) {
    this.ensureConnected();
    this.currentDb = database;
  }
  async getServerInfo() {
    this.ensureConnected();
    const build = await this.client.db("admin").command({ buildInfo: 1 });
    const host = await this.client.db("admin").command({ hostInfo: 1 }).catch(() => null);
    return {
      version: build.version || "unknown",
      platform: host ? String(host.system?.osName ?? "") || void 0 : void 0
    };
  }
  async getCurrentDatabase() {
    return this.currentDb;
  }
  async getCurrentSchema() {
    return void 0;
  }
  escapeIdentifier(name) {
    return name;
  }
  escapeValue(value) {
    return JSON.stringify(value);
  }
  // ── Private helpers ──
  buildUri(config) {
    const explicit = typeof config.options?.connectionString === "string" ? config.options.connectionString.trim() : "";
    if (explicit) {
      return explicit;
    }
    if (config.host.startsWith("mongodb://") || config.host.startsWith("mongodb+srv://")) {
      return config.host;
    }
    const auth = config.username ? `${encodeURIComponent(config.username)}:${encodeURIComponent(config.password || "")}@` : "";
    const authSource = config.options?.authSource ? `/?authSource=${config.options.authSource}` : "/?authSource=admin";
    return `mongodb://${auth}${config.host}:${config.port}${authSource}`;
  }
  db(name) {
    return this.client.db(name || this.currentDb);
  }
};
function toMongoId(value) {
  if (typeof value === "string" && /^[0-9a-fA-F]{24}$/.test(value)) {
    try {
      return new ObjectId(value);
    } catch {
      return value;
    }
  }
  return value;
}
function docsToResult(docs) {
  const rows = docs.map((doc) => {
    const flat = flattenDoc(doc);
    return { _id: doc?._id?.toString(), ...flat };
  });
  const names = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!names.includes(key)) {
        names.push(key);
      }
    }
  }
  const columns = names.map((name) => {
    const sample = rows.find((row) => row[name] !== null && row[name] !== void 0)?.[name];
    const t = typeof sample;
    return {
      name,
      type: name === "_id" ? "objectId" : t,
      normalizedType: inferNormalizedType2(sample),
      nullable: true,
      isPrimaryKey: name === "_id",
      isAutoIncrement: false,
      defaultValue: null,
      rawType: t
    };
  });
  return {
    columns,
    rows: rows.map((row) => names.map((name) => row[name] ?? null)),
    affectedRows: 0,
    executionTime: 0,
    truncated: false,
    messages: []
  };
}
function ackToResult(message, row) {
  const names = Object.keys(row[0] || {});
  return {
    columns: [
      { name: "result", type: "string", normalizedType: "string" /* String */, nullable: false, isPrimaryKey: false, isAutoIncrement: false, defaultValue: null, rawType: "string" },
      ...names.map((name) => ({
        name,
        type: "number",
        normalizedType: "integer" /* Integer */,
        nullable: true,
        isPrimaryKey: false,
        isAutoIncrement: false,
        defaultValue: null,
        rawType: "number"
      }))
    ],
    rows: row.map((r) => [message, ...names.map((n) => r[n])]),
    affectedRows: 0,
    executionTime: 0,
    truncated: false,
    messages: [message]
  };
}
function flattenDoc(obj, prefix = "", depth = 0) {
  const out = {};
  for (const [key, value] of Object.entries(obj)) {
    const path5 = prefix ? `${prefix}.${key}` : key;
    if (key === "_id") {
      out[path5] = bsonToGrid(value);
      continue;
    }
    if (value !== null && typeof value === "object" && !Array.isArray(value) && !isBsonValue(value) && depth < 5) {
      Object.assign(out, flattenDoc(value, path5, depth + 1));
    } else {
      out[path5] = bsonToGrid(value);
    }
  }
  return out;
}
function isBsonValue(value) {
  return value instanceof ObjectId || value instanceof Date || "toHexString" in value;
}
function bsonToGrid(value) {
  if (value === null || value === void 0) {
    return null;
  }
  if (value instanceof ObjectId) {
    return value.toHexString();
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "object") {
    if (Array.isArray(value)) {
      return capPreview(JSON.stringify(value.map(bsonToGrid)));
    }
    if (typeof value.toString === "function" && value.constructor?.name !== "Object") {
      const s = value.toString();
      return s === "[object Object]" ? capPreview(JSON.stringify(value)) : s;
    }
    return capPreview(JSON.stringify(value));
  }
  if (typeof value === "string") {
    return capPreview(value);
  }
  return value;
}
function capPreview(text) {
  const max = driverSetting("mongo.maxValuePreview", 512);
  if (Buffer.byteLength(text, "utf8") <= max) {
    return text;
  }
  const buf = Buffer.from(text, "utf8").subarray(0, max);
  let end = buf.length;
  while (end > 0 && (buf[end] & 192) === 128) {
    end--;
  }
  return `${buf.subarray(0, end).toString("utf8")}\u2026 [truncated]`;
}
function collectFieldTypes(value, prefix, out) {
  if (value === null || typeof value !== "object") {
    if (prefix) {
      out.set(prefix, typeof value === "object" ? "null" : typeof value);
    }
    return;
  }
  if (value instanceof ObjectId) {
    out.set(prefix, "objectId");
    return;
  }
  if (value instanceof Date) {
    out.set(prefix, "date");
    return;
  }
  if (Array.isArray(value)) {
    out.set(prefix, "array");
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    collectFieldTypes(child, prefix ? `${prefix}.${key}` : key, out);
  }
}
function bsonTypeNameToNormalized(type) {
  switch (type) {
    case "objectId":
      return "uuid" /* UUID */;
    case "date":
      return "datetime" /* DateTime */;
    case "number":
      return "integer" /* Integer */;
    case "boolean":
      return "boolean" /* Boolean */;
    case "array":
      return "array" /* Array */;
    case "object":
      return "json" /* JSON */;
    default:
      return "string" /* String */;
  }
}
function inferNormalizedType2(value) {
  if (typeof value === "number") {
    return Number.isInteger(value) ? "integer" /* Integer */ : "float" /* Float */;
  }
  if (typeof value === "boolean") {
    return "boolean" /* Boolean */;
  }
  return "string" /* String */;
}
var SUPPORTED_CHAIN = /* @__PURE__ */ new Set(["sort", "skip", "limit"]);
var SUPPORTED_METHODS = /* @__PURE__ */ new Set([
  "find",
  "findOne",
  "countDocuments",
  "distinct",
  "aggregate",
  "insertOne",
  "insertMany",
  "updateOne",
  "updateMany",
  "replaceOne",
  "deleteOne",
  "deleteMany"
]);
function parseMongoCall(text) {
  const trimmed = text.trim().replace(/;\s*$/, "");
  const useMatch = trimmed.match(/^use\s+(\S+)$/i);
  if (useMatch) {
    return { kind: "use", database: useMatch[1], args: [], chain: {} };
  }
  const callMatch = trimmed.match(/^db\s*\.\s*([A-Za-z0-9_$-]+)\s*\.\s*([A-Za-z0-9_$]+)\s*\(/);
  if (!callMatch) {
    throw new Error("Cannot parse command. Expected `db.<collection>.<method>(...)` or `use <db>`.");
  }
  const collection = callMatch[1];
  const method = callMatch[2];
  if (!SUPPORTED_METHODS.has(method)) {
    throw new Error(`Unsupported method: ${method}. Supported: ${[...SUPPORTED_METHODS].join(", ")}`);
  }
  const argsStart = callMatch.index + callMatch[0].length - 1;
  const { content: argsText, end } = extractBalanced(trimmed, argsStart);
  const args = splitTopLevel(argsText).map(parseArg).filter((a) => a !== void 0);
  const chain = {};
  let pos = end;
  while (pos < trimmed.length) {
    const chainMatch = trimmed.slice(pos).match(/^\s*\.\s*([A-Za-z0-9_$]+)\s*\(/);
    if (!chainMatch) {
      break;
    }
    const helper = chainMatch[1];
    if (!SUPPORTED_CHAIN.has(helper)) {
      throw new Error(`Unsupported chained helper: .${helper}(). Supported: ${[...SUPPORTED_CHAIN].join(", ")}`);
    }
    const helperStart = pos + chainMatch.index + chainMatch[0].length - 1;
    const helperBody = extractBalanced(trimmed, helperStart);
    const helperArgs = splitTopLevel(helperBody.content).map(parseArg);
    if (helper === "sort") {
      chain.sort = helperArgs[0];
    }
    if (helper === "skip") {
      chain.skip = Number(helperArgs[0]) || 0;
    }
    if (helper === "limit") {
      chain.limit = Number(helperArgs[0]) || 0;
    }
    pos = helperBody.end;
  }
  return { kind: "call", collection, method, args, chain };
}
function extractBalanced(text, openIndex) {
  let depth = 0;
  let inString = null;
  for (let i = openIndex; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === inString) {
        inString = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      inString = ch;
      continue;
    }
    if (ch === "(" || ch === "{" || ch === "[") {
      depth++;
    }
    if (ch === ")" || ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) {
        return { content: text.slice(openIndex + 1, i), end: i + 1 };
      }
    }
  }
  throw new Error("Unbalanced parentheses in command.");
}
function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let inString = null;
  let current = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      current += ch;
      if (ch === "\\") {
        current += text[++i] ?? "";
        continue;
      }
      if (ch === inString) {
        inString = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      inString = ch;
      current += ch;
      continue;
    }
    if (ch === "(" || ch === "{" || ch === "[") {
      depth++;
    }
    if (ch === ")" || ch === "}" || ch === "]") {
      depth--;
    }
    if (ch === "," && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) {
    parts.push(current);
  }
  return parts.map((p) => p.trim()).filter(Boolean);
}
function parseArg(text) {
  if (!text) {
    return void 0;
  }
  const bson = [];
  let normalized = normalizeJsLiteral(text);
  normalized = normalized.replace(
    /ObjectId\(\s*(['"])([^'"]*)\1\s*\)|ISODate\(\s*(['"])([^'"]*)\3\s*\)|new Date\(\s*(['"])([^'"]*)\5\s*\)/g,
    (_m, _q1, oid, _q2, iso1, _q3, iso2) => {
      const index = bson.length;
      if (oid !== void 0) {
        bson.push(new ObjectId(oid));
      } else {
        bson.push(new Date(iso1 ?? iso2));
      }
      return `"__BSON_${index}__"`;
    }
  );
  let parsed;
  try {
    parsed = JSON.parse(normalized);
  } catch {
    throw new Error(`Cannot parse argument as JSON: ${text.slice(0, 80)}${text.length > 80 ? "\u2026" : ""}`);
  }
  return restoreBson(parsed, bson);
}
function normalizeJsLiteral(text) {
  let out = "";
  let inString = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      if (ch === "\\") {
        out += ch + (next ?? "");
        i++;
        continue;
      }
      if (ch === inString) {
        inString = null;
        out += '"';
        continue;
      }
      if (inString === "'" && ch === '"') {
        out += '\\"';
        continue;
      }
      out += ch;
      continue;
    }
    if (ch === "'") {
      inString = "'";
      out += '"';
      continue;
    }
    if (ch === '"') {
      inString = '"';
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") {
        i++;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
        i++;
      }
      i++;
      continue;
    }
    out += ch;
  }
  out = out.replace(/([{,]\s*)([A-Za-z_$][\w$]*)(\s*:)/g, '$1"$2"$3');
  out = out.replace(/,(\s*[}\]])/g, "$1");
  return out;
}
function restoreBson(value, bson) {
  if (typeof value === "string") {
    const m = value.match(/^__BSON_(\d+)__$/);
    if (m) {
      return bson[Number(m[1])];
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((v) => restoreBson(v, bson));
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = restoreBson(v, bson);
    }
    return out;
  }
  return value;
}
function splitMongoStatements(text) {
  const blocks = [];
  let current = [];
  let depth = 0;
  for (const line of text.split("\n")) {
    const startsStatement = depth === 0 && /^\s*(db\s*\.|use\s)/.test(line) && current.length > 0;
    if (startsStatement) {
      blocks.push(current.join("\n"));
      current = [];
    }
    current.push(line);
    for (const ch of line) {
      if (ch === "{" || ch === "[") {
        depth++;
      }
      if (ch === "}" || ch === "]") {
        depth = Math.max(0, depth - 1);
      }
    }
  }
  if (current.length > 0) {
    blocks.push(current.join("\n"));
  }
  return blocks;
}

// daemon/src/core/drivers/MSSQLDriver.ts
import * as mssql from "mssql";
import { spawn } from "child_process";
var MSSQLDriver = class extends BaseDriver {
  driverType = "mssql";
  pool = null;
  currentDb = "";
  /** Primary key per `schema.table`, captured by getPrimaryKey for paging. */
  pkCache = /* @__PURE__ */ new Map();
  /** In-flight request, cancellable through tedious. */
  activeRequest;
  async connect(config) {
    try {
      this.pool = await new mssql.ConnectionPool(this.buildPoolConfig(config)).connect();
    } catch (err) {
      this.pool = null;
      throw err;
    }
    this.currentDb = config.database || "master";
    this._config = config;
    this._isConnected = true;
  }
  async disconnect() {
    if (this.pool) {
      await this.pool.close().catch(() => {
      });
      this.pool = null;
    }
    this._isConnected = false;
    this._config = null;
  }
  async testConnection(config) {
    let testPool = null;
    try {
      testPool = await new mssql.ConnectionPool({
        ...this.buildPoolConfig(config),
        requestTimeout: 1e4
      }).connect();
      const res = await testPool.request().query("SELECT @@VERSION AS v");
      const version = res.recordset?.[0]?.v?.split("\n")[0] || "unknown";
      return {
        success: true,
        message: `Connected to SQL Server ${version}`,
        serverInfo: { version }
      };
    } catch (err) {
      return {
        success: false,
        message: err instanceof Error ? err.message : String(err)
      };
    } finally {
      if (testPool) {
        await testPool.close().catch(() => {
        });
      }
    }
  }
  async query(sql, _params) {
    this.ensureConnected();
    const start = performance.now();
    const request = this.pool.request();
    this.activeRequest = request;
    try {
      const res = await request.query(sql);
      const executionTime = Math.round(performance.now() - start);
      Logger.getInstance().logSQL(sql, executionTime);
      const recordset = res.recordset;
      if (!recordset || recordset.length === 0) {
        return {
          columns: [],
          rows: [],
          affectedRows: res.rowsAffected?.reduce((a, b) => a + b, 0) ?? 0,
          executionTime,
          truncated: false,
          messages: res.rowsAffected?.length ? [`${res.rowsAffected.length} result set(s), ${res.rowsAffected.reduce((a, b) => a + b, 0)} row(s) affected`] : []
        };
      }
      const meta = res.recordset.columns;
      const ordered = meta ? Object.values(meta).sort((a, b) => a.index - b.index) : null;
      const columns = ordered ? ordered.map((col) => {
        const declaration = col.type?.declaration || col.type?.name || "unknown";
        const base = declaration.split(/[\s(]/)[0].toLowerCase();
        return {
          name: col.name || `column${col.index + 1}`,
          type: declaration,
          normalizedType: normalizeSqlType(base),
          nullable: true,
          isPrimaryKey: false,
          isAutoIncrement: false,
          defaultValue: null,
          rawType: declaration
        };
      }) : Object.entries(recordset[0]).map(([name, value]) => ({
        name,
        type: typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : typeof value === "object" && value instanceof Date ? "datetime" : "string",
        normalizedType: inferNormalizedType3(value),
        nullable: true,
        isPrimaryKey: false,
        isAutoIncrement: false,
        defaultValue: null,
        rawType: value === null || value === void 0 ? "unknown" : value instanceof Date ? "datetime" : typeof value
      }));
      const mainRows = recordset.map((row) => columns.map((col) => normalizeCell(row[col.name])));
      const extraSets = [];
      const recordsets = res.recordsets || [];
      for (let i = 1; i < recordsets.length; i++) {
        const set = recordsets[i];
        const setColumns = set.columns ? Object.values(set.columns).sort((a, b) => a.index - b.index).map((col) => {
          const declaration = col.type?.declaration || col.type?.name || "unknown";
          const base = declaration.split(/[\s(]/)[0].toLowerCase();
          return {
            name: col.name || `column${col.index + 1}`,
            type: declaration,
            normalizedType: normalizeSqlType(base),
            nullable: true,
            isPrimaryKey: false,
            isAutoIncrement: false,
            defaultValue: null,
            rawType: declaration
          };
        }) : columns;
        extraSets.push({
          columns: setColumns,
          rows: set.map((row) => setColumns.map((col) => normalizeCell(row[col.name])))
        });
      }
      return {
        columns,
        rows: mainRows,
        affectedRows: 0,
        executionTime,
        truncated: false,
        messages: extraSets.length > 0 ? [`${extraSets.length + 1} result sets returned \u2014 see the additional tabs.`] : [],
        ...extraSets.length > 0 ? { resultSets: extraSets } : {}
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      Logger.getInstance().logSQL(sql, void 0, errMsg);
      throw err;
    } finally {
      this.activeRequest = void 0;
    }
  }
  /**
   * Split on `GO` batch separators (a client-side keyword on its own line)
   * first, then on semicolons — GO must not leak into the server.
   */
  async queryMultiple(sql) {
    const results = [];
    for (const batch of splitBatches(sql)) {
      results.push(...await super.queryMultiple(batch));
    }
    return results;
  }
  /** Cancel the running request (tedious supports out-of-band cancellation). */
  async cancelQuery() {
    try {
      this.activeRequest?.cancel();
    } catch {
    }
  }
  // ── Schema introspection ──
  async getDatabases() {
    this.ensureConnected();
    const res = await this.query(
      `SELECT name FROM sys.databases WHERE state_desc = 'ONLINE' ORDER BY name`
    );
    return res.rows.map((row) => ({ name: row[0] }));
  }
  async getSchemas() {
    this.ensureConnected();
    const res = await this.query(`
      SELECT name FROM sys.schemas
      WHERE name NOT IN ('guest', 'INFORMATION_SCHEMA', 'sys',
                         'db_accessadmin', 'db_backupoperator', 'db_datareader',
                         'db_datawriter', 'db_ddladmin', 'db_denydatareader',
                         'db_denydatawriter', 'db_owner', 'db_securityadmin')
      ORDER BY name
    `);
    return res.rows.map((row) => ({ name: row[0], isDefault: row[0] === "dbo" }));
  }
  /**
   * High-speed table export through the SQL Server `bcp` utility (P4). Throws
   * with an actionable message when the command-line tools are not installed.
   */
  async exportBcp(table, filePath, schema) {
    this.ensureConnected();
    const cfg = this._config;
    const target = `${this.escapeIdentifier(schema || "dbo")}.${this.escapeIdentifier(table)}`;
    const args = [
      `SELECT * FROM ${target}`,
      "queryout",
      filePath,
      "-S",
      `${cfg.host},${cfg.port || 1433}`,
      "-U",
      cfg.username,
      "-P",
      cfg.password || "",
      "-c",
      "-t",
      "	",
      "-r",
      "\n"
    ];
    if (driverSettingOrOption("mssql.trustServerCertificate", cfg.options?.trustServerCertificate, false)) {
      args.push("-C");
    }
    await new Promise((resolve2, reject) => {
      const child = spawn("bcp", args, { windowsHide: true });
      let stderr = "";
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
      });
      child.on("error", (err) => {
        reject(new Error(err.code === "ENOENT" ? "bcp was not found on PATH. Install the SQL Server command-line tools (mssql-tools) to use high-speed export." : `bcp failed to start: ${err.message}`));
      });
      child.on("close", (code) => {
        if (code === 0) {
          resolve2();
        } else {
          reject(new Error(`bcp exited with code ${code}: ${stderr.trim().slice(0, 300) || "unknown error"}`));
        }
      });
    });
  }
  /**
   * Load one grid page. OFFSET/FETCH requires ORDER BY, so the primary key is
   * used when it can be resolved, otherwise `(SELECT NULL)` keeps the query
   * valid (page order is then not guaranteed).
   */
  pageQuery(table, limit, schema, offset = 0) {
    const sch = schema || "dbo";
    const target = `${this.escapeIdentifier(sch)}.${this.escapeIdentifier(table)}`;
    const order = this.cachedOrderBy(table, sch) ?? "ORDER BY (SELECT NULL)";
    return `SELECT * FROM ${target} ${order} OFFSET ${offset} ROWS FETCH NEXT ${limit} ROWS ONLY`;
  }
  /** Primary-key ORDER BY captured during introspection, if any. */
  cachedOrderBy(table, schema) {
    const pk = this.pkCache?.get(`${schema}.${table}`);
    return pk && pk.length > 0 ? `ORDER BY ${pk.map((c) => this.escapeIdentifier(c)).join(", ")}` : void 0;
  }
  /**
   * Run a statement with SET STATISTICS PROFILE ON so the plan/profile rows
   * come back as a result set (P4 EXPLAIN).
   */
  async explainQuery(sql) {
    this.ensureConnected();
    const stmt = sql.trim().replace(/;\s*$/, "");
    return this.query(`SET STATISTICS PROFILE ON;
${stmt}`);
  }
  /**
   * Fast name listing for progressive tree loading (sys catalog only — the
   * dm_db_partition_stats / extended-properties hydration happens after).
   */
  async getTableNames(schema) {
    this.ensureConnected();
    const sch = schema || "dbo";
    const res = await this.query(`
      SELECT t.name, 0 AS is_view FROM sys.tables t
      JOIN sys.schemas s ON s.schema_id = t.schema_id AND s.name = ${this.escapeValue(sch)}
      UNION ALL
      SELECT v.name, 1 AS is_view FROM sys.views v
      JOIN sys.schemas s ON s.schema_id = v.schema_id AND s.name = ${this.escapeValue(sch)}
      ORDER BY 1
    `);
    return res.rows.map((row) => ({
      name: row[0],
      type: Number(row[1]) === 1 ? "view" : "table"
    }));
  }
  async getTables(schema) {
    this.ensureConnected();
    const sch = schema || "dbo";
    const res = await this.query(`
      SELECT
        t.name AS name,
        CASE WHEN t.is_view = 1 THEN 'view' ELSE 'table' END AS kind,
        ISNULL(p.row_count, 0) AS row_count,
        ISNULL(p.reserved_kb * 1024, 0) AS size_bytes,
        ISNULL(ep.value, '') AS comment
      FROM (
        SELECT name, 0 AS is_view, object_id, schema_id FROM sys.tables
        UNION ALL
        SELECT name, 1 AS is_view, object_id, schema_id FROM sys.views
      ) t
      JOIN sys.schemas s ON s.schema_id = t.schema_id AND s.name = ${this.escapeValue(sch)}
      LEFT JOIN (
        SELECT object_id,
               SUM(row_count) AS row_count,
               SUM(reserved_page_count) * 8 AS reserved_kb
        FROM sys.dm_db_partition_stats
        WHERE index_id IN (0, 1)
        GROUP BY object_id
      ) p ON p.object_id = t.object_id
      LEFT JOIN sys.extended_properties ep
        ON ep.major_id = t.object_id AND ep.minor_id = 0 AND ep.name = 'MS_Description'
      ORDER BY t.name
    `);
    return res.rows.map((row) => ({
      name: row[0],
      schema: sch,
      type: row[1] === "view" ? "view" : "table",
      engine: void 0,
      rowCount: Number(row[2]) || void 0,
      dataSize: Number(row[3]) || void 0,
      comment: row[4] || void 0
    }));
  }
  async getColumns(table, schema) {
    this.ensureConnected();
    const sch = schema || "dbo";
    const res = await this.query(`
      SELECT
        c.name,
        ty.name AS type_name,
        c.is_nullable,
        dc.definition,
        c.is_identity,
        c.precision,
        c.scale,
        c.max_length,
        ep.value AS comment,
        c.column_id
      FROM sys.columns c
      JOIN sys.tables t ON t.object_id = c.object_id
      JOIN sys.schemas s ON s.schema_id = t.schema_id AND s.name = ${this.escapeValue(sch)}
      JOIN sys.types ty ON ty.user_type_id = c.user_type_id
      LEFT JOIN sys.default_constraints dc ON dc.parent_object_id = c.object_id AND dc.parent_column_id = c.column_id
      LEFT JOIN sys.extended_properties ep ON ep.major_id = c.object_id AND ep.minor_id = c.column_id AND ep.name = 'MS_Description'
      WHERE t.name = ${this.escapeValue(table)}
      ORDER BY c.column_id
    `);
    return res.rows.map((row) => ({
      name: row[0],
      type: row[1],
      normalizedType: normalizeSqlType(row[1]),
      nullable: row[2] === true,
      defaultValue: row[3] ?? null,
      isPrimaryKey: false,
      isAutoIncrement: row[4] === true,
      isUnique: false,
      precision: row[5] === null || row[5] === void 0 ? void 0 : Number(row[5]),
      scale: row[6] === null || row[6] === void 0 ? void 0 : Number(row[6]),
      maxLength: row[7] === null || row[7] === void 0 ? void 0 : Number(row[7]),
      comment: row[8] || void 0,
      ordinalPosition: Number(row[9]) || 0
    }));
  }
  async getIndexes(table, schema) {
    this.ensureConnected();
    const sch = schema || "dbo";
    const res = await this.query(`
      SELECT
        i.name,
        i.is_unique,
        i.type_desc,
        STUFF((
          SELECT ',' + c.name
          FROM sys.index_columns ic
          JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
          WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0
          ORDER BY ic.key_ordinal
          FOR XML PATH('')
        ), 1, 1, '') AS columns
      FROM sys.indexes i
      JOIN sys.tables t ON t.object_id = i.object_id
      JOIN sys.schemas s ON s.schema_id = t.schema_id AND s.name = ${this.escapeValue(sch)}
      WHERE t.name = ${this.escapeValue(table)} AND i.name IS NOT NULL
      ORDER BY i.index_id
    `);
    return res.rows.map((row) => ({
      name: row[0],
      columns: (row[3] || "").split(",").filter(Boolean),
      unique: row[1] === true,
      type: row[2] || "INDEX"
    }));
  }
  async getForeignKeys(table, schema) {
    this.ensureConnected();
    const sch = schema || "dbo";
    const res = await this.query(`
      SELECT
        fk.name,
        STUFF((
          SELECT ',' + pc.name
          FROM sys.foreign_key_columns fkc
          JOIN sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id
          WHERE fkc.constraint_object_id = fk.object_id
          ORDER BY fkc.constraint_column_id
          FOR XML PATH('')
        ), 1, 1, '') AS columns,
        OBJECT_NAME(fk.referenced_object_id) AS ref_table,
        STUFF((
          SELECT ',' + rc.name
          FROM sys.foreign_key_columns fkc
          JOIN sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id
          WHERE fkc.constraint_object_id = fk.object_id
          ORDER BY fkc.constraint_column_id
          FOR XML PATH('')
        ), 1, 1, '') AS ref_columns
      FROM sys.foreign_keys fk
      JOIN sys.tables t ON t.object_id = fk.parent_object_id
      JOIN sys.schemas s ON s.schema_id = t.schema_id AND s.name = ${this.escapeValue(sch)}
      WHERE t.name = ${this.escapeValue(table)}
      ORDER BY fk.name
    `);
    return res.rows.map((row) => ({
      name: row[0],
      columns: (row[1] || "").split(",").filter(Boolean),
      referencedTable: row[2],
      referencedColumns: (row[3] || "").split(",").filter(Boolean),
      onDelete: "",
      onUpdate: ""
    }));
  }
  async getPrimaryKey(table, schema) {
    this.ensureConnected();
    const sch = schema || "dbo";
    const res = await this.query(`
      SELECT c.name
      FROM sys.key_constraints kc
      JOIN sys.index_columns ic ON ic.object_id = kc.parent_object_id AND ic.index_id = kc.unique_index_id
      JOIN sys.columns c ON c.object_id = kc.parent_object_id AND c.column_id = ic.column_id
      JOIN sys.tables t ON t.object_id = kc.parent_object_id
      JOIN sys.schemas s ON s.schema_id = t.schema_id AND s.name = ${this.escapeValue(sch)}
      WHERE kc.type = 'PK' AND t.name = ${this.escapeValue(table)}
      ORDER BY ic.key_ordinal
    `);
    const columns = res.rows.map((row) => row[0]);
    if (columns.length > 0) {
      this.pkCache.set(`${sch}.${table}`, columns);
    }
    return columns;
  }
  // ── Database operations ──
  async switchDatabase(database) {
    this.ensureConnected();
    await this.query(`USE ${this.escapeIdentifier(database)}`);
    this.currentDb = database;
  }
  async getServerInfo() {
    this.ensureConnected();
    const res = await this.query(`
      SELECT
        @@VERSION AS v,
        CAST(SERVERPROPERTY('ProductLevel') AS NVARCHAR(64)) AS level,
        (SELECT COUNT(*) FROM sys.dm_exec_sessions WHERE is_user_process = 1) AS sessions
    `);
    const row = res.rows[0];
    return {
      version: (row?.[0] || "").split("\n")[0] || "unknown",
      platform: row?.[1] || void 0,
      currentConnections: row?.[2] === null || row?.[2] === void 0 ? void 0 : Number(row[2])
    };
  }
  async getCurrentDatabase() {
    if (!this._isConnected) {
      return "";
    }
    const res = await this.query("SELECT DB_NAME()");
    return res.rows[0]?.[0] || "";
  }
  async getCurrentSchema() {
    if (!this._isConnected) {
      return void 0;
    }
    const res = await this.query("SELECT SCHEMA_NAME()");
    return res.rows[0]?.[0] || void 0;
  }
  /**
   * T-SQL pagination clause. OFFSET/FETCH requires ORDER BY — the grid is
   * expected to sort by primary key before appending this clause.
   */
  paginationSQL(limit, offset) {
    return `OFFSET ${offset} ROWS FETCH NEXT ${limit} ROWS ONLY`;
  }
  escapeIdentifier(name) {
    return `[${name.replace(/\]/g, "]]")}]`;
  }
  escapeValue(value) {
    if (value === null || value === void 0) {
      return "NULL";
    }
    if (typeof value === "number") {
      return String(value);
    }
    if (typeof value === "boolean") {
      return value ? "1" : "0";
    }
    if (value instanceof Date) {
      return `'${value.toISOString()}'`;
    }
    return `N'${String(value).replace(/'/g, "''")}'`;
  }
  // ── Private helpers ──
  buildPoolConfig(config) {
    const options = {
      encrypt: driverSettingOrOption("mssql.encrypt", config.options?.encrypt, true) !== false,
      trustServerCertificate: driverSettingOrOption("mssql.trustServerCertificate", config.options?.trustServerCertificate, false) === true
    };
    const authType = String(config.options?.authentication ?? "");
    let authentication;
    if (authType === "ntlm") {
      options.domain = String(config.options?.domain ?? "");
      authentication = {
        type: "ntlm",
        options: {
          domain: String(config.options?.domain ?? ""),
          userName: config.username,
          password: config.password || ""
        }
      };
    } else if (authType.startsWith("azure-active-directory")) {
      authentication = {
        type: authType,
        options: {
          clientId: String(config.options?.clientId ?? ""),
          clientSecret: String(config.options?.clientSecret ?? ""),
          tenantId: String(config.options?.tenantId ?? "")
        }
      };
    }
    return {
      server: config.host,
      port: config.port || 1433,
      user: config.username,
      password: config.password || "",
      database: config.database || void 0,
      connectionTimeout: 1e4,
      requestTimeout: driverSettingOrOption("mssql.requestTimeout", config.options?.requestTimeout, 3e4),
      options,
      ...authentication ? { authentication } : {}
    };
  }
};
function splitBatches(sql) {
  return sql.split(/^\s*GO\s*$/gim).map((batch) => batch.trim()).filter(Boolean);
}
function normalizeCell(value) {
  if (value === null || value === void 0) {
    return null;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Buffer.isBuffer(value)) {
    return `0x${value.toString("hex").slice(0, 256)}`;
  }
  if (typeof value === "object") {
    return JSON.stringify(value);
  }
  return value;
}
function inferNormalizedType3(value) {
  if (typeof value === "number") {
    return Number.isInteger(value) ? "integer" /* Integer */ : "float" /* Float */;
  }
  if (typeof value === "boolean") {
    return "boolean" /* Boolean */;
  }
  if (value instanceof Date) {
    return "datetime" /* DateTime */;
  }
  return "string" /* String */;
}
function normalizeSqlType(typeName) {
  switch (typeName) {
    case "bigint":
    case "int":
    case "smallint":
    case "tinyint":
    case "bit":
      return "integer" /* Integer */;
    case "decimal":
    case "numeric":
    case "money":
    case "smallmoney":
      return "decimal" /* Decimal */;
    case "float":
    case "real":
      return "float" /* Float */;
    case "date":
      return "date" /* Date */;
    case "datetime":
    case "datetime2":
    case "smalldatetime":
    case "datetimeoffset":
      return "datetime" /* DateTime */;
    case "time":
      return "time" /* Time */;
    case "uniqueidentifier":
      return "uuid" /* UUID */;
    case "varbinary":
    case "binary":
    case "image":
    case "timestamp":
      return "binary" /* Binary */;
    case "xml":
      return "json" /* JSON */;
    case "char":
    case "nchar":
    case "varchar":
    case "nvarchar":
    case "text":
    case "ntext":
      return "string" /* String */;
    default:
      return "unknown" /* Unknown */;
  }
}

// daemon/src/core/drivers/RedisDriver.ts
import Redis from "ioredis";

// daemon/src/core/redisCommands.ts
var REDIS_READ = /* @__PURE__ */ new Set([
  "GET",
  "MGET",
  "STRLEN",
  "HGET",
  "HGETALL",
  "HMGET",
  "HLEN",
  "HKEYS",
  "HVALS",
  "LRANGE",
  "LLEN",
  "LINDEX",
  "SMEMBERS",
  "SSCAN",
  "SCARD",
  "SISMEMBER",
  "ZRANGE",
  "ZRANGEBYSCORE",
  "ZSCORE",
  "ZCARD",
  "ZCOUNT",
  "ZRANK",
  "ZREVRANK",
  "SCAN",
  "TYPE",
  "TTL",
  "PTTL",
  "EXISTS",
  "DBSIZE",
  "INFO",
  "PING",
  "MEMORY",
  "RANDOMKEY",
  "OBJECT",
  "GETBIT",
  "BITCOUNT",
  "BITFIELD",
  "HSCAN",
  "LSCAN",
  "ZSCAN",
  "HSTRLEN",
  "GEOHASH",
  "GEOPOS",
  "GEODIST",
  "GEORADIUS",
  "GEORADIUSBYMEMBER",
  "XINFO",
  "XLEN",
  "XRANGE",
  "XREVRANGE"
]);
var REDIS_WRITE = /* @__PURE__ */ new Set([
  "SET",
  "MSET",
  "SETNX",
  "GETSET",
  "SETEX",
  "PSETEX",
  "APPEND",
  "INCR",
  "INCRBY",
  "DECR",
  "DECRBY",
  "INCRBYFLOAT",
  "HSET",
  "HMSET",
  "HDEL",
  "HINCRBY",
  "HINCRBYFLOAT",
  "LPUSH",
  "RPUSH",
  "LPOP",
  "RPOP",
  "LSET",
  "LREM",
  "LTRIM",
  "LINSERT",
  "RPOPLPUSH",
  "SADD",
  "SREM",
  "SMOVE",
  "ZADD",
  "ZINCRBY",
  "ZREM",
  "ZREMRANGEBYRANK",
  "ZREMRANGEBYSCORE",
  "EXPIRE",
  "PEXPIRE",
  "EXPIREAT",
  "PEXPIREAT",
  "PERSIST",
  "RENAME",
  "RENAMENX",
  "UNLINK",
  "DEL",
  "SETBIT",
  "BITOP",
  "GEOADD",
  "XADD",
  "XTRIM",
  "XDEL",
  "XACK",
  "XGROUP",
  "XREADGROUP"
]);
var REDIS_DANGER = /* @__PURE__ */ new Set([
  "FLUSHALL",
  "FLUSHDB",
  "SHUTDOWN",
  "CONFIG",
  "DEBUG",
  "KEYS",
  "MIGRATE",
  "SLAVEOF",
  "REPLICAOF",
  "MONITOR",
  "SUBSCRIBE",
  "PUBLISH",
  "MODULE",
  "SWAPDB",
  "FAILOVER",
  "RESET"
]);
function classifyRedisCommand(line) {
  const trimmed = line.trim();
  if (!trimmed) {
    return "other";
  }
  const cmd = trimmed.split(/\s+/)[0].toUpperCase();
  if (REDIS_DANGER.has(cmd)) {
    return "danger";
  }
  if (REDIS_WRITE.has(cmd)) {
    return "write";
  }
  if (REDIS_READ.has(cmd)) {
    return "read";
  }
  return "write";
}
function splitRedisCommands(text) {
  return text.split("\n").map((l) => l.trim()).filter((l) => l.length > 0 && !l.startsWith("#"));
}

// daemon/src/core/drivers/redisTableEncoding.ts
var GROUP_TO_TYPE = {
  Strings: "string",
  Hashes: "hash",
  Lists: "list",
  Sets: "set",
  ZSets: "zset",
  Streams: "stream",
  Other: "other"
};
function redisTypeFromGroup(group) {
  return GROUP_TO_TYPE[group];
}
function decodeRedisKeyTable(table) {
  if (!table.startsWith("rk:")) {
    return null;
  }
  try {
    const dec = b64urlDecode(table.slice(3));
    const idx = dec.indexOf("\0");
    if (idx < 0) {
      return null;
    }
    return { type: dec.slice(0, idx), key: dec.slice(idx + 1) };
  } catch {
    return null;
  }
}
function b64urlDecode(s) {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - s.length % 4);
  const b = s.replace(/-/g, "+").replace(/_/g, "/") + pad;
  return Buffer.from(b, "base64").toString("utf8");
}

// daemon/src/core/drivers/RedisDriver.ts
var RedisDriver = class extends BaseDriver {
  driverType = "redis";
  client = null;
  currentDbIndex = 0;
  // ── Connection lifecycle ──
  async connect(config) {
    const client = this.createClient(config);
    this.client = client;
    const dbIndex = this.parseDbIndex(config.database);
    this.currentDbIndex = dbIndex;
    const mode = config.options?.redisMode;
    if (mode !== "cluster") {
      await this.client.select(dbIndex);
    }
    this._config = config;
    this._isConnected = true;
    Logger.getInstance().logInfo(`[redis] connected to ${config.host}:${config.port} db${dbIndex} (${mode || "standalone"})`);
  }
  async disconnect() {
    if (this.client) {
      const client = this.client;
      this.client = null;
      try {
        await client.quit();
      } catch {
        try {
          await client.disconnect();
        } catch {
        }
      }
    }
    this._isConnected = false;
    this._config = null;
  }
  async testConnection(config) {
    const probe = this.createClient(config, true);
    try {
      const pong = await probe.ping();
      if (pong !== "PONG") {
        return { success: false, message: `Unexpected PING response: ${pong}` };
      }
      const info = await probe.info("server");
      const version = this.parseInfoField(info, "redis_version") || "unknown";
      return {
        success: true,
        message: `Connected: Redis ${version}`,
        serverInfo: { version: `Redis ${version}` }
      };
    } catch (err) {
      return {
        success: false,
        message: err instanceof Error ? err.message : String(err)
      };
    } finally {
      try {
        await probe.quit();
      } catch {
        try {
          await probe.disconnect();
        } catch {
        }
      }
    }
  }
  // ── Query execution ──
  async query(sql, _params) {
    this.ensureConnected();
    const start = performance.now();
    const lines = splitRedisCommands(sql);
    if (lines.length === 0) {
      throw new Error("Empty command");
    }
    let last = null;
    const messages = [];
    for (const line of lines) {
      const res = await this.execLine(line);
      last = res;
      if (res.messages.length) {
        messages.push(...res.messages);
      }
    }
    const result = last;
    result.executionTime = Math.round(performance.now() - start);
    if (messages.length && result.messages.length === 0) {
      result.messages = messages;
    }
    Logger.getInstance().logSQL(`[redis] ${lines.join(" | ")}`, result.executionTime);
    return result;
  }
  /** Redis scripts split by line, not by semicolon. */
  async queryMultiple(sql) {
    this.ensureConnected();
    const lines = splitRedisCommands(sql);
    const results = [];
    for (const line of lines) {
      results.push(await this.execLine(line));
    }
    return results;
  }
  async cancelQuery() {
  }
  // ── Schema introspection ──
  async getDatabases() {
    this.ensureConnected();
    const info = await this.client.config("GET", "databases");
    const raw = Array.isArray(info) ? info[1] : info?.databases;
    const count = parseInt(String(raw ?? "16"), 10) || 16;
    const databases = [];
    for (let i = 0; i < count; i++) {
      databases.push({ name: `db${i}` });
    }
    return databases;
  }
  async getSchemas() {
    return [];
  }
  async getTables(_schema) {
    this.ensureConnected();
    const counts = await this.scanTypeCounts();
    const order = [
      { name: "Strings", key: "string" },
      { name: "Hashes", key: "hash" },
      { name: "Lists", key: "list" },
      { name: "Sets", key: "set" },
      { name: "ZSets", key: "zset" },
      { name: "Streams", key: "stream" },
      { name: "Other", key: "other" }
    ];
    return order.map((g) => ({
      name: g.name,
      type: "table",
      rowCount: counts.get(g.key) ?? 0,
      comment: `Redis ${g.key} keys (approximate, SCAN-based)`
    }));
  }
  /** Columns for a key-type group (the "table"). */
  async getColumns(table, _schema) {
    const fixed = {
      Strings: [this.keyCol(), this.col("value", "string" /* String */, false), this.col("ttl", "integer" /* Integer */, true), this.col("bytes", "integer" /* Integer */, true)],
      Hashes: [this.keyCol(), this.col("field", "string" /* String */, false), this.col("value", "string" /* String */, false), this.col("ttl", "integer" /* Integer */, true)],
      Lists: [this.keyCol(), this.col("index", "integer" /* Integer */, false), this.col("value", "string" /* String */, false), this.col("ttl", "integer" /* Integer */, true)],
      Sets: [this.keyCol(), this.col("member", "string" /* String */, false), this.col("ttl", "integer" /* Integer */, true)],
      ZSets: [this.keyCol(), this.col("member", "string" /* String */, false), this.col("score", "float" /* Float */, false), this.col("ttl", "integer" /* Integer */, true)],
      Streams: [this.keyCol(), this.col("id", "string" /* String */, false), this.col("fields", "json" /* JSON */, false), this.col("ttl", "integer" /* Integer */, true)],
      Other: [this.keyCol(), this.col("type", "string" /* String */, false), this.col("value", "string" /* String */, false), this.col("ttl", "integer" /* Integer */, true)]
    };
    return fixed[table] ?? [this.keyCol(), this.col("value", "string" /* String */, false)];
  }
  async getIndexes() {
    return [];
  }
  async getForeignKeys() {
    return [];
  }
  async getPrimaryKey() {
    return [];
  }
  // ── Database operations ──
  async switchDatabase(database) {
    this.ensureConnected();
    const idx = this.parseDbIndex(database);
    await this.client.select(idx);
    this.currentDbIndex = idx;
  }
  async getServerInfo() {
    this.ensureConnected();
    const info = await this.client.info();
    const version = this.parseInfoField(info, "redis_version") || "unknown";
    const usedMemory = this.parseInfoField(info, "used_memory");
    return {
      version: `Redis ${version}`,
      uptime: this.parseInfoField(info, "uptime_in_seconds") ? parseInt(this.parseInfoField(info, "uptime_in_seconds"), 10) : void 0,
      maxConnections: void 0,
      currentConnections: this.parseInfoField(info, "connected_clients") ? parseInt(this.parseInfoField(info, "connected_clients"), 10) : void 0
    };
  }
  async getCurrentDatabase() {
    return `db${this.currentDbIndex}`;
  }
  async getCurrentSchema() {
    return void 0;
  }
  // ── Utilities ──
  escapeIdentifier(name) {
    return name;
  }
  escapeValue(value) {
    return value === null || value === void 0 ? "" : String(value);
  }
  paginationSQL() {
    return "";
  }
  // ── Redis grid data APIs (SchemaTree + DataGrid) ──
  /** Columns for the key-list grid (group view). */
  getKeyListColumns() {
    const columns = [
      this.header("key", "string" /* String */),
      this.header("type", "string" /* String */),
      this.header("ttl", "integer" /* Integer */),
      this.header("size", "integer" /* Integer */)
    ];
    columns[0].isPrimaryKey = true;
    columns[0].nullable = false;
    return { columns, primaryKey: "key" };
  }
  /** Columns for the entry grid of a single key. */
  getEntryColumns(type) {
    const ttlCol = () => this.header("ttl", "integer" /* Integer */);
    switch (type) {
      case "string":
        return [this.header("key", "string" /* String */), this.header("value", "string" /* String */), ttlCol()];
      case "hash":
        return [this.header("field", "string" /* String */), this.header("value", "string" /* String */), ttlCol()];
      case "list":
        return [this.header("index", "integer" /* Integer */), this.header("value", "string" /* String */), ttlCol()];
      case "set":
        return [this.header("member", "string" /* String */), ttlCol()];
      case "zset":
        return [this.header("member", "string" /* String */), this.header("score", "float" /* Float */), ttlCol()];
      case "stream":
        return [this.header("id", "string" /* String */), this.header("fields", "json" /* JSON */), ttlCol()];
      default:
        return [this.header("key", "string" /* String */), this.header("value", "string" /* String */), ttlCol()];
    }
  }
  /** PK column name for the entry grid of a given type. */
  entryPkColumn(type) {
    switch (type) {
      case "string":
        return "key";
      case "hash":
        return "field";
      case "list":
        return "index";
      case "set":
      case "zset":
        return "member";
      case "stream":
        return "id";
      default:
        return "key";
    }
  }
  /**
   * List keys of a type group (SCAN TYPE, paginated). Returns a QueryResult
   * whose rows are [key, type, ttl, size].
   */
  async getKeyList(group, page = 0, pageSize = 100, filter) {
    this.ensureConnected();
    const redisType = redisTypeFromGroup(group);
    const match = filter && filter.trim() ? filter.trim() : "*";
    const need = page * pageSize + pageSize + 1;
    const seen = /* @__PURE__ */ new Set();
    const keys = [];
    let cursor = "0";
    let guard = 0;
    do {
      const res = redisType && redisType !== "other" ? await this.client.scan(cursor, "MATCH", match, "COUNT", pageSize + 1, "TYPE", redisType) : await this.client.scan(cursor, "MATCH", match, "COUNT", pageSize + 1);
      cursor = res[0];
      for (const k of res[1]) {
        if (!seen.has(k)) {
          seen.add(k);
          keys.push(k);
        }
      }
      guard++;
    } while (cursor !== "0" && keys.length < need && guard < 1e3);
    let filtered = keys;
    if (group === "Other") {
      const pipe2 = this.client.pipeline();
      for (const k of keys) {
        pipe2.type(k);
      }
      const types2 = await pipe2.exec() ?? [];
      const MAIN = /* @__PURE__ */ new Set(["string", "hash", "list", "set", "zset", "stream"]);
      filtered = keys.filter((k, i) => {
        const t = types2[i]?.[1];
        return !!t && !MAIN.has(String(t));
      });
    }
    const start = page * pageSize;
    const pageKeys = filtered.slice(start, start + pageSize + 1);
    const hasMore = filtered.length > start + pageSize;
    const pipe = this.client.pipeline();
    for (const k of pageKeys) {
      pipe.ttl(k);
      pipe.type(k);
      pipe.strlen(k);
    }
    const out = await pipe.exec() ?? [];
    const rows = pageKeys.map((k, i) => {
      const ttl = out[i * 3]?.[1];
      const type = out[i * 3 + 1]?.[1] ?? redisType ?? "unknown";
      const size = out[i * 3 + 2]?.[1];
      return [k, String(type), typeof ttl === "number" ? ttl : -1, typeof size === "number" ? size : 0];
    });
    const { columns } = this.getKeyListColumns();
    return {
      hasMore,
      result: { columns, rows, affectedRows: 0, executionTime: 0, truncated: false, messages: hasMore ? ["SCAN-based approximate pagination"] : [] }
    };
  }
  /** List entries of a single key (entry grid). */
  async getEntryList(type, key, page = 0, pageSize = 100) {
    this.ensureConnected();
    const columns = this.getEntryColumns(type);
    const ttl = await this.client.ttl(key).catch(() => -1);
    const count = pageSize + 1;
    if (type === "string") {
      const raw = await this.client.get(key);
      const preview = raw == null ? "" : this.truncate(String(raw));
      const size = raw == null ? 0 : Buffer.byteLength(raw);
      return {
        hasMore: false,
        result: { columns, rows: raw == null ? [] : [[key, preview, ttl, size]], affectedRows: 0, executionTime: 0, truncated: !!raw && raw.length > this.previewBytes(), messages: [] }
      };
    }
    if (type === "hash") {
      const len = await this.client.hlen(key);
      const capped = len > 1e3 ? 1e3 : len;
      const res = await this.client.hscan(key, 0, "COUNT", Math.max(count, capped));
      const pairs = this.pairsFromFlat(res[1]).slice(0, count);
      const rows = pairs.map(([f, v]) => [f, this.truncate(v), ttl]);
      return { hasMore: res[0] !== "0" || len > count, result: { columns, rows, affectedRows: 0, executionTime: 0, truncated: len > count, messages: len > count ? [`HASH truncated to ${count} of ${len} fields`] : [] } };
    }
    if (type === "list") {
      const start = page * pageSize;
      const arr = await this.client.lrange(key, start, start + pageSize);
      const rows = arr.map((v, i) => [start + i, this.truncate(v), ttl]);
      return { hasMore: arr.length > pageSize, result: { columns, rows, affectedRows: 0, executionTime: 0, truncated: false, messages: [] } };
    }
    if (type === "set") {
      const members = await this.client.smembers(key);
      const slice = members.slice(page * pageSize, page * pageSize + count);
      const rows = slice.map((m) => [m, ttl]);
      return { hasMore: members.length > page * pageSize + pageSize, result: { columns, rows, affectedRows: 0, executionTime: 0, truncated: false, messages: [] } };
    }
    if (type === "zset") {
      const start = page * pageSize;
      const flat = await this.client.zrange(key, start, start + pageSize, "WITHSCORES");
      const rows = [];
      for (let i = 0; i + 1 < flat.length; i += 2) {
        rows.push([flat[i], flat[i + 1], ttl]);
      }
      return { hasMore: flat.length > pageSize * 2, result: { columns, rows, affectedRows: 0, executionTime: 0, truncated: false, messages: [] } };
    }
    if (type === "stream") {
      const entries = await this.client.xrange(key, "-", "+", "COUNT", count);
      const rows = entries.slice(0, count).map((e) => {
        const fields = this.streamFields(e);
        return [e.id, JSON.stringify(fields), ttl];
      });
      return { hasMore: entries.length > pageSize, result: { columns, rows, affectedRows: 0, executionTime: 0, truncated: false, messages: [] } };
    }
    return { hasMore: false, result: { columns, rows: [], affectedRows: 0, executionTime: 0, truncated: false, messages: [] } };
  }
  /** Translate grid edits into Redis commands. Mirrors the SQL saveChanges flow. */
  async applyRedisEdits(table, changedRows, columns) {
    this.ensureConnected();
    const decoded = decodeRedisKeyTable(table);
    if (!decoded) {
      const keyIdx = columns.indexOf("key");
      const ttlIdx = columns.indexOf("ttl");
      for (const row of changedRows) {
        const k = row.original?.[keyIdx] ?? row.data?.[keyIdx];
        if (!k) {
          continue;
        }
        if (row.status === "deleted") {
          await this.client.unlink(k);
        } else if (row.status === "modified" && ttlIdx >= 0 && (row.changedCols ?? []).includes(ttlIdx)) {
          const newTtl = Number(row.data[ttlIdx]);
          if (newTtl === -1 || newTtl <= 0) {
            await this.client.persist(k);
          } else {
            await this.client.expire(k, newTtl);
          }
        }
      }
      return;
    }
    const { type, key } = decoded;
    const pkCol = this.entryPkColumn(type);
    const pkIdx = columns.indexOf(pkCol);
    const valueIdx = columns.indexOf("value");
    const scoreIdx = columns.indexOf("score");
    for (const row of changedRows) {
      const pkVal = row.data?.[pkIdx] ?? row.original?.[pkIdx];
      if (pkVal == null) {
        continue;
      }
      if (row.status === "deleted") {
        const orig = row.original?.[pkIdx];
        if (type === "hash") {
          await this.client.hdel(key, orig);
        } else if (type === "list") {
          await this.client.lrem(key, 1, row.original?.[valueIdx] ?? orig);
        } else if (type === "set") {
          await this.client.srem(key, orig);
        } else if (type === "zset") {
          await this.client.zrem(key, orig);
        } else if (type === "string") {
          await this.client.unlink(key);
        }
        continue;
      }
      if (type === "hash") {
        await this.client.hset(key, pkVal, String(row.data?.[valueIdx] ?? ""));
      } else if (type === "list") {
        await this.client.lset(key, Number(pkVal), String(row.data?.[valueIdx] ?? ""));
      } else if (type === "set") {
        await this.client.sadd(key, pkVal);
      } else if (type === "zset") {
        await this.client.zadd(key, Number(row.data?.[scoreIdx] ?? 0), pkVal);
      } else if (type === "string") {
        await this.client.set(key, String(row.data?.[valueIdx] ?? ""), "KEEPTTL");
      }
    }
  }
  /** Export all keys (matching filter) as a plain JSON object for dump. */
  async exportKeys(filter, scanCount = 500) {
    this.ensureConnected();
    const match = filter && filter.trim() ? filter.trim() : "*";
    const out = {};
    let cursor = "0";
    let guard = 0;
    do {
      const res = await this.client.scan(cursor, "MATCH", match, "COUNT", scanCount);
      cursor = res[0];
      const keys = res[1];
      const pipe = this.client.pipeline();
      for (const k of keys) {
        pipe.type(k);
      }
      const types2 = await pipe.exec() ?? [];
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const type = String(types2[i]?.[1] ?? "string");
        const ttl = await this.client.ttl(k);
        const entry = { type, ttl };
        if (type === "string") {
          entry.value = await this.client.get(k);
        } else if (type === "hash") {
          entry.value = await this.client.hgetall(k);
        } else if (type === "list") {
          entry.value = await this.client.lrange(k, 0, -1);
        } else if (type === "set") {
          entry.value = await this.client.smembers(k);
        } else if (type === "zset") {
          entry.value = await this.client.zrange(k, 0, -1, "WITHSCORES");
        } else if (type === "stream") {
          entry.value = (await this.client.xrange(k, "-", "+")).map((e) => ({ id: e[0], fields: this.streamFields(e) }));
        } else {
          entry.value = await this.client.get(k);
        }
        out[k] = entry;
      }
      guard++;
    } while (cursor !== "0" && guard < 5e3);
    return out;
  }
  /** Import keys from an export object produced by exportKeys(). */
  async importKeys(data) {
    this.ensureConnected();
    let n = 0;
    for (const [key, entry] of Object.entries(data)) {
      const type = entry.type ?? "string";
      const value = entry.value;
      const ttl = entry.ttl;
      switch (type) {
        case "string":
          await this.client.set(key, value ?? "");
          break;
        case "hash":
          await this.client.del(key);
          if (value) {
            await this.client.hset(key, value);
          }
          break;
        case "list":
          await this.client.del(key);
          if (Array.isArray(value)) {
            for (const v of value) {
              await this.client.rpush(key, v);
            }
          }
          break;
        case "set":
          await this.client.del(key);
          if (Array.isArray(value)) {
            for (const v of value) {
              await this.client.sadd(key, v);
            }
          }
          break;
        case "zset":
          await this.client.del(key);
          if (Array.isArray(value)) {
            for (let i = 0; i + 1 < value.length; i += 2) {
              await this.client.zadd(key, Number(value[i + 1]), value[i]);
            }
          }
          break;
        case "stream":
          await this.client.del(key);
          if (Array.isArray(value)) {
            for (const e of value) {
              await this.client.xadd(key, e.id, ...this.flattenFields(e.fields));
            }
          }
          break;
        default:
          await this.client.set(key, String(value ?? ""));
      }
      if (typeof ttl === "number" && ttl > 0) {
        await this.client.expire(key, ttl);
      }
      n++;
    }
    return n;
  }
  setScanCount(n) {
    if (n > 0) {
      this.overrideScanCount = n;
    }
  }
  overrideScanCount;
  previewBytes() {
    return vscode_Setting("redis.maxValuePreview", 512);
  }
  truncate(v) {
    const max = this.previewBytes();
    return v.length > max ? `${v.slice(0, max)}\u2026` : v;
  }
  pairsFromFlat(flat) {
    const pairs = [];
    for (let i = 0; i + 1 < flat.length; i += 2) {
      pairs.push([String(flat[i]), String(flat[i + 1])]);
    }
    return pairs;
  }
  streamFields(e) {
    if (e && typeof e === "object" && e.message && typeof e.message === "object") {
      const out = {};
      for (const [k, v] of Object.entries(e.message)) {
        out[k] = String(v);
      }
      return out;
    }
    if (Array.isArray(e) && e.length >= 2 && Array.isArray(e[1])) {
      const out = {};
      const flat = e[1];
      for (let i = 0; i + 1 < flat.length; i += 2) {
        out[String(flat[i])] = String(flat[i + 1]);
      }
      return out;
    }
    return {};
  }
  flattenFields(fields) {
    const out = [];
    for (const [k, v] of Object.entries(fields ?? {})) {
      out.push(k, String(v));
    }
    return out;
  }
  // ── Private helpers ──
  async execLine(line) {
    const tokens = this.tokenize(line);
    if (tokens.length === 0) {
      throw new Error("Empty command");
    }
    const cmd = tokens[0];
    const upper = cmd.toUpperCase();
    const category = classifyRedisCommand(cmd);
    if (category === "danger") {
      throw new Error(`Command ${cmd} is blocked for safety.`);
    }
    const blocked = this.blockedCommands();
    if (blocked.has(upper)) {
      throw new Error(`Command ${cmd} is blocked by sqlens.redis.blockedCommands.`);
    }
    const args = tokens.slice(1);
    const raw = await this.client.call(upper, ...args);
    return this.formatReply(upper, args, raw);
  }
  formatReply(cmd, args, raw) {
    const empty = (msg) => ({
      columns: [],
      rows: [],
      affectedRows: 0,
      executionTime: 0,
      truncated: false,
      messages: [msg]
    });
    if (raw === null || raw === void 0) {
      return empty("(nil)");
    }
    if (typeof raw === "string") {
      const numeric = /^\d+$/.test(raw) ? parseInt(raw, 10) : NaN;
      if (!isNaN(numeric)) {
        return {
          columns: [{ ...this.header("value", "integer" /* Integer */) }],
          rows: [[numeric]],
          affectedRows: 0,
          executionTime: 0,
          truncated: false,
          messages: []
        };
      }
      return empty(raw);
    }
    if (typeof raw === "number" || typeof raw === "boolean") {
      return {
        columns: [{ ...this.header("value", "integer" /* Integer */) }],
        rows: [[raw === true ? 1 : raw === false ? 0 : raw]],
        affectedRows: 0,
        executionTime: 0,
        truncated: false,
        messages: []
      };
    }
    if (Buffer.isBuffer(raw)) {
      return {
        columns: [{ ...this.header("value", "string" /* String */) }],
        rows: [[raw.toString("utf8")]],
        affectedRows: 0,
        executionTime: 0,
        truncated: false,
        messages: []
      };
    }
    if (Array.isArray(raw)) {
      if (cmd === "HGETALL") {
        const rows2 = [];
        for (let i = 0; i + 1 < raw.length; i += 2) {
          rows2.push([raw[i], this.decode(raw[i + 1])]);
        }
        return {
          columns: [this.header("field", "string" /* String */), this.header("value", "string" /* String */)],
          rows: rows2,
          affectedRows: 0,
          executionTime: 0,
          truncated: false,
          messages: []
        };
      }
      if (cmd === "ZRANGE" && args.includes("WITHSCORES")) {
        const rows2 = [];
        for (let i = 0; i + 1 < raw.length; i += 2) {
          rows2.push([raw[i], this.decode(raw[i + 1])]);
        }
        return {
          columns: [this.header("member", "string" /* String */), this.header("score", "float" /* Float */)],
          rows: rows2,
          affectedRows: 0,
          executionTime: 0,
          truncated: false,
          messages: []
        };
      }
      const rows = raw.map((r) => [this.decode(r)]);
      return {
        columns: [this.header("value", "string" /* String */)],
        rows,
        affectedRows: 0,
        executionTime: 0,
        truncated: false,
        messages: []
      };
    }
    if (typeof raw === "object") {
      const entries = Object.entries(raw);
      const rows = entries.map(([k, v]) => [k, this.decode(v)]);
      return {
        columns: [this.header("field", "string" /* String */), this.header("value", "string" /* String */)],
        rows,
        affectedRows: 0,
        executionTime: 0,
        truncated: false,
        messages: []
      };
    }
    return empty(String(raw));
  }
  decode(v) {
    if (Buffer.isBuffer(v)) {
      return v.toString("utf8");
    }
    return v;
  }
  header(name, normalizedType) {
    return {
      name,
      type: name,
      normalizedType,
      nullable: true,
      isPrimaryKey: false,
      isAutoIncrement: false,
      defaultValue: null,
      rawType: name
    };
  }
  keyCol() {
    return {
      name: "key",
      type: "key",
      normalizedType: "string" /* String */,
      nullable: false,
      defaultValue: null,
      isPrimaryKey: true,
      isAutoIncrement: false,
      isUnique: true,
      ordinalPosition: 1
    };
  }
  col(name, normalizedType, nullable) {
    return {
      name,
      type: name,
      normalizedType,
      nullable,
      defaultValue: null,
      isPrimaryKey: false,
      isAutoIncrement: false,
      isUnique: false,
      ordinalPosition: 1
    };
  }
  /** Scan the whole db, counting keys per type. Bounded to avoid runaway scans. */
  async scanTypeCounts() {
    const counts = /* @__PURE__ */ new Map([
      ["string", 0],
      ["hash", 0],
      ["list", 0],
      ["set", 0],
      ["zset", 0],
      ["stream", 0],
      ["other", 0]
    ]);
    const scanCount = this.overrideScanCount ?? vscode_Setting("redis.scanCount", 100);
    const cap = 5e5;
    let cursor = "0";
    let examined = 0;
    try {
      do {
        const res = await this.client.scan(cursor, "COUNT", scanCount);
        cursor = res[0];
        const keys = res[1];
        if (keys.length === 0) {
          continue;
        }
        const pipeline = this.client.pipeline();
        for (const k of keys) {
          pipeline.type(k);
        }
        const results = await pipeline.exec();
        for (const r of results ?? []) {
          const type = Array.isArray(r) ? r[1] : void 0;
          const bucket = type && counts.has(type) ? type : "other";
          counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
        }
        examined += keys.length;
      } while (cursor !== "0" && examined < cap);
    } catch (err) {
      Logger.getInstance().logError(`[redis] scanTypeCounts failed: ${err}`);
    }
    return counts;
  }
  createClient(config, lazy = false) {
    const dbIndex = this.parseDbIndex(config.database);
    const useTls = config.options?.tls === true || config.options?.scheme === "rediss";
    const maxReconnect = vscode_Setting("mcp.maxReconnectAttempts", 3);
    const base = {
      host: config.host,
      port: config.port || 6379,
      db: dbIndex,
      password: config.password || void 0,
      username: config.username || void 0,
      lazyConnect: lazy,
      // Stop silent reconnect loops: give up after maxReconnectAttempts.
      retryStrategy: (times) => {
        if (times > maxReconnect) {
          return null;
        }
        return Math.min(times * 200, 2e3);
      }
    };
    if (useTls) {
      base.tls = {};
    }
    const mode = config.options?.redisMode;
    const nodes = config.options?.redisNodes;
    const sentinelName = config.options?.redisSentinelName;
    if (mode === "cluster" && Array.isArray(nodes) && nodes.length > 0) {
      return new Redis.Cluster(
        nodes.map((n) => this.parseHostPort(n)),
        { redisOptions: { ...base, lazyConnect: lazy }, lazyConnect: lazy }
      );
    }
    if (mode === "sentinel" && Array.isArray(nodes) && nodes.length > 0 && sentinelName) {
      return new Redis({ ...base, sentinels: nodes.map((n) => this.parseHostPort(n)), name: sentinelName });
    }
    return new Redis(base);
  }
  parseHostPort(s) {
    const [h, p] = s.split(":");
    return { host: h, port: p ? parseInt(p, 10) || 6379 : 6379 };
  }
  parseDbIndex(database) {
    const n = parseInt(database ?? "0", 10);
    if (isNaN(n) || n < 0) {
      return 0;
    }
    return n;
  }
  blockedCommands() {
    const list = vscode_Setting("redis.blockedCommands", []);
    return new Set(list.map((c) => c.toUpperCase()));
  }
  parseInfoField(info, field) {
    const m = new RegExp(`(?:^|\\r?\\n)${field}:(.+)(?:\\r?\\n|$)`).exec(info);
    return m ? m[1].trim() : void 0;
  }
  /** Tokenize a single command line, respecting single/double quotes. */
  tokenize(line) {
    const tokens = [];
    let cur = "";
    let quote = null;
    let hasToken = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quote) {
        if (ch === quote) {
          quote = null;
        } else if (ch === "\\" && quote === '"' && i + 1 < line.length) {
          cur += line[++i];
        } else {
          cur += ch;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        hasToken = true;
        continue;
      }
      if (ch === " " || ch === "	") {
        if (hasToken) {
          tokens.push(cur);
          cur = "";
          hasToken = false;
        }
        continue;
      }
      cur += ch;
      hasToken = true;
    }
    if (hasToken && cur.length > 0) {
      tokens.push(cur);
    }
    return tokens;
  }
};
function vscode_Setting(name, fallback) {
  try {
    const vscode = __require("vscode");
    const val = vscode.workspace.getConfiguration("sqlens").get(name, fallback);
    return val;
  } catch {
    return fallback;
  }
}

// daemon/src/core/drivers/DriverFactory.ts
var DriverFactory = class {
  static driverMap = {
    ["mysql" /* MySQL */]: MySQLDriver,
    ["mariadb" /* MariaDB */]: MySQLDriver,
    ["postgresql" /* PostgreSQL */]: PostgreSQLDriver,
    ["sqlite" /* SQLite */]: SQLiteDriver,
    ["redis" /* Redis */]: RedisDriver,
    ["clickhouse" /* ClickHouse */]: ClickHouseDriver,
    ["elasticsearch" /* Elasticsearch */]: ElasticsearchDriver,
    ["mongodb" /* MongoDB */]: MongoDBDriver,
    ["mssql" /* MSSQL */]: MSSQLDriver
  };
  static createDriver(type) {
    const DriverClass = this.driverMap[type];
    if (!DriverClass) {
      throw new Error(`Unsupported database type: ${type}. Supported: ${Object.keys(this.driverMap).join(", ")}`);
    }
    return new DriverClass();
  }
  static isSupported(type) {
    return type in this.driverMap;
  }
  static getSupportedTypes() {
    return Object.keys(this.driverMap);
  }
};

// daemon/src/core/connection/SharedConnectionFile.ts
import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path2 from "path";
var ENC_PREFIX = "enc:v1:";
function getSharedConnectionsFilePath() {
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || path2.join(os.homedir(), "AppData", "Roaming");
    return path2.join(appData, "sqlens", "connections.json");
  }
  return path2.join(os.homedir(), ".config", "sqlens", "connections.json");
}
function getKeyFilePath() {
  return path2.join(path2.dirname(getSharedConnectionsFilePath()), ".key");
}
function loadOrCreateKey() {
  const keyFile = getKeyFilePath();
  try {
    const hex = fs.readFileSync(keyFile, "utf8").trim();
    if (/^[0-9a-fA-F]{64}$/.test(hex)) {
      return Buffer.from(hex, "hex");
    }
  } catch {
  }
  const key = crypto.randomBytes(32);
  fs.mkdirSync(path2.dirname(keyFile), { recursive: true });
  fs.writeFileSync(keyFile, `${key.toString("hex")}
`, { mode: 384 });
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(keyFile, 384);
    } catch {
    }
  }
  return key;
}
function decryptSecret(value) {
  if (!value.startsWith(ENC_PREFIX)) {
    return value;
  }
  try {
    const parts = value.slice(ENC_PREFIX.length).split(":");
    if (parts.length !== 3) {
      return "";
    }
    const [ivB64, tagB64, dataB64] = parts;
    const decipher = crypto.createDecipheriv("aes-256-gcm", loadOrCreateKey(), Buffer.from(ivB64, "base64"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, "base64")), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}
function withSecrets(config, transform) {
  const next = { ...config, ssh: { ...config.ssh || {} } };
  if (typeof next.password === "string" && next.password) {
    next.password = transform(next.password);
  }
  if (typeof next.ssh.password === "string" && next.ssh.password) {
    next.ssh.password = transform(next.ssh.password);
  }
  if (typeof next.ssh.passphrase === "string" && next.ssh.passphrase && next.ssh.passphrase !== "<ask>") {
    next.ssh.passphrase = transform(next.ssh.passphrase);
  }
  return next;
}
function loadSharedConnections() {
  const file = getSharedConnectionsFilePath();
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed && Array.isArray(parsed.connections)) {
      return parsed.connections.map((c) => withSecrets(c, decryptSecret));
    }
  } catch {
  }
  return [];
}

// daemon/src/core/connection/SSHTunnelManager.ts
import * as net from "net";
import { Client as SSHClient } from "ssh2";
import * as fs2 from "fs";
import * as path3 from "path";
import * as os2 from "os";
function expandTilde(filepath) {
  if (filepath.startsWith("~/") || filepath === "~") {
    return path3.join(os2.homedir(), filepath.slice(1));
  }
  return filepath;
}
var SSHTunnelManager = class {
  tunnels = /* @__PURE__ */ new Map();
  /**
   * Create an SSH tunnel that forwards localPort → remoteHost:remotePort
   * through the SSH server.
   * 
   * @returns TunnelInfo with the local host/port to connect to
   */
  async createTunnel(connectionId, sshConfig, remoteHost, remotePort) {
    this.closeTunnel(connectionId);
    return new Promise((resolve2, reject) => {
      const sshClient = new SSHClient();
      let isResolved = false;
      const connectConfig = {
        host: sshConfig.host,
        port: sshConfig.port,
        username: sshConfig.username,
        readyTimeout: 15e3,
        keepaliveInterval: 1e4,
        keepaliveCountMax: 3
      };
      switch (sshConfig.authMethod) {
        case "password":
          connectConfig.password = sshConfig.password;
          Logger.getInstance().logInfo(`SSH Tunnel: Authenticating with password for ${sshConfig.username}@${sshConfig.host}`);
          break;
        case "privateKey": {
          const rawPath = sshConfig.privateKeyPath || "~/.ssh/id_rsa";
          const resolvedPath = expandTilde(rawPath);
          try {
            connectConfig.privateKey = fs2.readFileSync(resolvedPath);
            if (sshConfig.passphrase) {
              connectConfig.passphrase = sshConfig.passphrase;
            }
            Logger.getInstance().logInfo(`SSH Tunnel: Authenticating with key ${rawPath} for ${sshConfig.username}@${sshConfig.host}`);
          } catch (err) {
            const errorMsg = `Failed to read SSH private key: ${rawPath} (${resolvedPath})`;
            Logger.getInstance().logError(errorMsg, err);
            reject(new Error(errorMsg));
            return;
          }
          break;
        }
        case "agent":
          connectConfig.agent = process.env.SSH_AUTH_SOCK;
          Logger.getInstance().logInfo(`SSH Tunnel: Authenticating with SSH agent for ${sshConfig.username}@${sshConfig.host}`);
          break;
      }
      const server2 = net.createServer((socket) => {
        sshClient.forwardOut(
          socket.remoteAddress || "127.0.0.1",
          socket.remotePort || 0,
          remoteHost,
          remotePort,
          (err, stream) => {
            if (err) {
              Logger.getInstance().logError(`SSH Tunnel: Forwarding failed for ${remoteHost}:${remotePort}: ${err.message}`, err);
              socket.destroy();
              return;
            }
            socket.pipe(stream).pipe(socket);
            socket.on("error", () => stream.destroy());
            stream.on("error", () => socket.destroy());
          }
        );
      });
      server2.on("error", (err) => {
        sshClient.end();
        if (!isResolved) {
          isResolved = true;
          reject(new Error(`SSH tunnel server error: ${err.message}`));
        } else {
          Logger.getInstance().logError(`SSH Tunnel local server error: ${err.message}`, err);
        }
      });
      sshClient.on("ready", () => {
        Logger.getInstance().logInfo(`SSH Tunnel connection established to ${sshConfig.username}@${sshConfig.host}`);
        server2.listen(0, "127.0.0.1", () => {
          const addr = server2.address();
          const tunnelInfo = {
            localHost: "127.0.0.1",
            localPort: addr.port,
            close: () => {
              server2.close();
              sshClient.end();
              this.tunnels.delete(connectionId);
            }
          };
          this.tunnels.set(connectionId, tunnelInfo);
          isResolved = true;
          resolve2(tunnelInfo);
        });
      });
      sshClient.on("error", (err) => {
        server2.close();
        if (!isResolved) {
          isResolved = true;
          reject(new Error(`SSH connection error: ${err.message}`));
        } else {
          Logger.getInstance().logError(`SSH Tunnel connection error: ${err.message}`, err);
        }
      });
      sshClient.on("close", () => {
        server2.close();
        this.tunnels.delete(connectionId);
      });
      sshClient.connect(connectConfig);
    });
  }
  closeTunnel(connectionId) {
    const tunnel = this.tunnels.get(connectionId);
    if (tunnel) {
      tunnel.close();
    }
  }
  closeAll() {
    for (const [id] of this.tunnels) {
      this.closeTunnel(id);
    }
  }
  hasTunnel(connectionId) {
    return this.tunnels.has(connectionId);
  }
  getTunnel(connectionId) {
    return this.tunnels.get(connectionId);
  }
};

// daemon/src/services/connections.ts
var ConnectionService = class {
  active = /* @__PURE__ */ new Map();
  tunnels = new SSHTunnelManager();
  activeId;
  logger = Logger.getInstance();
  /** 读取配置文件中的全部连接，并标记连接状态。 */
  list() {
    const configs = loadSharedConnections();
    return configs.map((config) => this.toPublic(config));
  }
  /** 返回当前活动连接 id。 */
  getActiveId() {
    return this.activeId;
  }
  /** 设置活动连接，页面切换连接时调用。 */
  setActive(id) {
    if (!this.active.has(id)) {
      throw new Error(`Connection is not open: ${id}`);
    }
    this.activeId = id;
  }
  /**
   * 建立连接。已有连接直接复用，避免重复创建连接池。
   * SSH 隧道在连接前建立，并把驱动指向本地转发端口。
   */
  async connect(id) {
    const existing = this.active.get(id);
    if (existing?.driver.isConnected) {
      this.activeId = id;
      return { connection: this.toPublic(existing.config) };
    }
    const config = loadSharedConnections().find((item) => item.id === id);
    if (!config) {
      throw new Error(`Connection not found: ${id}`);
    }
    const driver = DriverFactory.createDriver(config.type);
    const runtimeConfig = {
      ...config,
      // 历史配置可能缺少 ssl、ssh 或 options，连接前统一补齐，避免展开 undefined。
      ssl: { ...config.ssl || {} },
      ssh: { ...config.ssh || {} },
      options: { ...config.options || {} },
      tags: [...config.tags || []]
    };
    let tunnel;
    if (config.ssh?.enabled) {
      tunnel = await this.tunnels.createTunnel(id, config.ssh, config.host, config.port);
      runtimeConfig.host = tunnel.localHost;
      runtimeConfig.port = tunnel.localPort;
      this.logger.logInfo(`SSH tunnel ready for ${config.name}: ${tunnel.localHost}:${tunnel.localPort}`);
    }
    try {
      await driver.connect(runtimeConfig);
    } catch (error) {
      tunnel?.close();
      this.logger.logError(`Failed to connect ${config.name}`, error);
      throw error;
    }
    const serverInfo = await driver.getServerInfo().catch(() => void 0);
    this.active.set(id, { config: runtimeConfig, driver, tunnel });
    this.activeId = id;
    this.logger.logInfo(`Connected ${config.name} (${config.type})`);
    return { connection: this.toPublic(config), serverInfo };
  }
  /** 断开连接并释放隧道。 */
  async disconnect(id) {
    const entry = this.active.get(id);
    if (!entry) {
      return;
    }
    try {
      await entry.driver.disconnect();
    } finally {
      entry.tunnel?.close();
      this.active.delete(id);
      if (this.activeId === id) {
        this.activeId = this.active.keys().next().value;
      }
      this.logger.logInfo(`Disconnected ${entry.config.name}`);
    }
  }
  /** 获取指定连接的驱动；省略 id 时使用活动连接。 */
  getDriver(id) {
    const key = id && id !== "current" ? id : this.activeId;
    if (!key) {
      throw new Error("No active connection. Open a connection first.");
    }
    const entry = this.active.get(key);
    if (!entry) {
      throw new Error(`Connection is not open: ${key}`);
    }
    return { id: key, config: entry.config, driver: entry.driver };
  }
  /** 列出连接上的数据库。 */
  async listDatabases(id) {
    return this.getDriver(id).driver.getDatabases();
  }
  /** 切换当前数据库。 */
  async useDatabase(id, database) {
    const entry = this.getDriver(id);
    this.activeId = entry.id;
    await entry.driver.switchDatabase(database);
    return { connectionId: entry.id, database };
  }
  /** 列出 schema。 */
  async listSchemas(id, database) {
    return this.getDriver(id).driver.getSchemas(database);
  }
  /** 列出表。 */
  async listTables(id, schema) {
    return this.getDriver(id).driver.getTables(schema);
  }
  /** 列出列。 */
  async listColumns(id, table, schema) {
    return this.getDriver(id).driver.getColumns(table, schema);
  }
  /** 关闭所有连接，daemon 退出前调用。 */
  async closeAll() {
    for (const id of [...this.active.keys()]) {
      await this.disconnect(id).catch(() => void 0);
    }
  }
  /** 把内部配置转换为不含凭据的页面数据结构。 */
  toPublic(config) {
    return {
      id: config.id,
      name: config.name,
      type: config.type,
      host: config.host,
      port: config.port,
      database: config.database,
      group: config.group,
      color: config.color,
      connected: this.active.get(config.id)?.driver.isConnected === true,
      active: this.activeId === config.id
    };
  }
};

// daemon/src/core/mcp/StatementClassifiers.ts
var SQL_READ = /^(select|show|describe|desc|explain|with|use|exists|check|values|table)\b/i;
var SQL_WRITE = /^(insert|update|delete|merge|replace|upsert|load)\b/i;
var SQL_DDL = /^(create|alter|drop|truncate|rename|grant|revoke|comment|vacuum|analyze|call|lock|set|optimize|attach|detach|kill|backup|restore)\b/i;
var SQL_DANGER = [
  // Destructive DDL stays refused even when auto-approve writes is enabled:
  // the point of that mode is INSERT/UPDATE/DELETE/ALTER, not dropping objects.
  { pattern: /^drop\b/i, reason: "DROP is refused for AI calls." },
  { pattern: /^truncate\b/i, reason: "TRUNCATE is refused for AI calls." },
  { pattern: /\binto\s+(outfile|dumpfile)\b/i, reason: "INTO OUTFILE/DUMPFILE is not allowed" },
  { pattern: /\bload_file\s*\(/i, reason: "LOAD_FILE is not allowed" },
  { pattern: /\bload_data\b/i, reason: "LOAD DATA is not allowed" },
  { pattern: /\bpg_read_file\b|\bpg_ls_dir\b|\bcopy\s+.*\bfrom\s+program\b/i, reason: "Server file access functions are not allowed" },
  { pattern: /\bsleep\s*\(|\bbenchmark\s*\(/i, reason: "Sleep/benchmark functions are not allowed" }
];
var sqlClassifier = {
  driverType: "sql",
  split: splitSqlStatements,
  classify(stmt) {
    const clean = stmt.trim();
    for (const { pattern, reason } of SQL_DANGER) {
      if (pattern.test(clean)) {
        return { text: stmt, category: "danger", reason };
      }
    }
    if (SQL_READ.test(clean)) {
      if (/^with\b/i.test(clean) && /\b(insert|update|delete)\b/i.test(
        clean.replace(/^with\b[\s\S]*?\bselect\b[\s\S]*?\)\s*/i, "")
      )) {
        return { text: stmt, category: "write" };
      }
      return { text: stmt, category: "read" };
    }
    if (SQL_WRITE.test(clean)) {
      return { text: stmt, category: "write" };
    }
    if (SQL_DDL.test(clean)) {
      return { text: stmt, category: "ddl" };
    }
    return { text: stmt, category: "ddl", reason: "Unrecognised statement \u2014 treated as DDL and refused." };
  }
};
var clickHouseClassifier = {
  driverType: "clickhouse",
  split: splitSqlStatements,
  classify(stmt) {
    const clean = stmt.trim();
    const upper = clean.toUpperCase();
    if (/^DROP\s+(DATABASE|TABLE|DICTIONARY)\b/i.test(clean)) {
      return { text: stmt, category: "danger", reason: "DROP DATABASE/TABLE is refused for AI calls." };
    }
    if (/^TRUNCATE\b/i.test(clean)) {
      return { text: stmt, category: "danger", reason: "TRUNCATE is refused for AI calls." };
    }
    if (/^ATTACH\b/i.test(clean) || /^DETACH\b/i.test(clean)) {
      return { text: stmt, category: "danger", reason: "ATTACH/DETACH is refused for AI calls." };
    }
    if (/^ALTER\s+TABLE[\s\S]*\bDELETE\s+WHERE\s+(1|true)\b/i.test(clean)) {
      return { text: stmt, category: "danger", reason: "ALTER ... DELETE WHERE 1 removes the whole table." };
    }
    if (/^ALTER\s+TABLE[\s\S]*\b(UPDATE|DELETE)\b/i.test(clean)) {
      return { text: stmt, category: "write", reason: "ClickHouse mutation (asynchronous, cannot be rolled back)." };
    }
    if (/^(SYSTEM|OPTIMIZE|KILL)\b/i.test(clean)) {
      return { text: stmt, category: "ddl", reason: "Administrative ClickHouse commands are refused for AI calls." };
    }
    return sqlClassifier.classify(stmt);
  }
};
var mssqlClassifier = {
  driverType: "mssql",
  split: splitSqlStatements,
  classify(stmt) {
    const clean = stmt.trim();
    if (/\bxp_cmdshell\b/i.test(clean)) {
      return { text: stmt, category: "danger", reason: "xp_cmdshell is refused." };
    }
    if (/^SHUTDOWN\b/i.test(clean)) {
      return { text: stmt, category: "danger", reason: "SHUTDOWN is refused." };
    }
    if (/\bsp_configure\b/i.test(clean)) {
      return { text: stmt, category: "danger", reason: "sp_configure is refused." };
    }
    if (/^TRUNCATE\s+TABLE\b/i.test(clean)) {
      return { text: stmt, category: "danger", reason: "TRUNCATE TABLE (no WHERE) is refused for AI calls." };
    }
    if (/^BULK\s+INSERT\b/i.test(clean)) {
      return { text: stmt, category: "danger", reason: "BULK INSERT is refused." };
    }
    if (/^DROP\s+(DATABASE|TABLE)\b/i.test(clean)) {
      return { text: stmt, category: "danger", reason: "DROP DATABASE/TABLE is refused for AI calls." };
    }
    if (/^(BACKUP|RESTORE)\b/i.test(clean)) {
      return { text: stmt, category: "danger", reason: "BACKUP/RESTORE is refused." };
    }
    if (/^KILL\b/i.test(clean)) {
      return { text: stmt, category: "danger", reason: "KILL is refused." };
    }
    if (/^SET\s+STATISTICS\b/i.test(clean)) {
      return { text: stmt, category: "read" };
    }
    return sqlClassifier.classify(stmt);
  }
};
var redisClassifier = {
  driverType: "redis",
  split: splitRedisCommands,
  classify(stmt) {
    const category = classifyRedisCommand(stmt);
    const command = stmt.trim().split(/\s+/)[0]?.toUpperCase() ?? "";
    if (category === "danger") {
      return { text: stmt, category: "danger", reason: `Command "${command}" is blocked (destructive / administrative).` };
    }
    return { text: stmt, category: category === "write" ? "write" : "read" };
  }
};
var ES_READ_PATHS = /\/(_search|_count|_msearch|_mget|_explain|_field_caps|_cat\/|_analyze|_validate)(\/|\?|$)/;
var ES_DANGER_PATHS = /\/(_delete_by_query|_close|_flush|_cache\/clear|_cluster\/|_reindex|_forcemerge|_shrink|_snapshot\/)/;
var elasticsearchClassifier = {
  driverType: "elasticsearch",
  split: splitEsRequests,
  classify(stmt) {
    const { method, path: path5 } = parseEsRequest(stmt);
    if (ES_DANGER_PATHS.test(path5)) {
      return { text: stmt, category: "danger", reason: `Endpoint "${path5}" is refused for AI calls.` };
    }
    if (method === "DELETE") {
      if (/_doc\//.test(path5)) {
        return { text: stmt, category: "write" };
      }
      return { text: stmt, category: "danger", reason: `DELETE ${path5} is refused for AI calls.` };
    }
    if (method === "GET" || method === "HEAD") {
      return { text: stmt, category: "read" };
    }
    if (method === "POST" && ES_READ_PATHS.test(path5)) {
      return { text: stmt, category: "read" };
    }
    if ((method === "POST" || method === "PUT") && /(_doc|_update|_bulk|_index|_create)\b/.test(path5)) {
      return { text: stmt, category: "write" };
    }
    if (method === "PUT") {
      return { text: stmt, category: "write", reason: "Index creation/update." };
    }
    return { text: stmt, category: "write", reason: "Unrecognised request \u2014 treated as write." };
  }
};
var MONGO_READ_METHODS = /* @__PURE__ */ new Set(["find", "findone", "countdocuments", "estimateddocumentcount", "distinct", "aggregate", "explain"]);
var MONGO_DANGER_METHODS = /* @__PURE__ */ new Set(["dropdatabase", "drop", "eval", "shutdownserver", "mapreduce"]);
var mongodbClassifier = {
  driverType: "mongodb",
  split: splitMongoStatements2,
  classify(stmt) {
    const clean = stmt.trim();
    const match = clean.match(/^db\s*\.\s*([A-Za-z0-9_$-]+)\s*\.\s*([A-Za-z0-9_$]+)\s*\(([\s\S]*)\)\s*$/);
    if (!match) {
      if (/^use\s+\S+$/i.test(clean)) {
        return { text: stmt, category: "read", reason: "Database context switch." };
      }
      return { text: stmt, category: "write", reason: "Unrecognised command \u2014 treated as write." };
    }
    const method = match[2].toLowerCase();
    const args = match[3];
    if (MONGO_DANGER_METHODS.has(method)) {
      return { text: stmt, category: "danger", reason: `Method "${match[2]}" is refused for AI calls.` };
    }
    if (method === "aggregate" && /\$(out|merge)\b/.test(args)) {
      return { text: stmt, category: "write", reason: "Aggregation pipeline writes via $out/$merge." };
    }
    if ((method === "deletemany" || method === "updatemany") && /^\s*\{\s*\}\s*(,|\)|$)/.test(args)) {
      return { text: stmt, category: "danger", reason: `"${match[2]}" with an empty filter affects the whole collection.` };
    }
    if (MONGO_READ_METHODS.has(method)) {
      return { text: stmt, category: "read" };
    }
    return { text: stmt, category: "write" };
  }
};
var REGISTRY = /* @__PURE__ */ new Map();
function register(classifier, ...types2) {
  for (const type of types2) {
    REGISTRY.set(type, classifier);
  }
}
register(sqlClassifier, "mysql", "mariadb", "postgresql", "sqlite");
register(clickHouseClassifier, "clickhouse");
register(mssqlClassifier, "mssql");
register(redisClassifier, "redis");
register(elasticsearchClassifier, "elasticsearch");
register(mongodbClassifier, "mongodb");
function getClassifier(driverType) {
  if (driverType && REGISTRY.has(driverType)) {
    return REGISTRY.get(driverType);
  }
  return sqlClassifier;
}
function splitSqlStatements(sql) {
  const statements = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let inLineComment = false;
  let inBlockComment = false;
  let inDollarQuote = null;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (inLineComment) {
      current += ch;
      if (ch === "\n") {
        inLineComment = false;
      }
      continue;
    }
    if (inBlockComment) {
      current += ch;
      if (ch === "*" && next === "/") {
        current += "/";
        i++;
        inBlockComment = false;
      }
      continue;
    }
    if (inSingle) {
      current += ch;
      if (ch === "'" && next === "'") {
        current += "'";
        i++;
      } else if (ch === "\\") {
        current += next ?? "";
        i++;
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      current += ch;
      if (ch === '"' && next === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inBacktick) {
      current += ch;
      if (ch === "`") {
        inBacktick = false;
      }
      continue;
    }
    if (inDollarQuote) {
      current += ch;
      if (sql.startsWith(inDollarQuote, i)) {
        current += inDollarQuote.slice(1);
        i += inDollarQuote.length - 1;
        inDollarQuote = null;
      }
      continue;
    }
    if (ch === "-" && next === "-") {
      current += "--";
      i++;
      inLineComment = true;
      continue;
    }
    if (ch === "/" && next === "*") {
      current += "/*";
      i++;
      inBlockComment = true;
      continue;
    }
    if (ch === ";") {
      if (current.trim()) {
        statements.push(current.trim());
      }
      current = "";
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      current += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      current += ch;
      continue;
    }
    if (ch === "`") {
      inBacktick = true;
      current += ch;
      continue;
    }
    if (ch === "$") {
      const m = /^\$[A-Za-z_]*\$/.exec(sql.slice(i));
      if (m) {
        inDollarQuote = m[0];
        current += m[0];
        i += m[0].length - 1;
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) {
    statements.push(current.trim());
  }
  return statements;
}
function splitEsRequests(text) {
  const blocks = [];
  let current = [];
  for (const line of text.split("\n")) {
    if (/^\s*(GET|POST|PUT|DELETE|HEAD)\s+\//i.test(line) && current.length > 0) {
      blocks.push(current.join("\n"));
      current = [];
    }
    current.push(line);
  }
  if (current.length > 0) {
    blocks.push(current.join("\n"));
  }
  return blocks.map((b) => b.trim()).filter(Boolean);
}
function parseEsRequest(text) {
  const match = text.match(/^\s*(GET|POST|PUT|DELETE|HEAD)\s+(\/\S*)/i);
  if (!match) {
    return { method: "POST", path: "/_search" };
  }
  return { method: match[1].toUpperCase(), path: match[2] };
}
function splitMongoStatements2(text) {
  const blocks = [];
  let current = [];
  let depth = 0;
  for (const line of text.split("\n")) {
    const starts = depth === 0 && /^\s*(db\s*\.|use\s)/.test(line) && current.length > 0;
    if (starts) {
      blocks.push(current.join("\n"));
      current = [];
    }
    current.push(line);
    for (const ch of line) {
      if (ch === "{" || ch === "[") {
        depth++;
      }
      if (ch === "}" || ch === "]") {
        depth = Math.max(0, depth - 1);
      }
    }
  }
  if (current.length > 0) {
    blocks.push(current.join("\n"));
  }
  return blocks.map((b) => b.trim()).filter(Boolean);
}

// daemon/src/core/mcp/SecurityGuard.ts
function stripComments(sql) {
  return splitSqlStatements(sql).join("; ");
}
var SecurityGuard = class {
  /**
   * Validate a statement before execution.
   * @param readOnly when true, only read statements pass.
   * @param allowWrite when true (write mode), INSERT/UPDATE/DELETE pass but DDL does not.
   * @param allowDdl when true (auto-approve writes), CREATE/ALTER also pass.
   *   Statements classified as `danger` (DROP, TRUNCATE, server file/admin
   *   access) are refused no matter what.
   * @param driverType driver-aware classification (SQL / redis / es / mongo / ...).
   */
  validate(text, opts) {
    const classifier = getClassifier(opts.driverType);
    const statements = classifier.split(text);
    if (statements.length === 0) {
      return { ok: false, reason: "Empty statement" };
    }
    if (classifier.driverType === "sql" && statements.length > 1) {
      return { ok: false, reason: "Multiple statements are not allowed. Execute one statement at a time." };
    }
    const classified = statements.map((stmt) => classifier.classify(stmt));
    const danger = classified.find((c) => c.category === "danger");
    if (danger) {
      return { ok: false, reason: danger.reason ?? "Blocked statement." };
    }
    if (opts.readOnly) {
      const offending = classified.find((c) => c.category !== "read");
      if (offending) {
        const label = firstToken(offending.text);
        return { ok: false, reason: `Read-only mode: "${label}" (${offending.category}) is not allowed.` };
      }
      return { ok: true, statements };
    }
    const ddl = classified.find((c) => c.category === "ddl");
    if (ddl && !opts.allowDdl) {
      return { ok: false, reason: ddl.reason ?? "DDL statements (CREATE/ALTER/DROP/TRUNCATE...) are not allowed via AI tools. Use the Sqlens UI instead." };
    }
    const hasWrite = classified.some((c) => c.category === "write");
    if (!hasWrite && !(ddl && opts.allowDdl)) {
      return { ok: false, reason: "Statement is not allowed." };
    }
    if (!opts.allowWrite) {
      return { ok: false, reason: 'Write statements are not allowed (sqlens.mcp.writeMode = "deny").' };
    }
    if (classifier.driverType === "sql") {
      const unbounded = statements.find((s) => /^(update|delete)\b/i.test(s.trim()) && !/\bwhere\b/i.test(s));
      if (unbounded) {
        return { ok: false, reason: "UPDATE/DELETE without a WHERE clause is not allowed." };
      }
    }
    if (classifier.driverType === "clickhouse") {
      const unbounded = statements.find((s) => /^ALTER\s+TABLE[\s\S]*\b(UPDATE|DELETE)\b/i.test(s.trim()) && !/\bwhere\b/i.test(s));
      if (unbounded) {
        return { ok: false, reason: "ClickHouse mutations require a WHERE clause." };
      }
    }
    if (classifier.driverType === "mssql") {
      const unbounded = statements.find((s) => /^(update|delete)\b/i.test(s.trim()) && !/\bwhere\b/i.test(s));
      if (unbounded) {
        return { ok: false, reason: "UPDATE/DELETE without a WHERE clause is not allowed." };
      }
    }
    return { ok: true, statements };
  }
  /** Mask values of columns that look sensitive. */
  maskRows(columns, rows) {
    const sensitive = /pass|pwd|secret|token|salt|api[_-]?key|private[_-]?key|credential/i;
    const maskIdx = /* @__PURE__ */ new Set();
    columns.forEach((c, i) => {
      if (sensitive.test(c)) {
        maskIdx.add(i);
      }
    });
    if (maskIdx.size === 0) {
      return { columns, rows, maskedCount: 0 };
    }
    const masked = rows.map((row) => row.map((v, i) => maskIdx.has(i) && v != null && v !== "" ? "***" : v));
    return { columns, rows: masked, maskedCount: maskIdx.size };
  }
  /** Extract a leading table name for activity display (best effort). */
  extractTable(sql) {
    const m = /(?:from|into|update|join|table)\s+([`"[]?[\w$]+[`"\]]?(?:\s*\.\s*[`"[]?[\w$]+[`"\]]?)?)/i.exec(stripComments(sql));
    return m ? m[1].replace(/[`"[\]]/g, "") : void 0;
  }
};
function firstToken(text) {
  return text.trim().split(/[\s(]/)[0]?.slice(0, 40) ?? text.slice(0, 40);
}

// daemon/src/services/query.ts
var QueryService = class {
  constructor(connections2) {
    this.connections = connections2;
  }
  guard = new SecurityGuard();
  logger = Logger.getInstance();
  /**
   * 执行一条语句。
   *
   * guard 存在时按只读/可写策略校验，并对敏感列做掩码；
   * 页面手动执行不传 guard，保持与 VS Code 扩展一致的直接执行体验。
   */
  async run(connectionId, sql, options = {}) {
    const entry = this.connections.getDriver(connectionId);
    const trimmed = String(sql ?? "").trim();
    if (!trimmed) {
      throw new Error("SQL is empty");
    }
    if (options.guard) {
      const verdict = this.guard.validate(trimmed, {
        readOnly: options.guard.readOnly,
        allowWrite: options.guard.allowWrite,
        allowDdl: options.guard.allowDdl,
        driverType: entry.driver.driverType
      });
      if (!verdict.ok) {
        throw new Error(verdict.reason || "Statement blocked by security policy");
      }
    }
    const timeoutMs = Number.isFinite(options.timeoutMs) && Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 6e4;
    const started = Date.now();
    let result;
    try {
      result = await this.withTimeout(entry.driver.query(trimmed), timeoutMs, () => entry.driver.cancelQuery());
    } catch (error) {
      this.logger.logError(`Query failed on ${entry.config.name}`, error);
      throw error;
    }
    this.logger.logSQL(trimmed, Date.now() - started);
    const maxRows = Number.isFinite(options.maxRows) && Number(options.maxRows) > 0 ? Math.floor(Number(options.maxRows)) : 1e3;
    if (result.rows.length > maxRows) {
      result = { ...result, rows: result.rows.slice(0, maxRows), truncated: true };
    }
    if (options.guard) {
      const columnNames = result.columns.map((column) => column.name);
      const masked = this.guard.maskRows(columnNames, result.rows);
      if (masked.maskedCount > 0) {
        result = { ...result, rows: masked.rows };
      }
    }
    return result;
  }
  /** 取消指定连接上正在执行的语句。 */
  async cancel(connectionId) {
    const entry = this.connections.getDriver(connectionId);
    await entry.driver.cancelQuery();
  }
  /** 超过时限后触发驱动取消，并把超时错误抛给调用方。 */
  async withTimeout(task, timeoutMs, cancel) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        void cancel().catch(() => void 0);
        reject(new Error(`Query timed out after ${timeoutMs} ms`));
      }, timeoutMs);
    });
    try {
      return await Promise.race([task, timeout]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }
};

// daemon/src/services/sessions.ts
import { randomUUID } from "node:crypto";
import { mkdirSync as mkdirSync2, readFileSync as readFileSync3, renameSync as renameSync2, writeFileSync as writeFileSync2 } from "node:fs";
import { homedir as homedir3 } from "node:os";
import { dirname as dirname2, join as join3 } from "node:path";
var MAX_SESSIONS = 200;
var MAX_MESSAGES = 300;
var SessionStore = class {
  filePath;
  constructor(filePath) {
    this.filePath = filePath || join3(configDir(), "sessions.json");
  }
  /** 读取全部会话；文件缺失或损坏时返回空列表。 */
  list() {
    try {
      const parsed = JSON.parse(readFileSync3(this.filePath, "utf8"));
      if (Array.isArray(parsed.sessions)) {
        return parsed.sessions.sort((a, b) => b.updatedAt - a.updatedAt);
      }
    } catch {
    }
    return [];
  }
  /** 读取单个会话。 */
  get(id) {
    return this.list().find((session) => session.id === id);
  }
  /**
   * 读取会话摘要。
   *
   * 列表只需要标题与最后一条消息；把完整消息留在 /sessions/:id，
   * 避免会话多时一次传输数百 KB。
   */
  summaries() {
    return this.list().map((session) => {
      const last = session.messages[session.messages.length - 1];
      return {
        id: session.id,
        title: session.title,
        connectionId: session.connectionId,
        database: session.database,
        messageCount: session.messages.length,
        lastMessage: last?.content?.slice(0, 120),
        createdAt: session.createdAt,
        updatedAt: session.updatedAt
      };
    });
  }
  /** 新建会话并返回完整对象。 */
  create(input = {}) {
    const now = Date.now();
    const session = {
      id: randomUUID(),
      title: input.title?.trim() || "\u65B0\u4F1A\u8BDD",
      connectionId: input.connectionId,
      database: input.database,
      messages: [],
      createdAt: now,
      updatedAt: now
    };
    const sessions2 = this.list();
    sessions2.unshift(session);
    this.write(sessions2);
    return session;
  }
  /** 更新会话标题或绑定上下文。 */
  update(id, patch) {
    const sessions2 = this.list();
    const index = sessions2.findIndex((session) => session.id === id);
    if (index < 0) {
      throw new Error(`Session not found: ${id}`);
    }
    sessions2[index] = { ...sessions2[index], ...patch, updatedAt: Date.now() };
    this.write(sessions2);
    return sessions2[index];
  }
  /** 追加一条消息；会话不存在时自动创建。 */
  append(id, message) {
    const sessions2 = this.list();
    let index = sessions2.findIndex((session2) => session2.id === id);
    if (index < 0) {
      const created = this.create({ title: message.content.slice(0, 40) || "\u65B0\u4F1A\u8BDD" });
      sessions2.unshift(created);
      index = 0;
    }
    const entry = {
      ...message,
      id: randomUUID(),
      createdAt: Date.now()
    };
    const session = sessions2[index];
    session.messages.push(entry);
    if (session.messages.length > MAX_MESSAGES) {
      session.messages = session.messages.slice(-MAX_MESSAGES);
    }
    if (session.messages.length === 1 && session.title === "\u65B0\u4F1A\u8BDD" && message.role === "user") {
      session.title = message.content.slice(0, 40) || "\u65B0\u4F1A\u8BDD";
    }
    session.updatedAt = Date.now();
    this.write(sessions2);
    return entry;
  }
  /** 删除会话。 */
  remove(id) {
    this.write(this.list().filter((session) => session.id !== id));
  }
  /** 清空指定会话的消息，保留标题与连接上下文。 */
  clearMessages(id) {
    const sessions2 = this.list();
    const index = sessions2.findIndex((session) => session.id === id);
    if (index < 0) {
      throw new Error(`Session not found: ${id}`);
    }
    sessions2[index] = { ...sessions2[index], messages: [], updatedAt: Date.now() };
    this.write(sessions2);
    return sessions2[index];
  }
  /** 清空会话；用于设置页的“清除对话”。 */
  clear() {
    this.write([]);
  }
  /** 原子写入会话文件。 */
  write(sessions2) {
    const payload = {
      version: 1,
      sessions: sessions2.slice(0, MAX_SESSIONS)
    };
    mkdirSync2(dirname2(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    writeFileSync2(tmp, JSON.stringify(payload, null, 2), { mode: 384 });
    renameSync2(tmp, this.filePath);
  }
};
function configDir() {
  return process.env.SQLENS_PAGE_CONFIG || join3(process.env.XDG_CONFIG_HOME || join3(homedir3(), ".config"), "magpie", "sqlens-page");
}

// daemon/src/services/settings.ts
import { existsSync as existsSync2, mkdirSync as mkdirSync3, readFileSync as readFileSync4, renameSync as renameSync3, writeFileSync as writeFileSync3 } from "node:fs";
import { homedir as homedir4 } from "node:os";
import { dirname as dirname3, join as join4 } from "node:path";
var DEFAULTS = {
  readOnly: true,
  allowWrite: false,
  allowDdl: false,
  maxRows: 1e3,
  timeoutMs: 6e4,
  maskSensitiveColumns: true
};
var SettingsService = class {
  filePath;
  constructor(filePath) {
    this.filePath = filePath || join4(
      process.env.SQLENS_PAGE_CONFIG || join4(process.env.XDG_CONFIG_HOME || join4(homedir4(), ".config"), "magpie", "sqlens-page"),
      "settings.json"
    );
  }
  /** 读取设置并与默认值合并，忽略类型不正确的字段。 */
  get() {
    const merged = { ...DEFAULTS };
    if (!existsSync2(this.filePath)) {
      return merged;
    }
    try {
      const raw = JSON.parse(readFileSync4(this.filePath, "utf8"));
      for (const key of Object.keys(DEFAULTS)) {
        const value = raw[key];
        if (typeof value === typeof DEFAULTS[key]) {
          merged[key] = value;
        }
      }
    } catch {
    }
    return merged;
  }
  /**
   * 保存设置。
   *
   * 只接受已知字段且类型与默认值一致的值；采用临时文件 + rename，
   * 避免写入中断留下半个 JSON 文件。
   */
  save(patch) {
    const next = this.get();
    for (const key of Object.keys(DEFAULTS)) {
      const value = patch[key];
      if (value !== void 0 && typeof value === typeof DEFAULTS[key]) {
        next[key] = value;
      }
    }
    if (!Number.isFinite(next.maxRows) || next.maxRows < 1) {
      next.maxRows = DEFAULTS.maxRows;
    }
    if (!Number.isFinite(next.timeoutMs) || next.timeoutMs < 1e3) {
      next.timeoutMs = DEFAULTS.timeoutMs;
    }
    mkdirSync3(dirname3(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    writeFileSync3(tmp, JSON.stringify(next, null, 2), { mode: 384 });
    renameSync3(tmp, this.filePath);
    return next;
  }
};

// daemon/src/services/chat.ts
import { readFileSync as readFileSync5 } from "node:fs";
import { homedir as homedir5 } from "node:os";
import { join as join5 } from "node:path";

// daemon/src/tools.ts
function normalizeSchema(ctx, connectionId, schema) {
  const value = typeof schema === "string" ? schema.trim() : "";
  if (!value) {
    return void 0;
  }
  try {
    const entry = ctx.connections.getDriver(connectionId);
    if (entry.driver.driverType === "sqlite") {
      const database = entry.config.database;
      const fileName = database ? database.split(/[\\/]/).pop() : void 0;
      if (value === database || value === fileName) {
        return void 0;
      }
    }
  } catch {
  }
  return value;
}
function toolDefinitions() {
  const connectionArg = {
    type: "string",
    description: "Connection id from list_connections. Omit to use the active connection."
  };
  const schemaArg = {
    type: "string",
    description: 'Logical schema from list_schemas. SQLite uses "main" (not the database file name); MySQL and ClickHouse use the database name. Omit to use the default schema.'
  };
  return [
    {
      name: "list_connections",
      description: "List database connections available in Sqlens. Returns id, name, type and database; credentials are never returned.",
      parameters: { type: "object", properties: {}, additionalProperties: false }
    },
    {
      name: "list_databases",
      description: "List databases on an open connection. Call connect first when the connection is closed. For MySQL and ClickHouse this is also the schema namespace; for SQLite it returns the database file name.",
      parameters: {
        type: "object",
        properties: { connectionId: connectionArg },
        additionalProperties: false
      }
    },
    {
      name: "list_schemas",
      description: 'List logical schemas on an open connection. SQLite returns "main"; MySQL and ClickHouse return none because the database is the namespace.',
      parameters: {
        type: "object",
        properties: {
          connectionId: connectionArg,
          database: {
            type: "string",
            description: "Database name from list_databases used to scope the listing. Omit for file-based connections such as SQLite."
          }
        },
        additionalProperties: false
      }
    },
    {
      name: "list_tables",
      description: "List tables and views in a schema. Omit schema to use the default schema.",
      parameters: {
        type: "object",
        properties: { connectionId: connectionArg, schema: schemaArg },
        additionalProperties: false
      }
    },
    {
      name: "describe_table",
      description: "Describe columns, primary key and indexes of a table.",
      parameters: {
        type: "object",
        properties: {
          connectionId: connectionArg,
          table: { type: "string", description: "Table name." },
          schema: schemaArg
        },
        required: ["table"],
        additionalProperties: false
      }
    },
    {
      name: "search_schema",
      description: "Search table and column names by keyword in the current schema.",
      parameters: {
        type: "object",
        properties: {
          connectionId: connectionArg,
          keyword: { type: "string", description: "Table or column name fragment." },
          schema: schemaArg
        },
        required: ["keyword"],
        additionalProperties: false
      }
    },
    {
      name: "run_query",
      description: "Run one read-only SQL statement. Results are capped by maxRows. Use LIMIT for large tables.",
      parameters: {
        type: "object",
        properties: {
          connectionId: connectionArg,
          sql: { type: "string" },
          maxRows: { type: "number", minimum: 1, maximum: 1e3 }
        },
        required: ["sql"],
        additionalProperties: false
      }
    },
    {
      name: "write_query",
      description: "Run one write statement. Disabled unless allowWrite is on in the plugin settings; UPDATE/DELETE must have a WHERE clause.",
      parameters: {
        type: "object",
        properties: { connectionId: connectionArg, sql: { type: "string" } },
        required: ["sql"],
        additionalProperties: false
      }
    }
  ];
}
function openAiTools() {
  return toolDefinitions().map((tool) => ({
    type: "function",
    function: { name: tool.name, description: tool.description, parameters: tool.parameters }
  }));
}
async function executeTool(name, args, ctx) {
  const connectionId = typeof args.connectionId === "string" ? args.connectionId : void 0;
  switch (name) {
    case "list_connections":
      return { connections: ctx.connections.list() };
    case "list_databases":
      return { databases: await ctx.connections.listDatabases(connectionId) };
    case "list_schemas":
      return {
        schemas: await ctx.connections.listSchemas(
          connectionId,
          typeof args.database === "string" ? args.database : void 0
        )
      };
    case "list_tables":
      return {
        tables: await ctx.connections.listTables(
          connectionId,
          normalizeSchema(ctx, connectionId, args.schema)
        )
      };
    case "describe_table": {
      const table = String(args.table ?? "");
      if (!table) {
        throw new Error("table is required");
      }
      const schema = normalizeSchema(ctx, connectionId, args.schema);
      const entry = ctx.connections.getDriver(connectionId);
      const [columns, primaryKey, indexes] = await Promise.all([
        entry.driver.getColumns(table, schema),
        entry.driver.getPrimaryKey(table, schema),
        entry.driver.getIndexes(table, schema)
      ]);
      return { table, schema, columns, primaryKey, indexes };
    }
    case "search_schema": {
      const keyword = String(args.keyword ?? "").trim().toLowerCase();
      if (!keyword) {
        throw new Error("keyword is required");
      }
      const schema = normalizeSchema(ctx, connectionId, args.schema);
      const entry = ctx.connections.getDriver(connectionId);
      const tables = await entry.driver.getTables(schema);
      const hits = [];
      for (const table of tables) {
        if (table.name.toLowerCase().includes(keyword)) {
          hits.push({ table: table.name, columns: [] });
          continue;
        }
        const columns = await entry.driver.getColumns(table.name, schema).catch(() => []);
        const matched = columns.filter((column) => column.name.toLowerCase().includes(keyword)).map((column) => column.name);
        if (matched.length) {
          hits.push({ table: table.name, columns: matched });
        }
      }
      return { keyword, matches: hits.slice(0, 50) };
    }
    case "run_query":
      return ctx.queries.run(connectionId, String(args.sql ?? ""), {
        maxRows: typeof args.maxRows === "number" ? args.maxRows : ctx.settings.get().maxRows,
        timeoutMs: ctx.settings.get().timeoutMs,
        guard: { readOnly: true, allowWrite: false }
      });
    case "write_query": {
      const settings2 = ctx.settings.get();
      return ctx.queries.run(connectionId, String(args.sql ?? ""), {
        maxRows: settings2.maxRows,
        timeoutMs: settings2.timeoutMs,
        guard: {
          readOnly: false,
          allowWrite: settings2.allowWrite,
          allowDdl: settings2.allowDdl
        }
      });
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// daemon/src/services/chat.ts
var MAX_TOOL_ROUNDS = 5;
var MAX_HISTORY_MESSAGES = 40;
var MAX_TOOL_RESULT_CHARS = 6e4;
var GatewayClient = class {
  baseUrl;
  apiKey;
  /** 返回网关根地址，优先使用 MAGPIE_ADDR，其次读取 magpie 配置端口。 */
  url() {
    if (this.baseUrl) {
      return this.baseUrl;
    }
    const candidates = [];
    const addr = process.env.MAGPIE_ADDR;
    if (addr && /^[\w.-]+:\d+$/.test(addr)) {
      candidates.push(`http://${addr}`);
    }
    const configDir2 = process.env.MAGPIE_CONFIG_DIR || (process.env.XDG_CONFIG_HOME ? join5(process.env.XDG_CONFIG_HOME, "magpie") : join5(homedir5(), ".config", "magpie"));
    try {
      const settings2 = JSON.parse(readFileSync5(join5(configDir2, "settings.json"), "utf8"));
      const port = Number(settings2.port ?? settings2.gatewayPort ?? settings2.listen);
      if (Number.isFinite(port) && port > 0) {
        candidates.push(`http://127.0.0.1:${port}`);
      }
    } catch {
    }
    candidates.push("http://127.0.0.1:3425");
    this.baseUrl = candidates[0].replace(/\/+$/, "");
    return this.baseUrl;
  }
  /** 读取网关 key：优先环境变量，其次 magpie 的 caller-keys.json。 */
  key() {
    if (this.apiKey !== void 0) {
      return this.apiKey;
    }
    this.apiKey = process.env.MAGPIE_API_KEY || process.env.MAGPIE_GATEWAY_KEY || "";
    if (this.apiKey) {
      return this.apiKey;
    }
    try {
      const dir = process.env.XDG_CONFIG_HOME ? join5(process.env.XDG_CONFIG_HOME, "magpie") : join5(homedir5(), ".config", "magpie");
      const list = JSON.parse(readFileSync5(join5(dir, "caller-keys.json"), "utf8"));
      const hit = Array.isArray(list) ? list.find((item) => typeof item.secret === "string" && item.name) || list.find((item) => typeof item.secret === "string") : void 0;
      if (hit?.secret) {
        this.apiKey = String(hit.secret);
      }
    } catch {
    }
    return this.apiKey || "";
  }
  /** 统一构造请求头。 */
  headers() {
    const headers = { "content-type": "application/json" };
    const key = this.key();
    if (key) {
      headers.authorization = `Bearer ${key}`;
    }
    return headers;
  }
  /** 列出网关可用模型，并保留展示名与思考强度元数据。 */
  async models() {
    const response = await fetch(`${this.url()}/v1/models`, {
      headers: this.headers(),
      signal: AbortSignal.timeout(5e3)
    });
    if (!response.ok) {
      throw new Error(`Magpie gateway ${response.status}: ${(await response.text()).slice(0, 300)}`);
    }
    const body = await response.json();
    return (body.data || []).filter((item) => typeof item.id === "string").map((item) => {
      const levels = Array.isArray(item.reasoning_levels) ? item.reasoning_levels.filter(Boolean).map(String) : [];
      const supported = Array.isArray(item.supported_reasoning_levels) ? item.supported_reasoning_levels.map((level) => String(level?.effort || "")).filter(Boolean) : [];
      return {
        id: item.id,
        name: item.name,
        displayName: item.display_name,
        magpie_label: item.magpie_label,
        reasoningLevels: levels.length ? levels : supported,
        reasoning_levels: item.reasoning_levels,
        supported_reasoning_levels: item.supported_reasoning_levels
      };
    });
  }
};
var ChatService = class {
  constructor(sessions2, toolContext) {
    this.sessions = sessions2;
    this.toolContext = toolContext;
  }
  gateway = new GatewayClient();
  tools = openAiTools();
  /** 列出可用模型，供页面选择。 */
  async models() {
    return this.gateway.models();
  }
  /**
   * 执行一轮对话并通过 emit 推送流式事件。
   *
   * 工具最多循环 MAX_TOOL_ROUNDS 轮，防止模型反复调用导致请求失控。
   */
  async run(request, emit, signal) {
    const session = this.sessions.get(request.sessionId);
    if (!session) {
      throw new Error(`Session not found: ${request.sessionId}`);
    }
    const userMessage = request.message?.trim();
    if (!userMessage) {
      throw new Error("Message is empty");
    }
    const storedUser = this.sessions.append(session.id, { role: "user", content: userMessage });
    const messages = this.buildHistory({ ...session, messages: [...session.messages, storedUser] }, request.agent);
    const model = request.model?.trim() || await this.pickModel();
    emit({ type: "start", sessionId: session.id });
    const toolCalls = [];
    let answer = "";
    try {
      for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
        if (signal?.aborted) {
          emit({ type: "aborted" });
          return;
        }
        const result = await this.streamOne(model, messages, emit, signal, request.effort);
        answer += result.text;
        if (!result.calls.length) {
          break;
        }
        if (round === MAX_TOOL_ROUNDS) {
          throw new Error("Tool loop exceeded the maximum number of rounds");
        }
        messages.push({
          role: "assistant",
          content: result.text || null,
          tool_calls: result.calls
        });
        for (const call of result.calls) {
          if (signal?.aborted) {
            emit({ type: "aborted" });
            return;
          }
          const parsed = this.parseArgs(call.function.arguments);
          emit({ type: "tool_start", name: call.function.name, args: parsed });
          try {
            const output = await executeTool(call.function.name, parsed, this.toolContext);
            const text = this.limit(JSON.stringify(output));
            toolCalls.push({ name: call.function.name, args: parsed, result: output });
            emit({ type: "tool_end", name: call.function.name, ok: true, summary: this.summarize(output) });
            messages.push({ role: "tool", tool_call_id: call.id, content: text });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            toolCalls.push({ name: call.function.name, args: parsed, error: message });
            emit({ type: "tool_end", name: call.function.name, ok: false, summary: message });
            messages.push({ role: "tool", tool_call_id: call.id, content: `Error: ${message}` });
          }
        }
      }
      const saved = this.sessions.append(session.id, {
        role: "assistant",
        content: answer || "\uFF08\u672C\u8F6E\u6CA1\u6709\u8FD4\u56DE\u6587\u672C\uFF09",
        toolCalls: toolCalls.length ? toolCalls : void 0
      });
      emit({ type: "done", message: saved });
    } catch (error) {
      if (signal?.aborted) {
        emit({ type: "aborted" });
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      emit({ type: "error", message });
    }
  }
  /** 组装系统提示与最近若干轮对话，并按助手角色调整回答侧重。 */
  buildHistory(session, agent) {
    const binding = [];
    if (session.connectionId) {
      binding.push(`\u5F53\u524D\u4F1A\u8BDD\u7ED1\u5B9A\u7684\u8FDE\u63A5 id \u662F ${session.connectionId}\uFF0C\u8C03\u7528\u5DE5\u5177\u65F6\u4F18\u5148\u4F7F\u7528\u8BE5\u8FDE\u63A5\u3002`);
    }
    if (session.database) {
      binding.push(`\u5F53\u524D\u6570\u636E\u5E93\u662F ${session.database}\u3002`);
    }
    const system = {
      role: "system",
      content: [
        "\u4F60\u662F Sqlens \u6570\u636E\u5E93\u52A9\u624B\uFF0C\u8FD0\u884C\u5728 magpie \u7684 Sqlens \u9875\u9762\u4E2D\u3002",
        this.agentInstruction(agent),
        "\u4F60\u53EF\u4EE5\u8C03\u7528\u5DE5\u5177\u67E5\u770B\u8FDE\u63A5\u3001\u6570\u636E\u5E93\u3001schema\u3001\u8868\u548C\u5217\uFF0C\u5E76\u6267\u884C\u53EA\u8BFB SQL\u3002",
        "\u56DE\u7B54\u4F7F\u7528\u4E2D\u6587\uFF0C\u5148\u7ED9\u7ED3\u8BBA\uFF0C\u518D\u7ED9\u5FC5\u8981\u4F9D\u636E\uFF1BSQL \u4F7F\u7528 fenced code block\u3002",
        "\u4E0D\u8981\u7F16\u9020\u8868\u540D\u6216\u5B57\u6BB5\u540D\uFF0C\u4E0D\u786E\u5B9A\u65F6\u5148\u8C03\u7528 search_schema \u6216 describe_table\u3002",
        "list_schemas \u8FD4\u56DE\u903B\u8F91 schema\uFF1Blist_tables\u3001describe_table\u3001search_schema \u7684 schema \u53C2\u6570\u5E94\u4F7F\u7528\u8BE5\u903B\u8F91 schema\uFF08SQLite \u901A\u5E38\u4E3A main\uFF09\uFF0C\u4E0D\u8981\u4F20\u6570\u636E\u5E93\u6587\u4EF6\u540D\u3002",
        "\u5199\u64CD\u4F5C\u9ED8\u8BA4\u5173\u95ED\uFF1B\u9700\u8981\u5199\u5165\u65F6\u63D0\u793A\u7528\u6237\u5728\u9875\u9762\u4E2D\u624B\u52A8\u6267\u884C\u6216\u8C03\u6574\u63D2\u4EF6\u8BBE\u7F6E\u3002",
        ...binding
      ].join("\n")
    };
    const history = session.messages.slice(-MAX_HISTORY_MESSAGES).filter((message) => message.role !== "system").map((message) => ({
      role: message.role,
      content: message.content
    }));
    return [system, ...history];
  }
  /** 返回助手角色的附加提示；未知角色回退到通用助手。 */
  agentInstruction(agent) {
    if (agent === "analyst") {
      return "\u5F53\u524D\u89D2\u8272\u662F\u6570\u636E\u5206\u6790\u52A9\u624B\uFF1A\u4F18\u5148\u786E\u8BA4\u6307\u6807\u53E3\u5F84\u3001\u65F6\u95F4\u8303\u56F4\u4E0E\u805A\u5408\u7EF4\u5EA6\uFF0C\u7ED9\u51FA\u53EF\u590D\u6838\u7684\u7EDF\u8BA1 SQL\uFF0C\u5E76\u89E3\u91CA\u7ED3\u679C\u542B\u4E49\u3002";
    }
    if (agent === "tuner") {
      return "\u5F53\u524D\u89D2\u8272\u662F SQL \u8C03\u4F18\u52A9\u624B\uFF1A\u5173\u6CE8\u6267\u884C\u8BA1\u5212\u3001\u7D22\u5F15\u547D\u4E2D\u3001\u626B\u63CF\u884C\u6570\u4E0E\u6539\u5199\u65B9\u5F0F\uFF0C\u5148\u6307\u51FA\u74F6\u9888\uFF0C\u518D\u7ED9\u51FA\u53EF\u9A8C\u8BC1\u7684\u4F18\u5316\u5EFA\u8BAE\u3002";
    }
    return "\u5F53\u524D\u89D2\u8272\u662F\u901A\u7528\u52A9\u624B\uFF1A\u517C\u987E\u7ED3\u6784\u8BF4\u660E\u3001SQL \u751F\u6210\u4E0E\u9519\u8BEF\u6392\u67E5\uFF0C\u56DE\u7B54\u4FDD\u6301\u7B80\u660E\u3002";
  }
  /** 没有指定模型时，取网关返回的第一个模型。 */
  async pickModel() {
    const models = await this.gateway.models();
    if (!models.length) {
      throw new Error("Magpie gateway has no available model");
    }
    return models[0].id;
  }
  /**
   * 发起一次流式请求，边转发文本增量边累积工具调用。
   */
  async streamOne(model, messages, emit, signal, effort) {
    const timeout = AbortSignal.timeout(18e4);
    const payload = { model, messages, tools: this.tools, stream: true };
    if (effort && effort.trim()) {
      payload.reasoning_effort = effort.trim();
    }
    const response = await fetch(`${this.gateway.url()}/v1/chat/completions`, {
      method: "POST",
      headers: this.gateway.headers(),
      body: JSON.stringify(payload),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout
    });
    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Magpie gateway ${response.status}: ${body.slice(0, 400)}`);
    }
    if (!response.body) {
      throw new Error("Magpie gateway returned an empty stream");
    }
    const decoder = new TextDecoder();
    const calls = /* @__PURE__ */ new Map();
    let buffer = "";
    let text = "";
    let done = false;
    for await (const chunk of response.body) {
      if (signal?.aborted) {
        break;
      }
      buffer += decoder.decode(chunk, { stream: true });
      let boundary = buffer.indexOf("\n\n");
      while (boundary >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const line = block.split("\n").find((item) => item.startsWith("data:"));
        if (line) {
          const payload2 = line.slice(5).trim();
          if (payload2 === "[DONE]") {
            done = true;
          } else if (payload2) {
            const parsed = this.parseChunk(payload2);
            const delta = parsed?.choices?.[0]?.delta;
            if (typeof delta?.content === "string" && delta.content) {
              text += delta.content;
              emit({ type: "delta", text: delta.content });
            }
            if (Array.isArray(delta?.tool_calls)) {
              for (const item of delta.tool_calls) {
                const index = Number(item.index ?? 0);
                const current = calls.get(index) || { id: "", name: "", arguments: "" };
                if (typeof item.id === "string" && item.id) {
                  current.id = item.id;
                }
                if (typeof item.function?.name === "string") {
                  current.name += item.function.name;
                }
                if (typeof item.function?.arguments === "string") {
                  current.arguments += item.function.arguments;
                }
                calls.set(index, current);
              }
            }
          }
        }
        if (done) {
          break;
        }
        boundary = buffer.indexOf("\n\n");
      }
      if (done) {
        break;
      }
    }
    return {
      text,
      calls: [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([index, value]) => ({
        id: value.id || `call_${index}`,
        type: "function",
        function: { name: value.name, arguments: value.arguments || "{}" }
      })).filter((call) => call.function.name)
    };
  }
  /** 安全解析 SSE 数据块，忽略心跳与非 JSON 行。 */
  parseChunk(payload) {
    try {
      return JSON.parse(payload);
    } catch {
      return void 0;
    }
  }
  /** 解析工具参数；模型偶尔返回空串或非对象。 */
  parseArgs(raw) {
    try {
      const parsed = JSON.parse(raw || "{}");
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  /** 限制回传给模型的工具结果长度，避免超出上下文。 */
  limit(value) {
    return value.length > MAX_TOOL_RESULT_CHARS ? `${value.slice(0, MAX_TOOL_RESULT_CHARS)}
\u2026(truncated)` : value;
  }
  /** 为页面生成简短的工具执行摘要。 */
  summarize(output) {
    if (Array.isArray(output)) {
      return `${output.length} rows`;
    }
    if (output && typeof output === "object") {
      const record = output;
      for (const key of ["rows", "tables", "databases", "schemas", "connections", "columns", "matches"]) {
        const value = record[key];
        if (Array.isArray(value)) {
          return `${value.length} ${key}`;
        }
      }
      if (typeof record.affectedRows === "number") {
        return `${record.affectedRows} affected`;
      }
    }
    return "ok";
  }
};

// daemon/src/services/savedQueries.ts
import { promises as fs3 } from "node:fs";
import * as os3 from "node:os";
import * as path4 from "node:path";
var MAX_FILE_SIZE = 2 * 1024 * 1024;
function sharedSavedQueriesDir() {
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || path4.join(os3.homedir(), "AppData", "Roaming");
    return path4.join(appData, "sqlens", "saved-queries");
  }
  return path4.join(os3.homedir(), ".config", "sqlens", "saved-queries");
}
function toQueryFileName(name) {
  const cleaned = String(name ?? "").trim().replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").slice(0, 80).trim();
  return cleaned || "query";
}
function isSafeSegment(value) {
  return Boolean(value) && value !== "." && value !== ".." && !value.includes("\0") && !/[\\/]/.test(value);
}
function renderFile(name, connectionName, sql) {
  const header = `-- ${name}
-- Connection: ${connectionName || "Connection"}

`;
  const body = String(sql ?? "").trimEnd();
  return body ? `${header}${body}
` : header;
}
function extractSql(content) {
  const lines = content.split(/\r?\n/);
  if (lines[0]?.startsWith("-- ") && /^--\s*Connection:/i.test(lines[1] || "")) {
    let index = 2;
    while (index < lines.length && lines[index].trim() === "") {
      index++;
    }
    return lines.slice(index).join("\n");
  }
  return content;
}
function extractConnectionName(content) {
  const match = /^--\s*Connection:\s*(.+)$/im.exec(content);
  return match ? match[1].trim() : void 0;
}
var SavedQueryService = class {
  root;
  logger = Logger.getInstance();
  /**
   * 创建服务实例。
   *
   * @param root 收藏根目录，测试时可注入临时目录
   */
  constructor(root = sharedSavedQueriesDir()) {
    this.root = path4.resolve(root);
  }
  /** 返回收藏根目录，便于日志与排查。 */
  getRoot() {
    return this.root;
  }
  /** 读取全部收藏，只返回至少包含一条 SQL 的连接分组。 */
  async list() {
    let entries;
    try {
      entries = await fs3.readdir(this.root, { withFileTypes: true });
    } catch (error) {
      if (error.code === "ENOENT") {
        return [];
      }
      this.logger.logError("\u8BFB\u53D6\u6536\u85CF SQL \u76EE\u5F55\u5931\u8D25", error);
      throw error;
    }
    const groups = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !isSafeSegment(entry.name)) {
        continue;
      }
      const queries2 = await this.listQueries(entry.name);
      if (queries2.length) {
        groups.push({ connectionId: entry.name, queries: queries2 });
      }
    }
    return groups;
  }
  /** 读取某个连接下的全部收藏，按名称排序。 */
  async listQueries(connectionId) {
    const dir = this.connectionDir(connectionId);
    let entries;
    try {
      entries = await fs3.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (error.code === "ENOENT") {
        return [];
      }
      this.logger.logError(`\u8BFB\u53D6\u8FDE\u63A5 ${connectionId} \u7684\u6536\u85CF\u76EE\u5F55\u5931\u8D25`, error);
      throw error;
    }
    const queries2 = [];
    for (const entry of entries) {
      if (!entry.isFile() || !/\.sql$/i.test(entry.name)) {
        continue;
      }
      const name = entry.name.replace(/\.sql$/i, "");
      try {
        const file = this.queryPath(connectionId, name);
        const stat = await fs3.stat(file);
        if (stat.size > MAX_FILE_SIZE) {
          this.logger.logError(`\u6536\u85CF SQL \u6587\u4EF6\u8FC7\u5927\uFF0C\u5DF2\u8DF3\u8FC7\uFF1A${file}`);
          continue;
        }
        const content = await fs3.readFile(file, "utf8");
        queries2.push({
          connectionId,
          name,
          sql: extractSql(content),
          updatedAt: stat.mtimeMs
        });
      } catch (error) {
        this.logger.logError(`\u8BFB\u53D6\u6536\u85CF SQL \u5931\u8D25\uFF1A${entry.name}`, error);
      }
    }
    return queries2.sort((left, right) => left.name.localeCompare(right.name));
  }
  /** 读取单条收藏；文件不存在时抛出错误。 */
  async read(connectionId, name) {
    const file = this.queryPath(connectionId, name);
    const stat = await fs3.stat(file);
    if (stat.size > MAX_FILE_SIZE) {
      throw new Error("\u6536\u85CF SQL \u6587\u4EF6\u8FC7\u5927\uFF0C\u65E0\u6CD5\u6253\u5F00");
    }
    const content = await fs3.readFile(file, "utf8");
    return {
      connectionId,
      name,
      sql: extractSql(content),
      updatedAt: stat.mtimeMs
    };
  }
  /**
   * 新建收藏。
   *
   * 同名文件已存在时依次追加 2、3 等后缀，避免覆盖已有收藏。
   * 写入使用 wx 标志，保证并发创建也不会互相覆盖。
   */
  async create(connectionId, connectionName, name, sql) {
    const dir = this.connectionDir(connectionId);
    await fs3.mkdir(dir, { recursive: true });
    const stem = toQueryFileName(name);
    const content = renderFile(stem, connectionName, sql);
    for (let suffix = 1; suffix <= 1e3; suffix++) {
      const fileName = suffix === 1 ? stem : `${stem} ${suffix}`;
      const file = this.queryPath(connectionId, fileName);
      try {
        await fs3.writeFile(file, content, { encoding: "utf8", flag: "wx" });
        const stat = await fs3.stat(file);
        this.logger.logInfo(`\u6536\u85CF SQL \u5DF2\u521B\u5EFA\uFF1A${file}`);
        return {
          connectionId,
          name: fileName,
          sql: String(sql ?? "").trimEnd(),
          updatedAt: stat.mtimeMs
        };
      } catch (error) {
        if (error.code !== "EEXIST") {
          this.logger.logError(`\u521B\u5EFA\u6536\u85CF SQL \u5931\u8D25\uFF1A${file}`, error);
          throw error;
        }
      }
    }
    throw new Error("\u540C\u540D\u6536\u85CF\u8FC7\u591A\uFF0C\u8BF7\u66F4\u6362\u540D\u79F0");
  }
  /** 重命名收藏文件；目标已存在时拒绝覆盖。 */
  async rename(connectionId, name, nextName) {
    const source = this.queryPath(connectionId, name);
    const stem = toQueryFileName(nextName);
    const target = this.queryPath(connectionId, stem);
    if (source === target) {
      return this.read(connectionId, name);
    }
    try {
      await fs3.access(target);
      throw new Error(`\u6536\u85CF\u300C${stem}\u300D\u5DF2\u5B58\u5728`);
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw error;
      }
    }
    await fs3.rename(source, target);
    this.logger.logInfo(`\u6536\u85CF SQL \u5DF2\u91CD\u547D\u540D\uFF1A${source} -> ${target}`);
    return this.read(connectionId, stem);
  }
  /** 覆盖收藏正文，保留原有的连接名头部。 */
  async update(connectionId, name, sql) {
    const file = this.queryPath(connectionId, name);
    const current = await fs3.readFile(file, "utf8");
    const connectionName = extractConnectionName(current) || "Connection";
    await fs3.writeFile(file, renderFile(name, connectionName, sql), "utf8");
    this.logger.logInfo(`\u6536\u85CF SQL \u5DF2\u66F4\u65B0\uFF1A${file}`);
    return this.read(connectionId, name);
  }
  /** 删除一条收藏文件；文件不存在时抛出错误。 */
  async remove(connectionId, name) {
    const file = this.queryPath(connectionId, name);
    await fs3.unlink(file);
    this.logger.logInfo(`\u6536\u85CF SQL \u5DF2\u5220\u9664\uFF1A${file}`);
  }
  /** 拼出连接目录，并校验目录仍在收藏根目录内。 */
  connectionDir(connectionId) {
    if (!isSafeSegment(connectionId)) {
      throw new Error("\u975E\u6CD5\u7684\u8FDE\u63A5 ID");
    }
    const dir = path4.resolve(this.root, connectionId);
    this.assertInsideRoot(dir);
    return dir;
  }
  /** 拼出收藏文件路径，并校验路径没有越出收藏根目录。 */
  queryPath(connectionId, name) {
    if (!isSafeSegment(name)) {
      throw new Error("\u975E\u6CD5\u7684\u6536\u85CF\u540D\u79F0");
    }
    const file = path4.resolve(this.connectionDir(connectionId), `${name}.sql`);
    this.assertInsideRoot(file);
    return file;
  }
  /** 拒绝任何指向收藏根目录之外的路径。 */
  assertInsideRoot(target) {
    const relative2 = path4.relative(this.root, target);
    if (relative2.startsWith("..") || path4.isAbsolute(relative2)) {
      throw new Error("\u6536\u85CF\u8DEF\u5F84\u8D85\u51FA\u5141\u8BB8\u8303\u56F4");
    }
  }
};

// daemon/src/server.ts
var HOST = "127.0.0.1";
var MAX_BODY = 1.5 * 1024 * 1024;
var token = process.env.SQLENS_DAEMON_TOKEN || randomBytes2(24).toString("hex");
var connections = new ConnectionService();
var queries = new QueryService(connections);
var sessions = new SessionStore();
var settings = new SettingsService();
var chat = new ChatService(sessions, { connections, queries, settings });
var savedQueries = new SavedQueryService();
var logger = Logger.getInstance();
async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) {
      throw new Error("Request body is too large");
    }
    chunks.push(chunk);
  }
  if (!chunks.length) {
    return {};
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    throw new Error("Request body must be JSON");
  }
}
function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store"
  });
  res.end(payload);
}
function authorized(req) {
  const header = req.headers["x-sqlens-daemon-token"];
  const bearer = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  return header === token || bearer === token;
}
async function handle(req, res) {
  if (!authorized(req)) {
    sendJson(res, 401, { error: "Unauthorized" });
    return;
  }
  const url = new URL(req.url || "/", `http://${HOST}`);
  const path5 = url.pathname;
  const method = req.method || "GET";
  if (method === "GET" && path5 === "/health") {
    sendJson(res, 200, { ok: true, pid: process.pid });
    return;
  }
  if (method === "GET" && path5 === "/connections") {
    sendJson(res, 200, { connections: connections.list(), activeId: connections.getActiveId() });
    return;
  }
  if (method === "GET" && path5 === "/saved-queries") {
    const groups = await savedQueries.list();
    const connectionList = connections.list();
    const connectionNames = new Map(connectionList.map((item) => [item.id, item.name]));
    const connectionOrder = new Map(connectionList.map((item, index) => [item.id, index]));
    const ordered = groups.map((group) => ({
      connectionId: group.connectionId,
      connectionName: connectionNames.get(group.connectionId) || group.connectionId,
      queries: group.queries
    })).sort((left, right) => (connectionOrder.get(left.connectionId) ?? Number.MAX_SAFE_INTEGER) - (connectionOrder.get(right.connectionId) ?? Number.MAX_SAFE_INTEGER));
    sendJson(res, 200, {
      root: savedQueries.getRoot(),
      groups: ordered
    });
    return;
  }
  if (method === "POST" && path5 === "/saved-queries") {
    const body = await readJson(req);
    const connectionId = String(body.connectionId ?? "").trim();
    if (!connectionId) {
      throw new Error("connectionId is required");
    }
    const connectionName = String(body.connectionName ?? "").trim() || connections.list().find((item) => item.id === connectionId)?.name || connectionId;
    const query = await savedQueries.create(
      connectionId,
      connectionName,
      String(body.name ?? ""),
      String(body.sql ?? "")
    );
    sendJson(res, 200, { query });
    return;
  }
  const savedQueryMatch = /^\/saved-queries\/([^/]+)\/([^/]+)$/.exec(path5);
  if (savedQueryMatch) {
    const connectionId = decodeURIComponent(savedQueryMatch[1]);
    const name = decodeURIComponent(savedQueryMatch[2]);
    if (method === "PATCH") {
      const body = await readJson(req);
      let query;
      let currentName = name;
      const nextName = typeof body.name === "string" ? body.name.trim() : "";
      if (nextName) {
        query = await savedQueries.rename(connectionId, currentName, nextName);
        currentName = query.name;
      }
      if (typeof body.sql === "string") {
        query = await savedQueries.update(connectionId, currentName, body.sql);
      }
      if (!query) {
        query = await savedQueries.read(connectionId, currentName);
      }
      sendJson(res, 200, { query });
      return;
    }
    if (method === "DELETE") {
      await savedQueries.remove(connectionId, name);
      sendJson(res, 200, { ok: true });
      return;
    }
  }
  const connectMatch = /^\/connections\/([^/]+)\/(connect|disconnect|activate|databases|database|schemas|tables|columns)$/.exec(path5);
  if (connectMatch) {
    const id = decodeURIComponent(connectMatch[1]);
    const action = connectMatch[2];
    if (method === "POST" && action === "connect") {
      sendJson(res, 200, await connections.connect(id));
      return;
    }
    if (method === "POST" && action === "disconnect") {
      await connections.disconnect(id);
      sendJson(res, 200, { ok: true });
      return;
    }
    if (method === "POST" && action === "activate") {
      connections.setActive(id);
      sendJson(res, 200, { ok: true, activeId: id });
      return;
    }
    if (method === "POST" && action === "database") {
      const body = await readJson(req);
      const database = String(body.database ?? "").trim();
      if (!database) {
        throw new Error("database is required");
      }
      sendJson(res, 200, await connections.useDatabase(id, database));
      return;
    }
    if (method === "GET" && action === "databases") {
      sendJson(res, 200, { databases: await connections.listDatabases(id) });
      return;
    }
    if (method === "GET" && action === "schemas") {
      sendJson(res, 200, { schemas: await connections.listSchemas(id, url.searchParams.get("database") || void 0) });
      return;
    }
    if (method === "GET" && action === "tables") {
      sendJson(res, 200, { tables: await connections.listTables(id, url.searchParams.get("schema") || void 0) });
      return;
    }
    if (method === "GET" && action === "columns") {
      const table = url.searchParams.get("table");
      if (!table) {
        throw new Error("table is required");
      }
      sendJson(res, 200, {
        columns: await connections.listColumns(id, table, url.searchParams.get("schema") || void 0)
      });
      return;
    }
  }
  if (method === "POST" && path5 === "/query") {
    const body = await readJson(req);
    const result = await queries.run(
      typeof body.connectionId === "string" ? body.connectionId : void 0,
      String(body.sql ?? ""),
      {
        maxRows: typeof body.maxRows === "number" ? body.maxRows : settings.get().maxRows,
        timeoutMs: settings.get().timeoutMs
      }
    );
    sendJson(res, 200, { result });
    return;
  }
  if (method === "POST" && path5 === "/cancel") {
    const body = await readJson(req);
    await queries.cancel(typeof body.connectionId === "string" ? body.connectionId : void 0);
    sendJson(res, 200, { ok: true });
    return;
  }
  if (path5 === "/sessions" && method === "GET") {
    sendJson(res, 200, { sessions: sessions.summaries() });
    return;
  }
  if (path5 === "/sessions" && method === "POST") {
    const body = await readJson(req);
    sendJson(res, 200, {
      session: sessions.create({
        title: typeof body.title === "string" ? body.title : void 0,
        connectionId: typeof body.connectionId === "string" ? body.connectionId : void 0,
        database: typeof body.database === "string" ? body.database : void 0
      })
    });
    return;
  }
  const sessionMatch = /^\/sessions\/([^/]+)$/.exec(path5);
  if (sessionMatch) {
    const id = decodeURIComponent(sessionMatch[1]);
    if (method === "GET") {
      const session = sessions.get(id);
      if (!session) {
        throw new Error(`Session not found: ${id}`);
      }
      sendJson(res, 200, { session });
      return;
    }
    if (method === "PATCH") {
      const body = await readJson(req);
      const patch = {};
      for (const key of ["title", "connectionId", "database"]) {
        if (typeof body[key] === "string") {
          patch[key] = body[key];
        }
      }
      if (typeof body.draft === "string") {
        patch.draft = body.draft.slice(0, 2e5);
      }
      sendJson(res, 200, { session: sessions.update(id, patch) });
      return;
    }
    if (method === "DELETE") {
      sessions.remove(id);
      sendJson(res, 200, { ok: true });
      return;
    }
  }
  const messagesMatch = /^\/sessions\/([^/]+)\/messages$/.exec(path5);
  if (method === "DELETE" && messagesMatch) {
    const id = decodeURIComponent(messagesMatch[1]);
    sendJson(res, 200, { session: sessions.clearMessages(id) });
    return;
  }
  if (method === "GET" && path5 === "/models") {
    sendJson(res, 200, { models: await chat.models() });
    return;
  }
  if (method === "POST" && path5 === "/chat") {
    const body = await readJson(req);
    const controller = new AbortController();
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      connection: "keep-alive",
      "x-accel-buffering": "no"
    });
    const emit = (event) => {
      if (res.destroyed || res.writableEnded) {
        return;
      }
      try {
        res.write(`data: ${JSON.stringify(event)}

`);
      } catch {
      }
    };
    res.on("close", () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    });
    try {
      await chat.run(
        {
          sessionId: String(body.sessionId ?? ""),
          message: String(body.message ?? ""),
          model: typeof body.model === "string" ? body.model : void 0,
          agent: typeof body.agent === "string" ? body.agent : void 0,
          effort: typeof body.effort === "string" ? body.effort : void 0
        },
        emit,
        controller.signal
      );
    } catch (error) {
      emit({ type: "error", message: error instanceof Error ? error.message : String(error) });
    }
    res.end();
    return;
  }
  const toolMatch = /^\/tool\/([^/]+)$/.exec(path5);
  if (method === "POST" && toolMatch) {
    const body = await readJson(req);
    const output = await executeTool(
      decodeURIComponent(toolMatch[1]),
      body,
      { connections, queries, settings }
    );
    sendJson(res, 200, output);
    return;
  }
  if (method === "GET" && path5 === "/settings") {
    sendJson(res, 200, settings.get());
    return;
  }
  if (method === "PUT" && path5 === "/settings") {
    const body = await readJson(req);
    sendJson(res, 200, { settings: settings.save(body) });
    return;
  }
  if (method === "GET" && path5 === "/logs/stream") {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      connection: "keep-alive",
      "x-accel-buffering": "no"
    });
    const send = (entry) => {
      if (res.destroyed || res.writableEnded) {
        return;
      }
      try {
        res.write(`data: ${JSON.stringify(entry)}

`);
      } catch {
      }
    };
    for (const entry of logger.getLogs().slice(0, 50).reverse()) {
      send(entry);
    }
    const off = logger.onDidAddLog(send);
    const timer = setInterval(() => {
      if (!res.destroyed && !res.writableEnded) {
        res.write(": ping\n\n");
      }
    }, 15e3);
    const cleanup = () => {
      clearInterval(timer);
      off();
    };
    req.on("close", cleanup);
    res.on("close", cleanup);
    return;
  }
  if (method === "GET" && path5 === "/logs") {
    sendJson(res, 200, { logs: logger.getLogs().slice(0, 200) });
    return;
  }
  if (method === "DELETE" && path5 === "/logs") {
    logger.clear();
    sendJson(res, 200, { ok: true });
    return;
  }
  sendJson(res, 404, { error: `Unknown route: ${method} ${path5}` });
}
var server = http.createServer((req, res) => {
  handle(req, res).catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    logger.logError("Daemon request failed", error);
    if (!res.headersSent) {
      sendJson(res, 500, { error: message });
    } else {
      res.end();
    }
  });
});
var requestedPort = Number(process.env.SQLENS_DAEMON_PORT || 0);
server.listen(Number.isFinite(requestedPort) ? requestedPort : 0, HOST, () => {
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  process.stdout.write(`${JSON.stringify({ event: "ready", port, token })}
`);
});
async function shutdown() {
  await connections.closeAll().catch(() => void 0);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on("SIGTERM", () => {
  void shutdown();
});
process.on("SIGINT", () => {
  void shutdown();
});
process.stdin.on("end", () => {
  void shutdown();
});
process.stdin.resume();
