/**
 * 查询服务测试：行数上限下推为 SQL LIMIT。
 */

import assert from "node:assert/strict";
import test from "node:test";
import { importTs } from "./helpers/ts-import.mjs";

/**
 * 构造记录执行 SQL 的假驱动。
 *
 * @param {string} driverType 驱动类型
 * @param {number} rowCount 每次查询返回的行数
 * @returns {{driver:object,executed:string[]}} 假驱动与执行记录
 */
function createDriver(driverType = "mysql", rowCount = 0) {
  const executed = [];
  return {
    executed,
    driver: {
      driverType,
      query: async sql => {
        executed.push(sql);
        const rows = Array.from({ length: rowCount }, (_, index) => [index]);
        return { columns: [], rows, affectedRows: 0, executionTime: 1, truncated: false, messages: [] };
      },
      cancelQuery: () => {},
    },
  };
}

/**
 * 构造使用假驱动的 QueryService。
 *
 * @param {object} driver 假驱动
 * @returns {Promise<any>} QueryService 实例
 */
async function createService(driver) {
  const { QueryService } = await importTs("daemon/src/services/query.ts");
  const connections = { getDriver: () => ({ id: "c1", config: { name: "local" }, driver }) };
  return new QueryService(connections);
}

/** 普通 SELECT 应追加 LIMIT，且多取一行用于判定截断。 */
test("SELECT 追加 LIMIT 并截断结果", async () => {
  const { driver, executed } = createDriver("mysql", 20);
  const service = await createService(driver);
  const result = await service.run("c1", "select * from kb_knowledge_collect_raw;", { maxRows: 10 });
  assert.equal(executed[0], "select * from kb_knowledge_collect_raw\nLIMIT 11");
  assert.equal(result.rows.length, 10);
  assert.equal(result.truncated, true);
});

/** 已含 LIMIT 的语句保持原样。 */
test("已含 LIMIT 时不改写", async () => {
  const { applyLimitPushdown } = await importTs("daemon/src/services/query.ts");
  const sql = "select * from t limit 5";
  assert.deepEqual(applyLimitPushdown(sql, 10, "mysql"), { sql, applied: false });
});

/** 写操作、多语句与非 SQL 驱动不改写。 */
test("写操作、多语句与非 SQL 驱动不改写", async () => {
  const { applyLimitPushdown } = await importTs("daemon/src/services/query.ts");
  assert.equal(applyLimitPushdown("update t set a = 1", 10, "mysql").applied, false);
  assert.equal(applyLimitPushdown("select 1; select 2;", 10, "mysql").applied, false);
  assert.equal(applyLimitPushdown("select * from t", 10, "redis").applied, false);
  assert.equal(applyLimitPushdown("select * from t", 10, "mssql").applied, false);
});

/** 字符串与注释中的关键字不应影响判定。 */
test("字符串与注释中的关键字不误判", async () => {
  const { applyLimitPushdown } = await importTs("daemon/src/services/query.ts");
  const sql = "select * from t where name = 'limit 1' -- delete from t";
  const rewritten = applyLimitPushdown(sql, 10, "mysql");
  assert.equal(rewritten.applied, true);
  assert.match(rewritten.sql, /LIMIT 11$/);
});

/** WITH 查询同样可以追加 LIMIT。 */
test("WITH 查询追加 LIMIT", async () => {
  const { applyLimitPushdown } = await importTs("daemon/src/services/query.ts");
  const rewritten = applyLimitPushdown("with c as (select 1) select * from c", 20, "postgresql");
  assert.equal(rewritten.applied, true);
  assert.match(rewritten.sql, /LIMIT 21$/);
});

/** AI 工具调用带 guard，不做下推，保持原语义。 */
test("guard 调用保持原语句", async () => {
  const { driver, executed } = createDriver("mysql", 3);
  const service = await createService(driver);
  await service.run("c1", "select * from t", {
    maxRows: 10,
    guard: { readOnly: true, allowWrite: false },
  });
  assert.equal(executed[0], "select * from t");
});
