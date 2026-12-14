/** 页面语言代码与翻译入口。 */

/** 支持的语言包。未包含在其中的语言统一回退到英文。 */
export const SUPPORTED_LOCALES = Object.freeze(["en", "zh"]);

/** 默认语言：没有语言包或语言无法识别时使用英文。 */
export const DEFAULT_LOCALE = "en";

let currentLocale = DEFAULT_LOCALE;

/** 归一化语言代码：先精确匹配，再匹配基础语言，最终回退英文。 */
export function normalizeLocale(raw) {
  const text = String(raw || "").trim().toLowerCase().replace(/_/g, "-");
  if (!text) { return DEFAULT_LOCALE; }
  if (SUPPORTED_LOCALES.includes(text)) { return text; }
  const base = text.split("-")[0];
  return SUPPORTED_LOCALES.includes(base) ? base : DEFAULT_LOCALE;
}

/** 从 URL hash 读取 Magpie 传入的语言代码。 */
export function localeFromHash() {
  return normalizeLocale(new URLSearchParams(location.hash.replace(/^#/, "")).get("lang"));
}

/** 读取当前页面语言。 */
export function getLocale() {
  return currentLocale;
}

/** 设置当前页面语言并记录诊断日志。 */
export function setLocale(locale) {
  const next = normalizeLocale(locale);
  if (next !== currentLocale) {
    console.info("[sqlens] locale changed", currentLocale, next);
  }
  currentLocale = next;
  document.documentElement.lang = next;
  return next;
}

/** 按当前语言翻译文案；未收录的文案原样返回。 */
export function t(key) {
  return translations[currentLocale]?.[key] ?? key;
}

/**
 * 主页面文案字典。
 *
 * 中文原文直接作为键，英文包逐条提供对应译文；未收录条目沿用原文。
 * SQL、Redis、Elasticsearch 等官方命令样例不属于界面文案，不进入字典。
 */
export const translations = {
  en: {
    "连接": "Connections",
    "收藏 SQL": "Saved SQL",
    "编辑器": "Editor",
    "连接与结构": "Connections and structure",
    "刷新连接": "Refresh connections",
    "设置": "Settings",
    "打开 AI 对话": "Open AI chat",
    "筛选连接、表与收藏": "Filter connections, tables and saved SQL",
    "拖动调整高度，双击恢复默认": "Drag to resize, double-click to reset",
    "调整连接与 Schema 的高度": "Resize connections and schema",
    "调整 Schema 与收藏的高度": "Resize schema and saved SQL",
    "未连接": "Not connected",
    "执行中": "Running",
    "已连接": "Connected",
    "未选择连接": "No connection selected",
    "已取消": "Cancelled",
    "生成执行计划": "Generating query plan",
    "计划已生成": "Query plan generated",
    "计划失败": "Query plan failed",
    "调整左侧宽度": "Resize sidebar",
    "SQL 编辑器与控制台": "SQL editor and console",
    "AI 助手": "AI assistant",
    "历史会话": "Chat history",
    "新建会话": "New chat",
    "描述要生成的查询，Enter 发送，Shift+Enter 换行": "Describe the query to generate. Enter to send, Shift+Enter for a new line",
    "选择模型": "Select model",
    "发送": "Send",
    "清空历史会话": "Clear chat history",
    "关闭历史会话": "Close chat history",
    "拖动调整对话栏宽度，双击恢复默认": "Drag to resize the chat pane, double-click to reset",
    "调整对话栏宽度": "Resize chat pane",
    "返回行数上限": "Row limit",
    "查看执行计划": "View query plan",
    "计划": "Plan",
    "整理缩进": "Format indentation",
    "整理": "Format",
    "收藏当前 SQL": "Save current SQL",
    "收藏": "Save",
    "打开仪表盘": "Open dashboard",
    "仪表盘": "Dashboard",
    "取消当前查询": "Cancel current query",
    "运行选区或当前语句（⌘↵ 或 ⌘R），全部执行（⇧⌘↵）": "Run selection or current statement (⌘↵ or ⌘R); run all (⇧⌘↵)",
    "运行": "Run",
    "SQL 页签": "SQL tabs",
    "行 1，列 1": "Line 1, Column 1",
    "调整编辑器高度": "Resize editor",
    "MCP 配置": "MCP configuration",
    "AI 活动": "AI activity",
    "没有可导入的连接": "No connections to import",
    "含密码": "Contains password",
    "JSON 视图按当前页展示": "JSON view shows the current page",
    "新建查询": "New query",
    "请先选择并连接数据库": "Select and connect a database first",
    "请先选择连接": "Select a connection first",
    "缺少页面令牌，请从 magpie 侧栏重新打开": "Missing page token. Reopen the page from the Magpie sidebar.",
    "未授权": "Unauthorized",
    "加载中": "Loading",
    "加载中…": "Loading…",
    "连接成功": "Connected",
    "连接失败": "Connection failed",
    "连接中": "Connecting",
    "连接已更新": "Connection updated",
    "连接已删除": "Connection deleted",
    "连接已刷新": "Connection refreshed",
    "连接已新增": "Connection added",
    "查询失败": "Query failed",
    "查询完成": "Query completed",
    "查询执行中": "Executing query",
    "还没有结果": "No results yet",
    "结果": "Results",
    "历史": "History",
    "日志": "Logs",
    "筛选结果": "Filter results",
    "表格视图": "Table view",
    "JSON 视图": "JSON view",
    "清空结果": "Clear results",
    "清空日志": "Clear logs",
    "清空执行历史": "Clear execution history",
    "关闭": "Close",
    "确定": "OK",
    "取消": "Cancel",
    "保存": "Save",
    "删除": "Delete",
    "复制": "Copy",
    "复制失败，请检查剪贴板权限": "Copy failed. Check clipboard permissions.",
    "导出": "Export",
    "导入": "Import",
    "名称": "Name",
    "类型": "Type",
    "主机": "Host",
    "端口": "Port",
    "用户名": "Username",
    "密码": "Password",
    "默认数据库": "Default database",
    "测试连接": "Test connection",
    "新建连接": "New connection",
    "编辑连接": "Edit connection",
    "删除连接": "Delete connection",
    "断开连接": "Disconnect",
    "打开": "Open",
    "打开表": "Open table",
    "打开键值": "Open key",
    "查看结构": "View structure",
    "查看 DDL": "View DDL",
    "查看索引": "View indexes",
    "查看 ER 图": "View ER diagram",
    "复制 SQL": "Copy SQL",
    "复制表名": "Copy table name",
    "复制列名": "Copy column name",
    "生成测试数据": "Generate test data",
    "导出数据": "Export data",
    "导入数据": "Import data",
    "重命名": "Rename",
    "复制表": "Duplicate table",
    "清空表": "Truncate table",
    "删除表": "Drop table",
    "关闭其他标签": "Close Other Tabs",
    "关闭所有标签": "Close All Tabs",
    "关闭其他": "Close Others",
    "关闭全部": "Close All",
    "关闭页签": "Close Tab",
    "关闭其他页签": "Close Other Tabs",
    "关闭所有页签": "Close All Tabs",
    "行": "Ln",
    "列": "Col",
    "暂无官方语法样例": "No official syntax examples",
    "正在执行查询": "Executing query",
    "可以点击编辑器右上角的取消按钮。": "Use the Cancel button at the top right of the editor.",
    "在编辑器中按 ⌘↵ 或 ⌘R 运行 SQL。": "Press ⌘↵ or ⌘R in the editor to run SQL.",
    "会话已失效": "Session expired",
    "Redis 命令行": "Redis CLI",
    "与 redis-cli 一致，每行一条命令。点击示例插入编辑器。": "Compatible with redis-cli, one command per line. Click an example to insert it into the editor.",
    "连通性": "Connectivity",
    "浏览字符串键": "Browse string keys",
    "读取字符串": "Read string",
    "读取哈希": "Read hash",
    "读取列表": "Read list",
    "读取集合": "Read set",
    "读取有序集合": "Read sorted set",
    "查看流信息": "View stream information",
    "查看键类型与 TTL": "View key type and TTL",
    "插入": "Insert",
    "写入字符串": "Write string",
    "追加字符串": "Append string",
    "写入哈希字段": "Write hash field",
    "写入列表": "Write list",
    "加入集合": "Add to set",
    "加入有序集合": "Add to sorted set",
    "删除键": "Delete key",
    "设置过期时间": "Set expiration",
    "Elasticsearch Console": "Elasticsearch Console",
    "与 Kibana Console 一致，点击示例插入编辑器。": "Compatible with Kibana Console. Click an example to insert it into the editor.",
    "集群健康检查": "Cluster health",
    "查看映射": "View mappings",
    "搜索文档": "Search documents",
    "写入文档": "Index document",
    "批量写入文档": "Bulk index documents",
    "MongoDB Shell": "MongoDB Shell",
    "与 mongosh 一致，每行一条命令。点击示例插入编辑器。": "Compatible with mongosh, one command per line. Click an example to insert it into the editor.",
    "切换数据库": "Switch database",
    "查看集合": "List collections",
    "查询文档": "Find documents",
    "查询单个文档": "Find one document",
    "聚合查询": "Aggregate documents",
    "更新文档": "Update one document",
    "批量更新文档": "Update many documents",
    "替换文档": "Replace one document",
    "删除文档": "Delete one document",
    "批量删除文档": "Delete many documents",
    "ClickHouse SQL": "ClickHouse SQL",
    "与 clickhouse-client 一致，每行一条 SQL。点击示例插入编辑器。": "Compatible with clickhouse-client, one statement per line. Click an example to insert it into the editor.",
    "查看数据库": "Show databases",
    "查看数据表": "Show tables",
    "查看建表语句": "Show create table",
    "查看字段结构": "Describe table",
    "查询数据": "Query data",
    "插入数据": "Insert data",
    "Redis 模式": "Redis mode",
    "单机": "Standalone",
    "集群": "Cluster",
    "哨兵": "Sentinel",
    "集群/哨兵节点（每行 host:port）": "Cluster/Sentinel nodes (one host:port per line)",
    "哨兵主节点名称": "Sentinel master name",
    "启用 TLS": "Enable TLS",
    "连接字符串（可选）": "Connection string (optional)",
    "认证源（可选）": "Auth source (optional)",
    "Cloud ID（可选）": "Cloud ID (optional)",
    "API Key（可选）": "API key (optional)",
    "跳过证书校验": "Skip TLS verification",
    "使用 HTTPS": "Use HTTPS",
    "认证方式": "Authentication",
    "SQL Server 身份验证": "SQL Server authentication",
    "Windows（NTLM）": "Windows (NTLM)",
    "Azure AD（服务主体）": "Azure AD (service principal)",
    "域（NTLM）": "Domain (NTLM)",
    "客户端 ID（Azure AD）": "Client ID (Azure AD)",
    "租户 ID（Azure AD）": "Tenant ID (Azure AD)",
    "客户端密钥（Azure AD）": "Client secret (Azure AD)",
    "加密连接": "Encrypt connection",
    "信任服务器证书": "Trust server certificate",
  },
  zh: {},
};
