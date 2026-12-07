/**
 * 会话存储测试：创建、追加、更新、删除、清空与原子写入。
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { importTs } from "./helpers/ts-import.mjs";

/**
 * 创建独立的数据目录与存储实例。
 *
 * @returns {Promise<{store:object, file:string, dir:string}>} 存储实例与文件路径
 */
async function createStore() {
  const { SessionStore } = await importTs("daemon/src/services/sessions.ts");
  const dir = mkdtempSync(join(tmpdir(), "sqlens-sessions-"));
  const file = join(dir, "sessions.json");
  return { store: new SessionStore(file), file, dir };
}

/** 新建会话应写入磁盘，并带有标题与时间戳。 */
test("创建会话并持久化", async () => {
  const { store, file } = await createStore();
  const session = store.create({ title: "排查订单", connectionId: "c1", database: "demo" });

  assert.ok(session.id);
  assert.equal(session.title, "排查订单");
  assert.equal(session.messages.length, 0);
  assert.ok(existsSync(file));

  const raw = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(raw.version, 1);
  assert.equal(raw.sessions[0].id, session.id);
  assert.equal(existsSync(`${file}.tmp`), false);
});

/** 首条用户消息应自动成为默认标题。 */
test("追加消息并自动命名会话", async () => {
  const { store } = await createStore();
  const session = store.create();
  assert.equal(session.title, "新会话");

  const message = store.append(session.id, { role: "user", content: "查询近七天的订单量" });
  assert.ok(message.id);
  assert.equal(message.createdAt > 0, true);

  const updated = store.get(session.id);
  assert.equal(updated.title, "查询近七天的订单量");
  assert.equal(updated.messages.length, 1);
  assert.equal(updated.messages[0].role, "user");
});

/** 摘要只携带最后一条消息，不返回完整消息列表。 */
test("会话摘要只包含最后一条消息片段", async () => {
  const { store } = await createStore();
  const session = store.create({ title: "摘要" });
  store.append(session.id, { role: "user", content: "第一条" });
  store.append(session.id, { role: "assistant", content: "第二条".repeat(80) });

  const [summary] = store.summaries();
  assert.equal(summary.id, session.id);
  assert.equal(summary.messageCount, 2);
  assert.equal(summary.lastMessage.length, 120);
  assert.equal(summary.messages, undefined);
});

/** 更新标题、连接与草稿后应保留消息。 */
test("更新会话元数据与草稿", async () => {
  const { store } = await createStore();
  const session = store.create({ title: "旧标题" });
  store.append(session.id, { role: "user", content: "保留我" });

  const updated = store.update(session.id, {
    title: "新标题",
    connectionId: "c2",
    database: "other",
    draft: "select * from t",
  });
  assert.equal(updated.title, "新标题");
  assert.equal(updated.connectionId, "c2");
  assert.equal(updated.database, "other");
  assert.equal(updated.draft, "select * from t");
  assert.equal(updated.messages.length, 1);
  assert.equal(updated.updatedAt >= session.updatedAt, true);
});

/** 清空消息应保留会话本身与标题。 */
test("清空消息保留会话", async () => {
  const { store } = await createStore();
  const session = store.create({ title: "保留标题" });
  store.append(session.id, { role: "user", content: "删除我" });

  const cleared = store.clearMessages(session.id);
  assert.equal(cleared.title, "保留标题");
  assert.equal(cleared.messages.length, 0);
  assert.equal(store.list().length, 1);
});

/** 删除单个会话与清空全部会话应写入磁盘。 */
test("删除与清空会话", async () => {
  const { store, file } = await createStore();
  const first = store.create({ title: "一" });
  store.create({ title: "二" });

  store.remove(first.id);
  assert.equal(store.list().length, 1);
  assert.equal(store.get(first.id), undefined);

  store.clear();
  assert.equal(store.list().length, 0);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { version: 1, sessions: [] });
});

/** 新实例应读到上一个实例写入的数据。 */
test("重新加载后仍能读取会话", async () => {
  const { store, file } = await createStore();
  const session = store.create({ title: "持久化" });
  store.append(session.id, { role: "user", content: "hello" });

  const { SessionStore } = await importTs("daemon/src/services/sessions.ts");
  const reopened = new SessionStore(file);
  assert.equal(reopened.get(session.id).messages[0].content, "hello");
});

/** 更新不存在的会话应报错，避免静默丢数据。 */
test("更新不存在的会话报错", async () => {
  const { store } = await createStore();
  assert.throws(() => store.update("missing", { title: "x" }), /Session not found/);
  assert.throws(() => store.clearMessages("missing"), /Session not found/);
});
