/**
 * SQL 执行超时测试：确认驱动请求不再设置执行时长上限。
 */

import assert from "node:assert/strict";
import test from "node:test";
import { importTs } from "./helpers/ts-import.mjs";

/**
 * 构造包含旧超时选项的连接配置。
 *
 * @param {Record<string, unknown>} options 连接选项
 * @returns {object} 连接配置
 */
function createConnection(options = {}) {
  return {
    id: "c1",
    name: "demo",
    type: "unknown",
    host: "127.0.0.1",
    port: 1,
    username: "demo",
    password: "",
    options,
  };
}

/** ClickHouse 查询请求应禁用客户端超时，并忽略连接中的旧配置。 */
test("ClickHouse 查询请求不设置超时", async () => {
  const { ClickHouseDriver } = await importTs("daemon/src/core/drivers/ClickHouseDriver.ts");
  const driver = new ClickHouseDriver();
  const config = driver.buildClientConfig(createConnection({ request_timeout: 1_000 }));

  assert.equal(config.request_timeout, 0);
});

/** MSSQL 查询请求应禁用客户端超时，并忽略连接中的旧配置。 */
test("MSSQL 查询请求不设置超时", async () => {
  const { MSSQLDriver } = await importTs("daemon/src/core/drivers/MSSQLDriver.ts");
  const driver = new MSSQLDriver();
  const config = driver.buildPoolConfig(createConnection({ requestTimeout: 1_000 }));

  assert.equal(config.requestTimeout, 0);
});

/** Elasticsearch 查询请求应禁用客户端超时，并忽略连接中的旧配置。 */
test("Elasticsearch 查询请求不设置超时", async () => {
  const { ElasticsearchDriver } = await importTs("daemon/src/core/drivers/ElasticsearchDriver.ts");
  const driver = new ElasticsearchDriver();
  const config = driver.buildClientOptions(createConnection({ requestTimeout: 1_000 }));

  assert.equal(config.requestTimeout, 0);
});
