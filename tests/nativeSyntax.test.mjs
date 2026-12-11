import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

/** 读取页面源码，验证官方语法样例常量与 UI 入口。 */
function mainSource() {
  return readFileSync(new URL("../web/src/main.js", import.meta.url), "utf8");
}

/** Redis 示例必须保持 redis-cli 原生命令语法。 */
test("Redis 语法样例使用原生命令", () => {
  const source = mainSource();
  assert.match(source, /NATIVE_SYNTAX_EXAMPLES/);
  for (const command of ["PING", "SET user:1001", "HSET user:1001", "RPUSH", "SADD", "ZADD", "XADD", "EXPIRE", "SCAN 0 MATCH", "HGETALL", "LRANGE", "SMEMBERS", "ZRANGE", "XINFO STREAM"]) {
    assert.ok(source.includes(command), `缺少 Redis 命令：${command}`);
  }
});

/** Elasticsearch 示例必须保持 Kibana Console 的 METHOD /path 与 JSON 格式。 */
test("Elasticsearch 语法样例使用 Console 请求格式", () => {
  const source = mainSource();
  for (const request of ["GET /_cat/indices?v", "PUT /my-index", "PUT /my-index/_doc/1001", "POST /_bulk", "GET /my-index/_search", "POST /my-index/_search", "GET /my-index/_mapping", "GET /my-index/_count"]) {
    assert.ok(source.includes(request), `缺少 ES 请求：${request}`);
  }
  assert.ok(!/SELECT .* FROM .*elasticsearch/i.test(source));
});

/** 右下角类型标识渲染为品牌图标，并提供点击样例入口。 */
test("编辑器类型标识渲染为语法徽章", () => {
  const source = mainSource();
  assert.match(source, /editorSyntaxBadge/);
  assert.match(source, /syntax-badge/);
  assert.match(source, /openSyntaxHelp/);
  assert.match(source, /data-syntax-insert/);
});

/** 没有官方样例的数据源只展示灰色图标，不可触发浮层。 */
test("无样例类型展示灰色禁用徽章", () => {
  const source = mainSource();
  assert.match(source, /hasSyntaxHelp/);
  assert.match(source, /syntax-badge disabled/);
  assert.match(source, /db-\$\{type\}-grey\.svg/);
});

/** Redis 键浏览与查询执行必须复用 React 数据网格和页签标题。 */
test("Redis 键浏览复用 React 数据网格", () => {
  const source = mainSource();
  assert.match(source, /async function openRedisKey/);
  assert.match(source, /state\.query\.reactKind = "dataGrid"/);
  assert.match(source, /showReactQueryResult\(\{/);
  assert.match(source, /tabTitle: key/);
  assert.match(source, /schemaName: group/);
});

/** Redis 与 Elasticsearch 的编辑器默认语句必须使用官方原生入口。 */
test("Redis 与 Elasticsearch 默认语句使用原生命令", () => {
  const source = mainSource();
  assert.match(source, /function defaultNativeStatement/);
  assert.match(source, /if \(type === "redis"\) \{ return "PING"; \}/);
  assert.match(source, /if \(type === "elasticsearch"\) \{ return "GET \/_cat\/indices\?v"; \}/);
  assert.match(source, /function isDefaultStatement/);
});

/** Redis 两种入口必须共享原生网格上下文，保存后不得回退到 SQL 分页。 */
test("Redis 编辑保存走原生网格回读", () => {
  const main = mainSource();
  const bridge = readFileSync(new URL("../web/src/panel-bridge.js", import.meta.url), "utf8");
  const grid = readFileSync(new URL("../daemon/src/services/grid.ts", import.meta.url), "utf8");
  assert.match(main, /function redisGridTargetFromCommand/);
  assert.match(main, /driverType: conn\.type/);
  assert.match(bridge, /String\(context\.driverType \|\| ""\)\.toLowerCase\(\) === "redis"/);
  assert.match(grid, /isRedisGridRequest/);
  assert.match(grid, /redisPage/);
});

/** 编辑器页签右键必须提供批量关闭操作，避免触发浏览器默认菜单。 */
test("编辑器页签右键提供批量关闭菜单", () => {
  const source = mainSource();
  assert.match(source, /target\.closest\("\.editor-tab"\)/);
  assert.match(source, /menuEntry\("close-other-editor-tabs", "关闭其他标签"/);
  assert.match(source, /menuEntry\("close-all-editor-tabs", "关闭所有标签"\)/);
  assert.match(source, /dom\.editorTabs\?\.addEventListener\("contextmenu", openContextMenu\)/);
  assert.match(source, /function closeOtherEditorTabs/);
  assert.match(source, /function closeAllEditorTabs/);
});
