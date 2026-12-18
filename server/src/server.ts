import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import {
  CONNECT_RELAY_PATH,
  CONNECT_RELAY_VERSION,
  type ConnectError,
  type DevicePresence,
  type RelayWelcome,
} from '@bitchord/shared/connect';
import { RelayHub, type HubConnection } from './hub.js';
import { generateDeviceToken, hashToken, RelayStore } from './store.js';

export interface RelayServerOptions {
  dbPath: string;
  host?: string;
  port?: number;
  activeIdleMs?: number;
  now?: () => number;
  heartbeatMs?: number;
  revocationPollMs?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

class Connection implements HubConnection {
  deviceId: string | null = null;
  private authTimer: ReturnType<typeof setTimeout> | null = null;
  private alive = true;
  private closed = false;

  constructor(
    private readonly ws: WebSocket,
    private readonly hub: RelayHub,
    private readonly store: RelayStore,
    private readonly now: () => number,
    private readonly onGone: (connection: Connection) => void,
  ) {
    this.authTimer = setTimeout(() => {
      if (!this.deviceId) this.reject('setupRequired', 'Send a hello frame with a token or setup code.');
    }, 5000);
    this.authTimer.unref?.();

    ws.on('message', (data) => this.onMessage(data));
    ws.on('pong', () => {
      this.alive = true;
    });
    ws.on('close', () => this.cleanup());
    ws.on('error', () => {
      // 'close' follows and cleans up.
    });
  }

  send(message: unknown): boolean {
    if (this.ws.readyState !== 1) return false;
    try {
      this.ws.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  close(code = 1000, reason = ''): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.ws.close(code, reason.slice(0, 120));
    } catch {
      this.ws.terminate();
    }
  }

  ping(): void {
    if (this.ws.readyState !== 1) return;
    if (!this.alive) {
      this.ws.terminate();
      return;
    }
    this.alive = false;
    try {
      this.ws.ping();
    } catch {
      // close handler cleans up.
    }
  }

  private onMessage(data: RawData): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(data.toString());
    } catch {
      this.sendError('protocol', 'Invalid JSON frame.');
      return;
    }
    if (!isRecord(parsed)) {
      this.sendError('protocol', 'Frames must be JSON objects.');
      return;
    }
    if (!this.deviceId) {
      if (parsed.t !== 'hello') {
        this.sendError('setupRequired', 'This relay requires a hello frame first.');
        this.close(4002, 'hello');
        return;
      }
      this.authenticate(parsed);
      return;
    }
    if (parsed.t === 'hello') return;
    this.hub.receive(this.deviceId, parsed);
  }

  private authenticate(hello: Record<string, unknown>): void {
    if (hello.v !== CONNECT_RELAY_VERSION) {
      this.reject('version', `This relay speaks BitChord Connect relay v${CONNECT_RELAY_VERSION}.`);
      return;
    }
    const id = text(hello.id).trim().slice(0, 80);
    if (!id) {
      this.reject('protocol', 'Missing device id.');
      return;
    }
    const profile = {
      id,
      name: text(hello.name).trim().slice(0, 60) || 'Device',
      platform: text(hello.platform).slice(0, 40) || 'unknown',
      form: text(hello.form).slice(0, 40) || 'laptop',
      app: text(hello.app).slice(0, 40),
    };
    const now = this.now();
    const token = text(hello.token);
    const invite = text(hello.invite);

    if (token) {
      const device = this.store.authenticate(id, token);
      if (!device) {
        const existing = this.store.findDevice(id);
        this.reject(existing?.revokedAt ? 'revoked' : 'unauthenticated', 'This device is not authorized for this relay.');
        return;
      }
      this.store.updateProfile(id, profile, now);
      this.accept(id, profile, undefined);
      return;
    }

    if (invite) {
      if (!this.store.consumeInvite(invite, now)) {
        this.reject('inviteInvalid', 'That setup code is invalid or has expired.');
        return;
      }
      const fresh = generateDeviceToken();
      this.store.enrollDevice(profile, hashToken(fresh), now);
      this.accept(id, profile, fresh);
      return;
    }

    this.reject('setupRequired', 'Enter a setup code to register this device.');
  }

  private accept(
    id: string,
    _profile: { id: string; name: string; platform: string; form: string; app: string },
    token: string | undefined,
  ): void {
    if (this.authTimer) clearTimeout(this.authTimer);
    this.authTimer = null;
    this.deviceId = id;
    const record = this.store.findDevice(id);
    if (record) this.hub.syncDevice(record);
    const welcome: RelayWelcome = {
      t: 'welcome',
      v: CONNECT_RELAY_VERSION,
      deviceId: id,
      serverTime: this.now(),
      ...(token ? { token } : {}),
    };
    this.send(welcome);
    this.hub.connect(id, this, 'foreground');
  }

  private reject(code: string, message: string): void {
    this.sendError(code, message);
    this.close(code === 'inviteInvalid' || code === 'setupRequired' ? 4002 : 4003, code);
  }

  private sendError(code: string, message: string): void {
    const error: ConnectError = { t: 'error', code, message };
    this.send(error);
  }

  private cleanup(): void {
    if (this.authTimer) clearTimeout(this.authTimer);
    this.authTimer = null;
    if (this.deviceId) {
      const id = this.deviceId;
      this.hub.disconnect(id, this);
    }
    this.onGone(this);
  }
}

export class RelayServer {
  readonly store: RelayStore;
  readonly hub: RelayHub;
  private readonly http = createServer((req, res) => this.handleHttp(req, res));
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });
  private readonly connections = new Set<Connection>();
  private readonly timers: Array<ReturnType<typeof setInterval>> = [];
  private closed = false;

  constructor(private readonly options: RelayServerOptions) {
    this.store = new RelayStore(options.dbPath);
    this.hub = new RelayHub(this.store, options);
    this.http.on('upgrade', (req, socket, head) => this.handleUpgrade(req, socket, head));
    this.wss.on('connection', (ws) => {
      const connection = new Connection(
        ws,
        this.hub,
        this.store,
        options.now ?? (() => Date.now()),
        (gone) => this.connections.delete(gone),
      );
      this.connections.add(connection);
    });
  }

  async listen(): Promise<number> {
    const host = this.options.host ?? '127.0.0.1';
    const port = this.options.port ?? 47233;
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        this.http.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        this.http.off('error', onError);
        resolve();
      };
      this.http.once('error', onError);
      this.http.once('listening', onListening);
      this.http.listen(port, host);
    });
    const address = this.http.address() as AddressInfo | null;
    const actualPort = address?.port ?? port;

    const heartbeat = setInterval(() => {
      for (const connection of this.connections) connection.ping();
    }, this.options.heartbeatMs ?? 25_000);
    heartbeat.unref?.();
    this.timers.push(heartbeat);

    const idle = setInterval(
      () => this.hub.tick(),
      Math.max(100, Math.min(30_000, Math.floor((this.options.activeIdleMs ?? 15 * 60 * 1000) / 10))),
    );
    idle.unref?.();
    this.timers.push(idle);

    const revocations = setInterval(() => {
      try {
        this.hub.pruneRevoked();
      } catch (error) {
        console.error('bitchord-relay: revocation poll failed', error);
      }
    }, this.options.revocationPollMs ?? 5_000);
    revocations.unref?.();
    this.timers.push(revocations);

    console.log(`bitchord-relay listening on ws://${host}:${actualPort}${CONNECT_RELAY_PATH}`);
    return actualPort;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const timer of this.timers) clearInterval(timer);
    this.timers.length = 0;
    this.hub.closeAll();
    for (const ws of this.wss.clients) ws.terminate();
    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
    await new Promise<void>((resolve) => {
      if (!this.http.listening) {
        resolve();
        return;
      }
      this.http.close(() => resolve());
    });
    this.store.close();
  }

  private handleHttp(req: IncomingMessage, res: ServerResponse): void {
    let pathname = '/';
    try {
      pathname = new URL(req.url ?? '/', 'http://relay.local').pathname;
    } catch {
      // fall through to 404
    }
    if (req.method === 'GET' && pathname === '/health') {
      const body = JSON.stringify({
        ok: true,
        service: 'bitchord-relay',
        version: CONNECT_RELAY_VERSION,
        time: (this.options.now ?? (() => Date.now()))(),
        devices: this.hub.deviceCount(),
      });
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(body);
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'not_found' }));
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    let pathname = '';
    try {
      pathname = new URL(req.url ?? '/', 'http://relay.local').pathname;
    } catch {
      pathname = '';
    }
    if (pathname !== CONNECT_RELAY_PATH) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.wss.emit('connection', ws, req);
    });
  }
}

export type { DevicePresence };
