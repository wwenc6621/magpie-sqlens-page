/**
 * 页面与 daemon 之间的 HTTP 客户端。
 *
 * 页面令牌只保存在内存与 URL fragment 中，所有请求统一附加 Bearer 头；
 * SSE 也用 fetch 读取，因为 EventSource 无法携带 Authorization 头。
 */

let pageToken = "";

/**
 * 计算 API 前缀。
 *
 * 桌面窗口直接访问 `/app/`，前缀为 `/api`；经 magpie web 的页面服务
 * 转发时，地址形如 `.../_magpie/service/app/`，前缀必须保留转发路径，
 * 否则请求会落到 magpie 自身的 `/api`。
 */
function apiBase() {
  const path = location.pathname;
  const index = path.lastIndexOf("/app/");
  return index >= 0 ? path.slice(0, index) + "/api" : "/api";
}

/** 设置当前页面的访问令牌。 */
export function setToken(token) {
  pageToken = String(token || "");
}

/** 返回带认证头的请求头。 */
function authHeaders(extra) {
  return {
    authorization: `Bearer ${pageToken}`,
    ...extra,
  };
}

/** 解析错误响应，优先使用服务端返回的 error 字段。 */
async function toError(response) {
  const text = await response.text().catch(() => "");
  let message = text;
  try {
    const body = JSON.parse(text);
    if (body && typeof body.error === "string") { message = body.error; }
  } catch {
    /* 非 JSON 错误直接使用原文 */
  }
  return new Error(message || `HTTP ${response.status}`);
}

/**
 * 调用一个 JSON API。
 *
 * @param {string} path 以 / 开头的路径，例如 /connections
 * @param {{method?:string, body?:unknown, signal?:AbortSignal}} [options]
 */
export async function api(path, options = {}) {
  const method = options.method || "GET";
  const headers = authHeaders();
  let body;
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const response = await fetch(`${apiBase()}${path}`, {
    method,
    headers,
    body,
    signal: options.signal,
  });
  if (!response.ok) { throw await toError(response); }
  if (response.status === 204) { return null; }
  const text = await response.text();
  if (!text) { return null; }
  return JSON.parse(text);
}

/**
 * 读取 SSE 流。
 *
 * 返回一个异步函数，调用后开始消费；每次收到 data 行就交给 onEvent。
 * 取消时通过 AbortSignal 让 fetch 断开，daemon 会停止生成。
 *
 * @param {string} path
 * @param {{method?:string, body?:unknown, signal?:AbortSignal, onEvent:(data:unknown)=>void}} options
 */
export async function stream(path, options) {
  const method = options.method || "GET";
  const headers = authHeaders();
  let body;
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const response = await fetch(`${apiBase()}${path}`, {
    method,
    headers,
    body,
    signal: options.signal,
  });
  if (!response.ok) { throw await toError(response); }
  if (!response.body) { throw new Error("服务端没有返回数据流"); }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) { break; }
    buffer += decoder.decode(value, { stream: true });
    let boundary = buffer.indexOf("\n\n");
    while (boundary >= 0) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const payload = block
        .split("\n")
        .filter(line => line.startsWith("data:"))
        .map(line => line.slice(5).trim())
        .join("\n")
        .trim();
      if (payload) {
        try {
          options.onEvent(JSON.parse(payload));
        } catch {
          /* 心跳或非 JSON 数据忽略 */
        }
      }
      boundary = buffer.indexOf("\n\n");
    }
  }
}
