/**
 * magpie 页面带路脚本。
 *
 * magpie 的插件页面运行在 sandbox="allow-scripts" 的框架中，CSP 禁止
 * fetch、WebSocket 与存储，唯一可靠的联网动作是把自身导航到插件服务。
 * 因此这里只做三件事：读取窗口主题与令牌、拼出固定端口地址、立即跳转。
 *
 * 宿主不再向插件目录写 session.js；固定端口由 package.json 的
 * magpie.page.service.port 与插件选项共同保证。
 */
(function () {
  "use strict";

  var DEFAULT_PORT = 3488;
  var status = document.getElementById("status");
  var said = document.getElementById("said");
  var detail = document.getElementById("detail");
  var actions = document.getElementById("actions");
  var retry = document.getElementById("retry");
  var navigated = false;

  /** 把界面切到失败态，并显示可操作的说明。 */
  function fail(message, hint) {
    if (!status || !said) { return; }
    status.setAttribute("data-state", "error");
    said.textContent = message;
    if (detail) { detail.textContent = hint || ""; }
    if (actions) { actions.hidden = false; }
  }

  /** 记录一次跳转；超时后仍停留在本页说明服务没有响应。 */
  function armTimeout(port) {
    setTimeout(function () {
      if (navigated && document.visibilityState === "hidden") { return; }
      fail(
        "本地服务没有响应",
        "请确认 magpie 正在运行，并已启用 Sqlens 插件。\n服务地址：127.0.0.1:" + port,
      );
    }, 25000);
  }

  /** 判断当前页面是否从本机打开；magpie web 远程访问时需要服务转发。 */
  function isLoopback(host) {
    var value = String(host || "").toLowerCase().replace(/^\[|\]$/g, "");
    return value === "" || value === "localhost" || value.endsWith(".localhost")
      || value === "::1" || /^127\./.test(value);
  }

  /** 把查询参数拼到服务地址上，兼容地址已带查询串的情况。 */
  function withQuery(base, params) {
    var text = params.toString();
    if (!text) { return base; }
    return base + (base.indexOf("?") >= 0 ? "&" : "?") + text;
  }

  /** 读取 magpie 桥接层提供的主题、令牌与服务转发地址。 */
  async function readBridge() {
    var result = { theme: "", tokens: null, lang: "", service: "" };
    try {
      var theme = await window.magpie?.ready;
      if (theme) {
        if (typeof theme.dark === "boolean") { result.theme = theme.dark ? "dark" : "light"; }
        if (theme.tokens && typeof theme.tokens === "object") { result.tokens = theme.tokens; }
        if (typeof theme.lang === "string") { result.lang = theme.lang; }
      }
    } catch {
      /* 没有桥接层时使用兜底主题 */
    }
    try {
      var service = window.magpie?.service;
      if (typeof service === "string" && /^https?:\/\//.test(service)) {
        result.service = service;
      }
    } catch {
      /* 旧版 magpie 没有 service 字段 */
    }
    if (result.theme) { document.documentElement.dataset.theme = result.theme; }
    if (result.lang) { document.documentElement.lang = result.lang; }
    return result;
  }

  /** 把主题、语言与设计令牌编码进查询参数。 */
  function buildParams(bridge) {
    var params = new URLSearchParams();
    if (bridge.theme) { params.set("theme", bridge.theme); }
    if (bridge.lang) { params.set("lang", bridge.lang); }
    if (bridge.tokens) {
      try {
        var slim = {};
        Object.keys(bridge.tokens).forEach(function (key) {
          var value = String(bridge.tokens[key] ?? "").trim();
          if (value) { slim[key] = value; }
        });
        if (Object.keys(slim).length) {
          params.set("tokens", btoa(unescape(encodeURIComponent(JSON.stringify(slim)))));
        }
      } catch {
        /* 令牌编码失败时只带主题 */
      }
    }
    return params;
  }

  /** 主流程：读取环境、拼出目标地址并导航。 */
  async function main() {
    var bridge = await readBridge();
    var port = DEFAULT_PORT;
    var params = buildParams(bridge);

    if (bridge.service) {
      navigated = true;
      armTimeout(port);
      location.replace(withQuery(bridge.service, params));
      return;
    }

    if (!isLoopback(location.hostname)) {
      fail(
        "无法从当前地址连接 Sqlens 服务",
        "Sqlens 服务只监听运行 magpie 那台电脑的 127.0.0.1:" + port
          + "。请在这台电脑上建立 SSH 端口转发，或使用 magpie 桌面窗口打开。",
      );
      return;
    }

    navigated = true;
    armTimeout(port);
    location.replace(withQuery("http://127.0.0.1:" + port + "/", params));
  }

  retry?.addEventListener("click", function () { location.reload(); });
  main().catch(function (error) {
    fail("页面启动失败", error && error.message ? error.message : String(error));
  });
})();
