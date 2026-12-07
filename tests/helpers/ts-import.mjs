/**
 * 测试辅助：把 TypeScript 源码临时打包为 ESM 后导入。
 *
 * daemon 源码使用 TypeScript 与 node: 前缀模块，Node 测试运行器无法直接
 * 加载；这里复用项目已有的 esbuild，按入口打包并缓存结果，避免每个用例
 * 重复编译。
 */

import { build } from "esbuild";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const cache = new Map();

/**
 * 导入一个 TypeScript 模块。
 *
 * @param {string} entry 相对项目根目录的入口文件
 * @returns {Promise<Record<string, unknown>>} 模块命名空间
 */
export async function importTs(entry) {
  const absolute = resolve(entry);
  if (cache.has(absolute)) {
    return cache.get(absolute);
  }
  const dir = mkdtempSync(join(tmpdir(), "sqlens-test-"));
  const outfile = join(dir, "module.mjs");
  await build({
    entryPoints: [absolute],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    packages: "external",
    logLevel: "silent",
  });
  const loaded = import(`${pathToFileURL(outfile).href}?v=${Date.now()}`);
  cache.set(absolute, loaded);
  return loaded;
}
