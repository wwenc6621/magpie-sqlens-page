/**
 * 宿主生命周期测试：确认插件加载不被端口绑定或 daemon 启动阻塞，
 * 且宿主运行期间不向插件目录写入任何文件。
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startHost } from "../lib/host.mjs";

/**
 * 创建临时页面目录与配置目录，测试结束后整体删除。
 *
 * @returns {{pageDir:string, dataDir:string, cleanup:Function}} 临时目录
 */
function tempDirs() {
  const root = mkdtempSync(join(tmpdir(), "sqlens-host-"));
  const pageDir = join(root, "page");
  const dataDir = join(root, "data");
  mkdirSync(pageDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  return {
    pageDir,
    dataDir,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

/**
 * 发起一次本机 HTTP 请求，返回状态、响应头与文本内容。
 *
 * @param {number} port 宿主端口
 * @param {string} path 请求路径
 * @param {Record<string,string>} headers 额外请求头
 * @returns {Promise<{status:number, headers:object, body:string}>} 响应
 */
function request(port, path, headers = {}) {
  return new Promise((resolveRequest, rejectRequest) => {
    const req = http.request({
      host: "127.0.0.1",
      port,
      path,
      method: "GET",
      headers,
      agent: false,
    }, res => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { body += chunk; });
      res.on("end", () => resolveRequest({
        status: res.statusCode || 0,
        headers: res.headers,
        body,
      }));
    });
    req.on("error", rejectRequest);
    req.end();
  });
}

test("startHost 立即返回，页面目录不产生文件", async () => {
  const dirs = tempDirs();
  const previousDelay = process.env.SQLENS_BIND_DELAY_MS;
  const previousConfig = process.env.SQLENS_PAGE_CONFIG;
  process.env.SQLENS_BIND_DELAY_MS = "0";
  process.env.SQLENS_PAGE_CONFIG = dirs.dataDir;
  try {
    const started = Date.now();
    const host = startHost({ port: 0, pageDir: dirs.pageDir });
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 500, `startHost 不应阻塞，实际 ${elapsed}ms`);
    assert.equal(typeof host.tools, "object");
    assert.equal(Object.keys(host.tools).length, 11);

    const port = await host.ready;
    assert.ok(Number.isInteger(port) && port > 0);
    assert.deepEqual(readdirSync(dirs.pageDir), [], "宿主不得向插件目录写文件");

    const root = await request(port, "/");
    assert.equal(root.status, 302);
    assert.match(String(root.headers.location), /^\/app\/#t=[0-9a-f]+/);
    assert.equal(root.headers["cache-control"], "no-store");

    const denied = await request(port, "/api/health");
    assert.equal(denied.status, 401);

    const health = await request(port, "/api/health", {
      authorization: `Bearer ${host.token}`,
    });
    assert.equal(health.status, 200);
    assert.equal(JSON.parse(health.body).ok, true);
    assert.equal(host.daemonStarted, true);
    assert.deepEqual(readdirSync(dirs.pageDir), [], "启动 daemon 后仍不得写插件目录");

    await host.close();
  } finally {
    if (previousDelay === undefined) { delete process.env.SQLENS_BIND_DELAY_MS; }
    else { process.env.SQLENS_BIND_DELAY_MS = previousDelay; }
    if (previousConfig === undefined) { delete process.env.SQLENS_PAGE_CONFIG; }
    else { process.env.SQLENS_PAGE_CONFIG = previousConfig; }
    dirs.cleanup();
  }
});

test("普通加载不创建 daemon，close 释放端口", async () => {
  const dirs = tempDirs();
  const previousDelay = process.env.SQLENS_BIND_DELAY_MS;
  process.env.SQLENS_BIND_DELAY_MS = "0";
  try {
    const host = startHost({ port: 0, pageDir: dirs.pageDir });
    const port = await host.ready;
    assert.equal(host.daemonStarted, false, "未打开页面时不应启动 daemon");
    assert.deepEqual(readdirSync(dirs.pageDir), []);

    await host.close();
    await assert.rejects(request(port, "/"), /ECONNREFUSED/);
  } finally {
    if (previousDelay === undefined) { delete process.env.SQLENS_BIND_DELAY_MS; }
    else { process.env.SQLENS_BIND_DELAY_MS = previousDelay; }
    dirs.cleanup();
  }
});
