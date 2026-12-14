import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const localeSource = await readFile(new URL("../web/src/locale.js", import.meta.url), "utf8");
const htmlSource = await readFile(new URL("../web/index.html", import.meta.url), "utf8");
const bridgeSource = await readFile(new URL("../web/src/panel-bridge.js", import.meta.url), "utf8");
const mainSource = await readFile(new URL("../web/src/main.js", import.meta.url), "utf8");
const aiActivitySource = await readFile(new URL("../webview-ui/src/panels/AiActivity/AiActivityView.tsx", import.meta.url), "utf8");
const bootSource = await readFile(new URL("../page/boot.js", import.meta.url), "utf8");

/** 在隔离作用域内执行语言模块源码，返回导出的函数。 */
async function loadLocaleModule() {
  const moduleUrl = new URL("../web/src/locale.js", import.meta.url);
  return await import(moduleUrl.href);
}

test("语言代码按语言包精确匹配，缺少语言包时回退英文", async () => {
  const locale = await loadLocaleModule();
  assert.equal(locale.normalizeLocale("zh-CN"), "zh");
  assert.equal(locale.normalizeLocale("en-US"), "en");
  assert.equal(locale.normalizeLocale("ja-JP"), "en");
  assert.equal(locale.normalizeLocale(""), "en");
});

test("英文字典覆盖语法样例与页签右键菜单", () => {
  assert.match(localeSource, /\"Redis 命令行\": \"Redis CLI\"/);
  assert.match(localeSource, /\"关闭其他标签\": \"Close Other Tabs\"/);
  assert.match(localeSource, /\"关闭所有标签\": \"Close All Tabs\"/);
  assert.match(localeSource, /\"关闭其他\": \"Close Others\"/);
  assert.match(localeSource, /\"关闭全部\": \"Close All\"/);
  assert.match(localeSource, /\"MongoDB Shell\": \"MongoDB Shell\"/);
  assert.match(localeSource, /\"ClickHouse SQL\": \"ClickHouse SQL\"/);
  assert.match(localeSource, /\"Redis 模式\": \"Redis mode\"/);
});

test("页面默认语言为英文，并从 hash 注入 React 面板语言", () => {
  assert.match(htmlSource, /<html lang=\"en\">/);
  assert.match(htmlSource, /get\('lang'\) \|\| 'en'/);
  assert.match(htmlSource, /window\.__LOCALE__ = requestedLocale/);
});

test("桥接层使用统一语言模块", () => {
  assert.match(bridgeSource, /import \{ getLocale, localeFromHash, setLocale \} from \"\.\/locale\.js\"/);
  assert.match(bridgeSource, /setLocale\(localeFromHash\(\)\)/);
});

test("AI 活动面板的可见文案统一走翻译入口", () => {
  assert.match(aiActivitySource, /\{t\('Clear'\)\}/);
  assert.match(aiActivitySource, /t\('Connection'\)/);
  assert.match(aiActivitySource, /t\('\{0\} entries · click a row to expand SQL'/);
});

test("静态外壳接入 data-i18n 并在启动时翻译", () => {
  assert.match(htmlSource, /data-i18n="发送"/);
  assert.match(htmlSource, /data-i18n-placeholder="筛选连接、表与收藏"/);
  assert.match(mainSource, /function translateStaticShell\(\)/);
  assert.match(mainSource, /translateStaticShell\(\);/);
});

test("英文字典覆盖静态外壳主要文案", () => {
  assert.match(localeSource, /"刷新连接": "Refresh connections"/);
  assert.match(localeSource, /"AI 活动": "AI activity"/);
  assert.match(localeSource, /"清空日志": "Clear logs"/);
});

test("启动页按宿主语言切换中英文文案", () => {
  assert.match(bootSource, /Database workbench/);
  assert.match(bootSource, /数据库工作台/);
  assert.match(bootSource, /indexOf\("zh"\) === 0 \? "zh" : "en"/);
});
