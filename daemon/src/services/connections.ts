import { DatabaseType, ServerInfo, type ConnectionConfig } from '../core/types';
import { DriverFactory } from '../core/drivers';
import type { DatabaseDriver } from '../core/drivers';
import { loadSharedConnections } from '../core/connection/SharedConnectionFile';
import { SSHTunnelManager, type TunnelInfo } from '../core/connection/SSHTunnelManager';
import { Logger } from '../core/utils/Logger';

interface ActiveConnection {
  config: ConnectionConfig;
  driver: DatabaseDriver;
  tunnel?: TunnelInfo;
}

/** 返回给页面的连接信息，绝不包含密码或 SSH 凭据。 */
export interface PublicConnection {
  id: string;
  name: string;
  type: DatabaseType;
  host: string;
  port: number;
  database?: string;
  group?: string;
  color?: string;
  connected: boolean;
  active: boolean;
}

/**
 * 连接生命周期管理。
 *
 * 连接配置直接复用 sqlens 的共享文件（~/.config/sqlens/connections.json），
 * 因此 magpie 页面与 VS Code 扩展看到同一份连接列表，无需重复录入。
 */
export class ConnectionService {
  private active = new Map<string, ActiveConnection>();
  private tunnels = new SSHTunnelManager();
  private activeId?: string;
  private logger = Logger.getInstance();

  /** 读取配置文件中的全部连接，并标记连接状态。 */
  list(): PublicConnection[] {
    const configs = loadSharedConnections();
    return configs.map(config => this.toPublic(config));
  }

  /** 返回当前活动连接 id。 */
  getActiveId(): string | undefined {
    return this.activeId;
  }

  /** 设置活动连接，页面切换连接时调用。 */
  setActive(id: string): void {
    if (!this.active.has(id)) {
      throw new Error(`Connection is not open: ${id}`);
    }
    this.activeId = id;
  }

  /**
   * 建立连接。已有连接直接复用，避免重复创建连接池。
   * SSH 隧道在连接前建立，并把驱动指向本地转发端口。
   */
  async connect(id: string): Promise<{ connection: PublicConnection; serverInfo?: ServerInfo }> {
    const existing = this.active.get(id);
    if (existing?.driver.isConnected) {
      this.activeId = id;
      return { connection: this.toPublic(existing.config) };
    }

    const config = loadSharedConnections().find(item => item.id === id);
    if (!config) {
      throw new Error(`Connection not found: ${id}`);
    }

    const driver = DriverFactory.createDriver(config.type);
    const runtimeConfig: ConnectionConfig = {
      ...config,
      // 历史配置可能缺少 ssl、ssh 或 options，连接前统一补齐，避免展开 undefined。
      ssl: { ...(config.ssl || {}) } as ConnectionConfig['ssl'],
      ssh: { ...(config.ssh || {}) } as ConnectionConfig['ssh'],
      options: { ...(config.options || {}) },
      tags: [...(config.tags || [])],
    };

    let tunnel: TunnelInfo | undefined;
    if (config.ssh?.enabled) {
      tunnel = await this.tunnels.createTunnel(id, config.ssh, config.host, config.port);
      runtimeConfig.host = tunnel.localHost;
      runtimeConfig.port = tunnel.localPort;
      this.logger.logInfo(`SSH tunnel ready for ${config.name}: ${tunnel.localHost}:${tunnel.localPort}`);
    }

    try {
      await driver.connect(runtimeConfig);
    } catch (error) {
      tunnel?.close();
      this.logger.logError(`Failed to connect ${config.name}`, error);
      throw error;
    }

    const serverInfo = await driver.getServerInfo().catch(() => undefined);
    this.active.set(id, { config: runtimeConfig, driver, tunnel });
    this.activeId = id;
    this.logger.logInfo(`Connected ${config.name} (${config.type})`);
    return { connection: this.toPublic(config), serverInfo };
  }

  /** 断开连接并释放隧道。 */
  async disconnect(id: string): Promise<void> {
    const entry = this.active.get(id);
    if (!entry) { return; }
    try {
      await entry.driver.disconnect();
    } finally {
      entry.tunnel?.close();
      this.active.delete(id);
      if (this.activeId === id) {
        this.activeId = this.active.keys().next().value;
      }
      this.logger.logInfo(`Disconnected ${entry.config.name}`);
    }
  }

  /** 获取指定连接的驱动；省略 id 时使用活动连接。 */
  getDriver(id?: string): { id: string; config: ConnectionConfig; driver: DatabaseDriver } {
    const key = id && id !== 'current' ? id : this.activeId;
    if (!key) {
      throw new Error('No active connection. Open a connection first.');
    }
    const entry = this.active.get(key);
    if (!entry) {
      throw new Error(`Connection is not open: ${key}`);
    }
    return { id: key, config: entry.config, driver: entry.driver };
  }

  /** 列出连接上的数据库。 */
  async listDatabases(id?: string) {
    return this.getDriver(id).driver.getDatabases();
  }

  /** 切换当前数据库。 */
  async useDatabase(id: string | undefined, database: string) {
    const entry = this.getDriver(id);
    this.activeId = entry.id;
    await entry.driver.switchDatabase(database);
    return { connectionId: entry.id, database };
  }

  /** 列出 schema。 */
  async listSchemas(id?: string, database?: string) {
    return this.getDriver(id).driver.getSchemas(database);
  }

  /** 列出表。 */
  async listTables(id?: string, schema?: string) {
    return this.getDriver(id).driver.getTables(schema);
  }

  /** 列出列。 */
  async listColumns(id: string | undefined, table: string, schema?: string) {
    return this.getDriver(id).driver.getColumns(table, schema);
  }

  /** 关闭所有连接，daemon 退出前调用。 */
  async closeAll(): Promise<void> {
    for (const id of [...this.active.keys()]) {
      await this.disconnect(id).catch(() => undefined);
    }
  }

  /** 把内部配置转换为不含凭据的页面数据结构。 */
  private toPublic(config: ConnectionConfig): PublicConnection {
    return {
      id: config.id,
      name: config.name,
      type: config.type,
      host: config.host,
      port: config.port,
      database: config.database,
      group: config.group,
      color: config.color,
      connected: this.active.get(config.id)?.driver.isConnected === true,
      active: this.activeId === config.id,
    };
  }
}
