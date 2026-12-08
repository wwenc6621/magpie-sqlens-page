/**
 * magpie Library 的 MCP 条目注册。
 *
 * magpie 从 `~/.config/magpie/library.json` 读取 MCP 服务清单，再按
 * `applied` 下发给各助手。本模块在插件启动后把真实的 MCP 端点与共享
 * 令牌写入名为 `sqlens` 的条目，使旧扩展配置可以无缝迁移。
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Library 中使用的条目名，与旧 sqlens-vscode 保持一致。 */
const ENTRY_NAME = "sqlens";
/** 需要清理的历史条目名，避免同名工具重复下发。 */
const LEGACY_NAMES = new Set(["magpie-sqlens", "sqlens-magpie"]);
/** 新建条目时默认下发的助手。 */
const DEFAULT_AGENTS = ["claude", "codex"];

/**
 * 返回 Library 配置文件路径。
 *
 * @returns {string} 绝对路径
 */
export function libraryFilePath() {
  if (process.env.SQLENS_LIBRARY_FILE) { return process.env.SQLENS_LIBRARY_FILE; }
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "magpie", "library.json");
}

/**
 * 读取 Library 内容。
 *
 * 文件缺失时返回空骨架；JSON 损坏时抛出错误，由调用方记录日志并跳过
 * 注册，避免覆盖用户已有配置。
 *
 * @param {string} file Library 路径
 * @returns {{data:object, text:string}} 解析结果与原始文本
 */
function readLibrary(file) {
  if (!existsSync(file)) {
    return {
      data: { instructions: "", mcp: [], skills: [], applied: {}, icons: {} },
      text: "",
    };
  }
  const text = readFileSync(file, "utf8");
  const data = JSON.parse(text);
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Library 根节点不是对象");
  }
  return { data, text };
}

/**
 * 推断 Library 的缩进与结尾换行，写入时保持原有风格。
 *
 * @param {string} text 原始文本
 * @returns {{indent:string, trailingNewline:boolean}} 格式信息
 */
function detectFormat(text) {
  const match = /\n([ \t]+)"/.exec(text || "");
  return {
    indent: match ? match[1] : "  ",
    trailingNewline: !text || text.endsWith("\n"),
  };
}

/**
 * 以原子方式写入 Library。
 *
 * 先写同目录临时文件再重命名，避免 magpie 读到半截 JSON。
 *
 * @param {string} file 目标路径
 * @param {string} content 完整内容
 */
function writeAtomic(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, content, { mode: 0o600 });
  try { chmodSync(temp, 0o600); } catch { /* 权限收紧失败不影响写入 */ }
  renameSync(temp, file);
}

/**
 * 把端点与令牌注册到 Library。
 *
 * 已存在 `sqlens` 条目时只更新 transport、url、headers 与 agents，保留
 * 其他字段；同时把条目名追加到各助手的 `applied[agent].mcp`，保证
 * magpie 会真正下发配置。
 *
 * @param {{url:string, token:string, file?:string, agents?:string[]}} options 注册参数
 * @returns {{updated:boolean, file:string, entry:object|null, removed:string[]}} 注册结果
 */
export function registerSqlensMcp(options) {
  const file = options.file || libraryFilePath();
  const url = String(options.url || "").trim();
  const token = String(options.token || "").trim();
  if (!url || !token) {
    return { updated: false, file, entry: null, removed: [] };
  }

  const { data, text } = readLibrary(file);
  const before = JSON.stringify(data);
  const format = detectFormat(text);

  if (!Array.isArray(data.mcp)) { data.mcp = []; }
  if (!Array.isArray(data.skills)) { data.skills = []; }
  if (!data.applied || typeof data.applied !== "object" || Array.isArray(data.applied)) {
    data.applied = {};
  }

  const removed = [];
  data.mcp = data.mcp.filter(item => {
    if (!item || typeof item !== "object") { return true; }
    if (LEGACY_NAMES.has(item.name)) {
      removed.push(item.name);
      return false;
    }
    return true;
  });

  let entry = data.mcp.find(item => item?.name === ENTRY_NAME);
  if (!entry) {
    entry = {
      name: ENTRY_NAME,
      transport: "http",
      url,
      headers: {},
      agents: Array.isArray(options.agents) && options.agents.length > 0
        ? [...options.agents]
        : [...DEFAULT_AGENTS],
    };
    data.mcp.push(entry);
  }

  entry.transport = "http";
  entry.url = url;
  entry.headers = { ...(entry.headers && typeof entry.headers === "object" ? entry.headers : {}) };
  entry.headers.Authorization = `Bearer ${token}`;
  // 旧的 stdio 配置字段与 http 传输互斥，迁移时一并清理。
  delete entry.command;
  delete entry.args;
  delete entry.env;

  const agents = Array.isArray(entry.agents) && entry.agents.length > 0
    ? entry.agents.filter(item => typeof item === "string" && item)
    : [...DEFAULT_AGENTS];
  entry.agents = agents;

  for (const agent of agents) {
    const applied = data.applied[agent] && typeof data.applied[agent] === "object"
      ? data.applied[agent]
      : (data.applied[agent] = {});
    if (!Array.isArray(applied.mcp)) { applied.mcp = []; }
    if (!applied.mcp.includes(ENTRY_NAME)) { applied.mcp.push(ENTRY_NAME); }
  }

  if (JSON.stringify(data) === before) {
    return { updated: false, file, entry, removed };
  }

  const body = JSON.stringify(data, null, format.indent);
  writeAtomic(file, format.trailingNewline ? `${body}\n` : body);
  return { updated: true, file, entry, removed };
}
