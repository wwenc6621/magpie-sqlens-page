import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { ConnectionService } from './services/connections';
import { ConnectionAdminService } from './services/connectionAdmin';
import { QueryService } from './services/query';
import { SettingsService } from './services/settings';
import { SavedQueryService, type SavedQuery } from './services/savedQueries';
import { HistoryService } from './services/history';
import { GridService } from './services/grid';
import { ConnectionTransferService } from './services/connectionTransfer';
import { executeTool } from './tools';
import { Logger } from './core/utils/Logger';
import { loadSharedConnections, saveSharedConnections } from './core/connection/SharedConnectionFile';

const HOST = '127.0.0.1';
const MAX_BODY = 1.5 * 1024 * 1024;

const token = process.env.SQLENS_DAEMON_TOKEN || randomBytes(24).toString('hex');
const connections = new ConnectionService();
const connectionAdmin = new ConnectionAdminService(
  undefined,
  async id => connections.disconnect(id),
);
const queries = new QueryService(connections);
const settings = new SettingsService();
const savedQueries = new SavedQueryService();
const history = new HistoryService();
const grid = new GridService(connections);
const connectionTransfer = new ConnectionTransferService({
  load: loadSharedConnections,
  save: saveSharedConnections,
});
const logger = Logger.getInstance();

/** 读取并解析 JSON 请求体，超过上限时拒绝。 */
async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) {
      throw new Error('Request body is too large');
    }
    chunks.push(chunk as Buffer);
  }
  if (!chunks.length) { return {}; }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    throw new Error('Request body must be JSON');
  }
}

/** 统一发送 JSON 响应。 */
function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

/** 校验 daemon 令牌，只接受带正确令牌的本机请求。 */
function authorized(req: http.IncomingMessage): boolean {
  const header = req.headers['x-sqlens-daemon-token'];
  const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  return header === token || bearer === token;
}

/**
 * 路由分发。
 *
 * 路径保持扁平，便于宿主代理直接透传；所有写操作都在本机回环地址上执行。
 */
async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  if (!authorized(req)) {
    sendJson(res, 401, { error: 'Unauthorized' });
    return;
  }

  const url = new URL(req.url || '/', `http://${HOST}`);
  const path = url.pathname;
  const method = req.method || 'GET';

  if (method === 'GET' && path === '/health') {
    sendJson(res, 200, { ok: true, pid: process.pid });
    return;
  }

  if (method === 'GET' && path === '/connections') {
    sendJson(res, 200, { connections: connections.list(), activeId: connections.getActiveId() });
    return;
  }

  if (method === 'POST' && path === '/connections') {
    const body = await readJson(req);
    const connection = await connectionAdmin.create(body);
    sendJson(res, 200, { connection });
    return;
  }

  if (method === 'POST' && path === '/connections/test') {
    const body = await readJson(req);
    const id = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : undefined;
    const result = await connectionAdmin.test(body, id);
    sendJson(res, 200, result);
    return;
  }

  if (method === 'GET' && path === '/connections/export') {
    const ids = (url.searchParams.get('ids') || '')
      .split(',')
      .map(item => item.trim())
      .filter(Boolean);
    const includePasswords = url.searchParams.get('includePasswords') === 'true';
    sendJson(res, 200, connectionTransfer.exportConnections(ids, includePasswords));
    return;
  }

  if (method === 'POST' && path === '/connections/import/preview') {
    const body = await readJson(req);
    sendJson(res, 200, connectionTransfer.previewImport(String(body.text ?? '')));
    return;
  }

  if (method === 'POST' && path === '/connections/import') {
    const body = await readJson(req);
    const picks = Array.isArray(body.picks)
      ? body.picks
        .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
        .map(item => ({
          index: Number(item.index),
          name: typeof item.name === 'string' ? item.name : undefined,
          group: typeof item.group === 'string' ? item.group : undefined,
        }))
        .filter(item => Number.isInteger(item.index) && item.index >= 0)
      : [];
    const count = connectionTransfer.commitImport(String(body.text ?? ''), picks);
    sendJson(res, 200, { count });
    return;
  }

  const connectionIdMatch = /^\/connections\/([^/]+)$/.exec(path);
  if (connectionIdMatch) {
    const id = decodeURIComponent(connectionIdMatch[1]);
    if (method === 'GET') {
      sendJson(res, 200, { connection: connectionAdmin.get(id) });
      return;
    }
    if (method === 'PUT') {
      const body = await readJson(req);
      const connection = await connectionAdmin.update(id, body);
      sendJson(res, 200, { connection });
      return;
    }
    if (method === 'DELETE') {
      await connectionAdmin.remove(id);
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  const connectionUriMatch = /^\/connections\/([^/]+)\/uri$/.exec(path);
  if (method === 'GET' && connectionUriMatch) {
    const id = decodeURIComponent(connectionUriMatch[1]);
    const uri = connectionTransfer.connectionUri(
      id,
      url.searchParams.get('includePassword') === 'true',
      url.searchParams.get('includeSsh') === 'true',
    );
    sendJson(res, 200, { uri });
    return;
  }

  if (method === 'GET' && path === '/saved-queries') {
    const groups = await savedQueries.list();
    const connectionList = connections.list();
    const connectionNames = new Map(connectionList.map(item => [item.id, item.name]));
    const connectionOrder = new Map(connectionList.map((item, index) => [item.id, index]));
    const ordered = groups
      .map(group => ({
        connectionId: group.connectionId,
        connectionName: connectionNames.get(group.connectionId) || group.connectionId,
        queries: group.queries,
      }))
      .sort((left, right) =>
        (connectionOrder.get(left.connectionId) ?? Number.MAX_SAFE_INTEGER)
        - (connectionOrder.get(right.connectionId) ?? Number.MAX_SAFE_INTEGER));
    sendJson(res, 200, {
      root: savedQueries.getRoot(),
      groups: ordered,
    });
    return;
  }

  if (method === 'POST' && path === '/saved-queries') {
    const body = await readJson(req);
    const connectionId = String(body.connectionId ?? '').trim();
    if (!connectionId) {
      throw new Error('connectionId is required');
    }
    const connectionName = String(body.connectionName ?? '').trim()
      || connections.list().find(item => item.id === connectionId)?.name
      || connectionId;
    const query = await savedQueries.create(
      connectionId,
      connectionName,
      String(body.name ?? ''),
      String(body.sql ?? ''),
    );
    sendJson(res, 200, { query });
    return;
  }

  const savedQueryMatch = /^\/saved-queries\/([^/]+)\/([^/]+)$/.exec(path);
  if (savedQueryMatch) {
    const connectionId = decodeURIComponent(savedQueryMatch[1]);
    const name = decodeURIComponent(savedQueryMatch[2]);
    if (method === 'PATCH') {
      const body = await readJson(req);
      let query: SavedQuery | undefined;
      let currentName = name;
      const nextName = typeof body.name === 'string' ? body.name.trim() : '';
      if (nextName) {
        query = await savedQueries.rename(connectionId, currentName, nextName);
        currentName = query.name;
      }
      if (typeof body.sql === 'string') {
        query = await savedQueries.update(connectionId, currentName, body.sql);
      }
      if (!query) {
        query = await savedQueries.read(connectionId, currentName);
      }
      sendJson(res, 200, { query });
      return;
    }
    if (method === 'DELETE') {
      await savedQueries.remove(connectionId, name);
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  const connectMatch = /^\/connections\/([^/]+)\/(connect|disconnect|activate|databases|database|schemas|tables|columns)$/.exec(path);
  if (connectMatch) {
    const id = decodeURIComponent(connectMatch[1]);
    const action = connectMatch[2];
    if (method === 'POST' && action === 'connect') {
      sendJson(res, 200, await connections.connect(id));
      return;
    }
    if (method === 'POST' && action === 'disconnect') {
      await connections.disconnect(id);
      sendJson(res, 200, { ok: true });
      return;
    }
    if (method === 'POST' && action === 'activate') {
      connections.setActive(id);
      sendJson(res, 200, { ok: true, activeId: id });
      return;
    }
    if (method === 'POST' && action === 'database') {
      const body = await readJson(req);
      const database = String(body.database ?? '').trim();
      if (!database) { throw new Error('database is required'); }
      sendJson(res, 200, await connections.useDatabase(id, database));
      return;
    }
    if (method === 'GET' && action === 'databases') {
      sendJson(res, 200, { databases: await connections.listDatabases(id) });
      return;
    }
    if (method === 'GET' && action === 'schemas') {
      sendJson(res, 200, { schemas: await connections.listSchemas(id, url.searchParams.get('database') || undefined) });
      return;
    }
    if (method === 'GET' && action === 'tables') {
      sendJson(res, 200, { tables: await connections.listTables(id, url.searchParams.get('schema') || undefined) });
      return;
    }
    if (method === 'GET' && action === 'columns') {
      const table = url.searchParams.get('table');
      if (!table) { throw new Error('table is required'); }
      sendJson(res, 200, {
        columns: await connections.listColumns(id, table, url.searchParams.get('schema') || undefined),
      });
      return;
    }
  }

  if (method === 'POST' && path === '/query') {
    const body = await readJson(req);
    const result = await queries.run(
      typeof body.connectionId === 'string' ? body.connectionId : undefined,
      String(body.sql ?? ''),
      {
        maxRows: typeof body.maxRows === 'number' ? body.maxRows : settings.get().maxRows,
        timeoutMs: settings.get().timeoutMs,
      },
    );
    sendJson(res, 200, { result });
    return;
  }

  if (method === 'POST' && path === '/grid/preview') {
    const body = await readJson(req);
    sendJson(res, 200, grid.preview(body as never));
    return;
  }

  if (method === 'POST' && path === '/grid/apply') {
    const body = await readJson(req);
    sendJson(res, 200, await grid.apply(body as never));
    return;
  }

  if (method === 'POST' && path === '/cancel') {
    const body = await readJson(req);
    await queries.cancel(typeof body.connectionId === 'string' ? body.connectionId : undefined);
    sendJson(res, 200, { ok: true });
    return;
  }

  const toolMatch = /^\/tool\/([^/]+)$/.exec(path);
  if (method === 'POST' && toolMatch) {
    const body = await readJson(req);
    const output = await executeTool(
      decodeURIComponent(toolMatch[1]),
      body as Record<string, unknown>,
      { connections, queries, settings },
    );
    sendJson(res, 200, output);
    return;
  }

  if (method === 'GET' && path === '/settings') {
    sendJson(res, 200, settings.get());
    return;
  }

  if (method === 'GET' && path === '/history') {
    sendJson(res, 200, { history: history.list() });
    return;
  }

  if (method === 'POST' && path === '/history') {
    const body = await readJson(req);
    sendJson(res, 200, { history: history.add(body) });
    return;
  }

  if (method === 'PUT' && path === '/history') {
    const body = await readJson(req);
    const items = Array.isArray(body.history) ? body.history : [];
    sendJson(res, 200, { history: history.replace(items) });
    return;
  }

  if (method === 'DELETE' && path === '/history') {
    history.clear();
    sendJson(res, 200, { ok: true });
    return;
  }

  const historyIdMatch = /^\/history\/([^/]+)$/.exec(path);
  if (method === 'DELETE' && historyIdMatch) {
    const id = decodeURIComponent(historyIdMatch[1]);
    sendJson(res, 200, { history: history.remove(id) });
    return;
  }

  if (method === 'PUT' && path === '/settings') {
    const body = await readJson(req);
    sendJson(res, 200, { settings: settings.save(body) });
    return;
  }

  if (method === 'GET' && path === '/logs/stream') {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    const send = (entry: unknown) => {
      if (res.destroyed || res.writableEnded) { return; }
      try { res.write(`data: ${JSON.stringify(entry)}\n\n`); } catch { /* 页面已关闭 */ }
    };
    for (const entry of logger.getLogs().slice(0, 50).reverse()) { send(entry); }
    const off = logger.onDidAddLog(send);
    const timer = setInterval(() => {
      if (!res.destroyed && !res.writableEnded) { res.write(': ping\n\n'); }
    }, 15_000);
    const cleanup = () => {
      clearInterval(timer);
      off();
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    return;
  }

  if (method === 'GET' && path === '/logs') {
    sendJson(res, 200, { logs: logger.getLogs().slice(0, 200) });
    return;
  }

  if (method === 'DELETE' && path === '/logs') {
    logger.clear();
    sendJson(res, 200, { ok: true });
    return;
  }

  sendJson(res, 404, { error: `Unknown route: ${method} ${path}` });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(error => {
    const message = error instanceof Error ? error.message : String(error);
    logger.logError('Daemon request failed', error);
    if (!res.headersSent) {
      sendJson(res, 500, { error: message });
    } else {
      res.end();
    }
  });
});

const requestedPort = Number(process.env.SQLENS_DAEMON_PORT || 0);
server.listen(Number.isFinite(requestedPort) ? requestedPort : 0, HOST, () => {
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  process.stdout.write(`${JSON.stringify({ event: 'ready', port, token })}\n`);
});

/** 关闭连接与进程，宿主退出或收到信号时调用。 */
async function shutdown(): Promise<void> {
  await connections.closeAll().catch(() => undefined);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGTERM', () => { void shutdown(); });
process.on('SIGINT', () => { void shutdown(); });
process.stdin.on('end', () => { void shutdown(); });
process.stdin.resume();
