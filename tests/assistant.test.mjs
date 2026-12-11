/**
 * Sqlens AI 对话服务测试：agent 配置读取、会话落盘与工具调用轮次。
 */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { importTs } from "./helpers/ts-import.mjs";

/**
 * 创建测试用临时目录。
 *
 * @returns {string} 目录绝对路径
 */
function tempDir() {
  return mkdtempSync(join(tmpdir(), "sqlens-assistant-"));
}

/**
 * 删除测试目录。
 *
 * @param {string} dir 目录路径
 */
function cleanDir(dir) {
  rmSync(dir, { recursive: true, force: true });
}

/**
 * 构造可读的 agent 配置文件内容。
 *
 * @param {string} modelId 模型 id
 * @returns {object} 配置对象
 */
function agentConfig(modelId = "gpt-test") {
  return {
    version: 1,
    baseURL: "http://127.0.0.1:9000/v1",
    gatewayKey: "secret-gateway-key",
    models: [{
      id: modelId,
      name: "测试模型",
      context: 128000,
      output: 8192,
      images: false,
      efforts: [],
    }],
  };
}

/** 读取 agent 配置应只暴露模型，不泄露网关密钥。 */
test("agent 配置下发时隐藏网关密钥", async () => {
  const dir = tempDir();
  try {
    const file = join(dir, "agent.json");
    writeFileSync(file, JSON.stringify(agentConfig()));
    const { AssistantAgentService } = await importTs("daemon/src/services/assistantAgent.ts");
    const service = new AssistantAgentService(file);

    const config = service.getConfig();
    assert.equal(config.enabled, true);
    assert.equal(config.models.length, 1);
    assert.equal(config.models[0].id, "gpt-test");
    assert.equal(config.defaultModel, "gpt-test");
    assert.equal(JSON.stringify(config).includes("secret-gateway-key"), false);

    const connection = service.connection();
    assert.equal(connection.baseURL, "http://127.0.0.1:9000/v1");
    assert.equal(connection.gatewayKey, "secret-gateway-key");
  } finally {
    cleanDir(dir);
  }
});

/** 配置缺失或损坏时应返回未启用，而不是静默回退。 */
test("agent 配置缺失时返回未启用", async () => {
  const dir = tempDir();
  try {
    const { AssistantAgentService } = await importTs("daemon/src/services/assistantAgent.ts");
    const service = new AssistantAgentService(join(dir, "missing.json"));
    const config = service.getConfig();
    assert.equal(config.enabled, false);
    assert.deepEqual(config.models, []);
    assert.match(config.notice, /Agents/);
    assert.equal(service.connection(), null);

    const file = join(dir, "broken.json");
    writeFileSync(file, "{");
    const broken = new AssistantAgentService(file);
    assert.equal(broken.getConfig().enabled, false);
  } finally {
    cleanDir(dir);
  }
});

/** 文件更新后应按 mtime 重新读取模型列表。 */
test("agent 配置变化后重新加载", async () => {
  const dir = tempDir();
  try {
    const file = join(dir, "agent.json");
    writeFileSync(file, JSON.stringify(agentConfig("model-a")));
    const { AssistantAgentService } = await importTs("daemon/src/services/assistantAgent.ts");
    const service = new AssistantAgentService(file);
    assert.equal(service.getConfig().models[0].id, "model-a");

    writeFileSync(file, JSON.stringify(agentConfig("model-b")));
    const next = new Date(Date.now() + 2000);
    utimesSync(file, next, next);
    assert.equal(service.getConfig().models[0].id, "model-b");
  } finally {
    cleanDir(dir);
  }
});

/** 会话应支持新建、追加、改名、分页与删除。 */
test("会话文件支持增删改查", async () => {
  const dir = tempDir();
  try {
    const { ConversationService } = await importTs("daemon/src/services/conversations.ts");
    const service = new ConversationService(dir);
    const first = service.create({ model: "gpt-test" });
    assert.match(first.id, /^[a-f0-9]{16}$/);

    const message = {
      id: "m1",
      role: "user",
      content: "  统计最近七天订单量  ",
      createdAt: Date.now(),
    };
    const appended = service.appendMessages(first.id, [message]);
    assert.equal(appended.title, "统计最近七天订单量");
    assert.equal(appended.messages.length, 1);

    const updated = service.update(first.id, {
      title: "订单统计",
      model: "model-b",
      connection: { id: "c1", name: "本地库" },
    });
    assert.equal(updated.title, "订单统计");
    assert.equal(updated.model, "model-b");
    assert.equal(updated.connection.name, "本地库");

    service.create({ title: "第二个会话" });
    const page = service.list(0, 1);
    assert.equal(page.total, 2);
    assert.equal(page.items.length, 1);
    assert.equal(service.list(Number.NaN, Number.NaN).items.length, 2);

    const file = join(dir, `${first.id}.json`);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).title, "订单统计");
    assert.equal(service.get("../escape"), null);
    assert.equal(service.remove(first.id), true);
    assert.equal(service.get(first.id), null);
  } finally {
    cleanDir(dir);
  }
});

/** 清空会话应删除全部会话文件，并返回实际删除数量。 */
test("清空会话删除全部记录", async () => {
  const dir = tempDir();
  try {
    const { ConversationService } = await importTs("daemon/src/services/conversations.ts");
    const service = new ConversationService(dir);
    service.create({ title: "第一个会话" });
    service.create({ title: "第二个会话" });
    const keep = join(dir, "note.txt");
    writeFileSync(keep, "keep");

    assert.equal(service.clear(), 2);
    assert.equal(service.list().total, 0);
    assert.equal(existsSync(keep), true);
    assert.equal(service.clear(), 0);
  } finally {
    cleanDir(dir);
  }
});

/**
 * 构造只返回一次 SSE 数据的假响应。
 *
 * @param {string[]} chunks 文本分片
 * @returns {object} fetch 响应
 */
function sseResponse(chunks) {
  let index = 0;
  const reader = {
    /**
     * 返回下一个分片。
     *
     * @returns {Promise<{done:boolean, value?:Uint8Array}>} 分片结果
     */
    async read() {
      if (index >= chunks.length) { return { done: true }; }
      return { done: false, value: new TextEncoder().encode(chunks[index++]) };
    },
  };
  return {
    ok: true,
    status: 200,
    body: { getReader: () => reader },
  };
}

/**
 * 生成一次工具调用的 SSE 分片。
 *
 * @param {string} id 工具调用 id
 * @returns {string} SSE 文本
 */
function toolCallChunk(id) {
  return `data: ${JSON.stringify({
    choices: [{
      delta: {
        tool_calls: [{
          index: 0,
          id,
          function: { name: "list_connections", arguments: "{}" },
        }],
      },
      finish_reason: "tool_calls",
    }],
  })}\n\n`;
}

/**
 * 生成一次文本增量的 SSE 分片。
 *
 * @param {string} text 文本
 * @returns {string} SSE 文本
 */
function contentChunk(text) {
  return `data: ${JSON.stringify({
    choices: [{ delta: { content: text }, finish_reason: "stop" }],
  })}\n\n`;
}

/**
 * 构造对话服务与依赖。
 *
 * @param {string} dir 会话目录
 * @returns {Promise<object>} 服务与记录容器
 */
async function createAssistant(dir) {
  const { AssistantService } = await importTs("daemon/src/services/assistant.ts");
  const { ConversationService } = await importTs("daemon/src/services/conversations.ts");
  const conversations = new ConversationService(dir);
  const conversation = conversations.create({ model: "gpt-test" });
  const activity = [];
  const assistant = new AssistantService({
    agent: {
      connection: () => ({
        baseURL: "http://gateway.test/v1",
        gatewayKey: "secret",
        models: [{ id: "gpt-test", name: "测试模型" }],
      }),
    },
    conversations,
    aiActivity: {
      add: entry => {
        activity.push(entry);
        return entry;
      },
    },
    tools: {
      connections: {
        list: () => [],
        getActiveId: () => "c1",
      },
      queries: {
        run: async () => ({ columns: [], rows: [] }),
      },
      settings: {
        get: () => ({
          mcpAllowedConnections: [],
          mcpBlockedTables: [],
          readOnly: true,
          maxRows: 100,
          timeoutMs: 1000,
        }),
      },
    },
  });
  return { assistant, conversations, conversation, activity };
}

/**
 * 构造 SSE 响应对象并收集事件。
 *
 * @returns {{res:object, events:object[]}} 响应与事件
 */
function sseResponseRecorder() {
  const events = [];
  const res = new EventEmitter();
  res.destroyed = false;
  res.writableEnded = false;
  res.headersSent = false;
  res.writeHead = () => { res.headersSent = true; };
  res.write = chunk => {
    const line = String(chunk).trim();
    if (line.startsWith("data:")) {
      try {
        events.push(JSON.parse(line.slice(5).trim()));
      } catch {
        /* 忽略非 JSON 心跳 */
      }
    }
    return true;
  };
  res.end = () => { res.writableEnded = true; };
  return { res, events };
}

/** 一次工具调用后应回填结果并继续生成最终回答。 */
test("对话在工具调用后继续流式输出", async () => {
  const dir = tempDir();
  const originalFetch = globalThis.fetch;
  const calls = [];
  try {
    const { assistant, conversations, conversation, activity } = await createAssistant(dir);
    const responses = [
      sseResponse([toolCallChunk("call-1")]),
      sseResponse([contentChunk("已列出"), contentChunk("连接。")]),
    ];
    globalThis.fetch = async (_url, options) => {
      calls.push(JSON.parse(options.body));
      return responses.shift();
    };

    const { res, events } = sseResponseRecorder();
    await assistant.stream({
      conversationId: conversation.id,
      model: "gpt-test",
      message: "列出连接",
      context: { connectionId: "c1", name: "本地库", type: "mysql" },
    }, new EventEmitter(), res);

    assert.equal(calls.length, 2);
    assert.equal(activity.length, 1);
    assert.equal(activity[0].client, "Sqlens AI");
    assert.equal(activity[0].tool, "list_connections");
    assert.equal(calls[1].messages.some(item => item.role === "tool"), true);
    assert.equal(events.filter(item => item.type === "delta").map(item => item.content).join(""), "已列出连接。");
    assert.equal(events.at(-1).type, "done");

    const saved = conversations.get(conversation.id);
    assert.equal(saved.messages.length, 2);
    assert.equal(saved.messages[1].content, "已列出连接。");
    assert.deepEqual(saved.messages[1].tools, ["list_connections"]);
  } finally {
    globalThis.fetch = originalFetch;
    cleanDir(dir);
  }
});

/** 工具轮次达到 100 次后应停止继续执行。 */
test("工具调用不超过一百轮", async () => {
  const dir = tempDir();
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  try {
    const { assistant, conversation, activity } = await createAssistant(dir);
    globalThis.fetch = async () => {
      fetchCount += 1;
      return sseResponse([toolCallChunk(`call-${fetchCount}`)]);
    };

    const { res, events } = sseResponseRecorder();
    await assistant.stream({
      conversationId: conversation.id,
      model: "gpt-test",
      message: "反复查询",
    }, new EventEmitter(), res);

    assert.equal(fetchCount, 101);
    assert.equal(activity.length, 100);
    assert.equal(events.some(item => item.type === "notice"), true);
    assert.equal(events.at(-1).type, "done");
  } finally {
    globalThis.fetch = originalFetch;
    cleanDir(dir);
  }
});
