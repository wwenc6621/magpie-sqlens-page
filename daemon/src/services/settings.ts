import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface SqlensSettings {
  /** AI 工具默认只读。 */
  readOnly: boolean;
  /** 是否允许 AI 执行写语句；默认关闭。 */
  allowWrite: boolean;
  /** 是否允许 AI 执行 DDL；默认关闭。 */
  allowDdl: boolean;
  /** 单次查询返回的最大行数。 */
  maxRows: number;
  /** 单次查询超时时间（毫秒）。 */
  timeoutMs: number;
  /** 工具结果中的敏感列掩码。 */
  maskSensitiveColumns: boolean;
}

const DEFAULTS: SqlensSettings = {
  readOnly: true,
  allowWrite: false,
  allowDdl: false,
  maxRows: 1000,
  timeoutMs: 60_000,
  maskSensitiveColumns: true,
};

/**
 * 插件设置读取。
 *
 * 设置文件位于 ~/.config/magpie/sqlens-page/settings.json；缺失时使用
 * 安全默认值（AI 只读、写操作关闭），不依赖 VS Code 的配置系统。
 */
export class SettingsService {
  private filePath: string;

  constructor(filePath?: string) {
    this.filePath = filePath || join(
      process.env.SQLENS_PAGE_CONFIG
        || join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'magpie', 'sqlens-page'),
      'settings.json',
    );
  }

  /** 读取设置并与默认值合并，忽略类型不正确的字段。 */
  get(): SqlensSettings {
    const merged = { ...DEFAULTS };
    if (!existsSync(this.filePath)) {
      return merged;
    }
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as Record<string, unknown>;
      for (const key of Object.keys(DEFAULTS) as (keyof SqlensSettings)[]) {
        const value = raw[key];
        if (typeof value === typeof DEFAULTS[key]) {
          (merged as Record<string, unknown>)[key] = value;
        }
      }
    } catch {
      /* 配置损坏时沿用安全默认值 */
    }
    return merged;
  }

  /**
   * 保存设置。
   *
   * 只接受已知字段且类型与默认值一致的值；采用临时文件 + rename，
   * 避免写入中断留下半个 JSON 文件。
   */
  save(patch: Record<string, unknown>): SqlensSettings {
    const next = this.get();
    for (const key of Object.keys(DEFAULTS) as (keyof SqlensSettings)[]) {
      const value = patch[key];
      if (value !== undefined && typeof value === typeof DEFAULTS[key]) {
        (next as unknown as Record<string, unknown>)[key] = value;
      }
    }
    if (!Number.isFinite(next.maxRows) || next.maxRows < 1) {
      next.maxRows = DEFAULTS.maxRows;
    }
    if (!Number.isFinite(next.timeoutMs) || next.timeoutMs < 1000) {
      next.timeoutMs = DEFAULTS.timeoutMs;
    }
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
    renameSync(tmp, this.filePath);
    return next;
  }
}
