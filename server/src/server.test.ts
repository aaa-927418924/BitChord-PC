import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { normalizeRelayUrl, type RelayClientMessage } from '@bitchord/shared/connect';
import { RelayServer } from './server.js';

const dirs: string[] = [];
const servers: RelayServer[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

class TestClient {
  readonly messages: Array<Record<string, unknown>> = [];
  private readonly consumed = new Set<Record<string, unknown>>();
  private readonly listeners = new Set<() => void>();
  closed: { code: number; reason: string } | null = null;

  private constructor(readonly ws: WebSocket) {
    ws.on('message', (data) => {
      try {
        this.messages.push(JSON.parse(data.toString()) as Record<string, unknown>);
      } catch {
        // ignore malformed test input
      }
      for (const listener of [...this.listeners]) listener();
    });
    ws.on('close', (code, reason) => {
      this.closed = { code, reason: reason.toString() };
      for (const listener of [...this.listeners]) listener();
    });
    ws.on('error', () => {
      // close follows
    });
  }

  static async open(url: string): Promise<TestClient> {
    const ws = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      const onOpen = () => {
        ws.off('error', onError);
        resolve();
      };
      const onError = (error: Error) => {
        ws.off('open', onOpen);
        reject(error);
      };
      ws.once('open', onOpen);
      ws.once('error', onError);
    });
    return new TestClient(ws);
  }

  send(message: RelayClientMessage | Record<string, unknown>): void {
    this.ws.send(JSON.stringify(message));
  }

  waitFor<T = Record<string, unknown>>(predicate: (message: Record<string, unknown>) => boolean, timeoutMs = 2500): Promise<T> {
    const find = () => this.messages.find((message) => !this.consumed.has(message) && predicate(message));
    const immediate = find();
    if (immediate) {
      this.consumed.add(immediate);
      return Promise.resolve(immediate as T);
    }
    return new Promise<T>((resolve, reject) => {
      const finish = (message?: Record<string, unknown>, error?: Error) => {
        clearTimeout(timer);
        this.listeners.delete(check);
        if (error) reject(error);
        else resolve(message as T);
      };
      const check = () => {
        const found = find();
        if (found) {
          this.consumed.add(found);
          finish(found);
        } else if (this.closed) {
          finish(undefined, new Error(`socket closed (${this.closed.code} ${this.closed.reason}) while waiting; got ${JSON.stringify(this.messages)}`));
        }
      };
      const timer = setTimeout(
        () => finish(undefined, new Error(`timed out waiting for message; got ${JSON.stringify(this.messages)}`)),
        timeoutMs,
      );
      this.listeners.add(check);
    });
  }

  close(): void {
    this.ws.close();
  }
}

async function startServer(options: { dbPath?: string; now?: () => number; activeIdleMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bitchord-relay-test-'));
  dirs.push(dir);
  const dbPath = options.dbPath ?? join(dir, 'relay.sqlite');
  const server = new RelayServer({
    dbPath,
    host: '127.0.0.1',
    port: 0,
    now: options.now,
    activeIdleMs: options.activeIdleMs,
    heartbeatMs: 500,
    revocationPollMs: 100,
  });
  servers.push(server);
  const port = await server.listen();
  return { server, dbPath, url: `ws://127.0.0.1:${port}/connect`, port };
}

function hello(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    t: 'hello',
    v: 2,
    id,
    name: id,
    platform: 'linux',
    form: 'desktop',
    app: 'test',
    ...extra,
  };
}

async function enroll(
  server: RelayServer,
  url: string,
  id: string,
  extra: Record<string, unknown> = {},
): Promise<{ client: TestClient; token: string }> {
  const { code } = server.store.createInvite(60_000);
  const client = await TestClient.open(url);
  client.send(hello(id, { invite: code, ...extra }));
  const welcome = await client.waitFor<{ token?: string }>((m) => m.t === 'welcome');
  expect(welcome.token).toBeTruthy();
  await client.waitFor((m) => m.t === 'devices');
  return { client, token: welcome.token! };
}

describe('normalizeRelayUrl', () => {
  it('normalizes Tailscale URLs to https base + wss socket', () => {
    expect(normalizeRelayUrl('https://aaa-fmva45b2b.tail989515.ts.net:47232')).toEqual({
      ok: true,
      base: 'https://aaa-fmva45b2b.tail989515.ts.net:47232',
      socket: 'wss://aaa-fmva45b2b.tail989515.ts.net:47232/connect',
    });
    expect(normalizeRelayUrl('aaa-fmva45b2b.tail989515.ts.net:47232/')).toEqual({
      ok: true,
      base: 'https://aaa-fmva45b2b.tail989515.ts.net:47232',
      socket: 'wss://aaa-fmva45b2b.tail989515.ts.net:47232/connect',
    });
    expect(normalizeRelayUrl('wss://relay.example/connect')).toEqual({
      ok: true,
      base: 'https://relay.example',
      socket: 'wss://relay.example/connect',
    });
  });

  it('allows plain ws only on loopback and rejects paths/credentials/plain public hosts', () => {
    expect(normalizeRelayUrl('http://127.0.0.1:47233')).toEqual({
      ok: true,
      base: 'http://127.0.0.1:47233',
      socket: 'ws://127.0.0.1:47233/connect',
    });
    expect(normalizeRelayUrl('http://example.com').ok).toBe(false);
    expect(normalizeRelayUrl('https://example.com/other').ok).toBe(false);
    expect(normalizeRelayUrl('https://user:pass@example.com').ok).toBe(false);
    expect(normalizeRelayUrl('').ok).toBe(false);
  });
});

describe('RelayServer', () => {
  it('requires a one-time setup code for enrollment, then accepts the device token', async () => {
    const { server, url } = await startServer();

    const noCode = await TestClient.open(url);
    noCode.send(hello('phone-a'));
    const setupRequired = await noCode.waitFor<{ code: string }>((m) => m.t === 'error');
    expect(setupRequired.code).toBe('setupRequired');

    const bad = await TestClient.open(url);
    bad.send(hello('phone-a', { invite: 'ZZZZ-ZZZZ' }));
    const invalid = await bad.waitFor<{ code: string }>((m) => m.t === 'error');
    expect(invalid.code).toBe('inviteInvalid');

    const { code } = server.store.createInvite(60_000);
    const first = await TestClient.open(url);
    first.send(hello('phone-a', { invite: code }));
    const welcome = await first.waitFor<{ token?: string; v: number }>((m) => m.t === 'welcome');
    expect(welcome.token).toBeTruthy();
    expect(welcome.v).toBe(2);
    const devices = await first.waitFor<{ targets: Array<{ id: string; connected: boolean }> }>((m) => m.t === 'devices');
    expect(devices.targets).toMatchObject([{ id: 'phone-a', connected: true }]);

    // One-time code cannot enroll a second identity.
    const reuse = await TestClient.open(url);
    reuse.send(hello('phone-b', { invite: code }));
    const reusedError = await reuse.waitFor<{ code: string }>((m) => m.t === 'error');
    expect(reusedError.code).toBe('inviteInvalid');

    const again = await TestClient.open(url);
    again.send(hello('phone-a', { token: welcome.token }));
    const secondWelcome = await again.waitFor<{ token?: string; deviceId: string }>((m) => m.t === 'welcome');
    expect(secondWelcome.token).toBeUndefined();
    expect(secondWelcome.deviceId).toBe('phone-a');

    const wrong = await TestClient.open(url);
    wrong.send(hello('phone-a', { token: 'not-the-token' }));
    const unauthorized = await wrong.waitFor<{ code: string }>((m) => m.t === 'error');
    expect(unauthorized.code).toBe('unauthenticated');
  });

  it('keeps the active hub, relays state/queue, routes controls, and transfers devices', async () => {
    const { server, url } = await startServer();
    const a = await enroll(server, url, 'phone-a');
    const b = await enroll(server, url, 'pc-b');
    await a.client.waitFor((m) => m.t === 'devices' && (m.targets as unknown[]).length === 2);

    const state = {
      t: 'state',
      active: true,
      playing: true,
      track: { id: 'dQw4w9WgXcQ', title: 'Track' },
      positionMs: 1000,
      durationMs: 200_000,
      volume: 0.8,
      repeat: 'all',
      shuffle: false,
    };
    const queue = {
      t: 'queue',
      tracks: [{ id: 'dQw4w9WgXcQ', title: 'Track' }, { id: 'aaaaaaaaaaa', title: 'Next' }],
      index: 0,
    };
    a.client.send(state);
    const relayed = await b.client.waitFor<{ sourceId: string; sentAt: number; playing: boolean }>(
      (m) => m.t === 'state' && m.sourceId === 'phone-a',
    );
    expect(relayed.playing).toBe(true);
    expect(typeof relayed.sentAt).toBe('number');
    const activeDevices = await b.client.waitFor<{ activeId: string; targets: Array<{ id: string; state?: { playing: boolean } | null }> }>(
      (m) => m.t === 'devices' && m.activeId === 'phone-a',
    );
    expect(activeDevices.activeId).toBe('phone-a');
    expect(activeDevices.targets.find((target) => target.id === 'phone-a')?.state?.playing).toBe(true);

    a.client.send(queue);
    const relayedQueue = await b.client.waitFor<{ sourceId: string; tracks: Array<{ id: string }> }>(
      (m) => m.t === 'queue' && m.sourceId === 'phone-a',
    );
    expect(relayedQueue.tracks).toHaveLength(2);

    b.client.send({ t: 'control', action: 'seek', positionMs: 42_000 });
    const control = await a.client.waitFor<{ action: string; positionMs: number }>((m) => m.t === 'control');
    expect(control).toMatchObject({ action: 'seek', positionMs: 42_000 });

    b.client.send({ t: 'select', targetId: 'pc-b' });
    const load = await b.client.waitFor<{ tracks: Array<{ id: string }>; positionMs: number; sourceId: string }>((m) => m.t === 'load');
    expect(load.tracks.map((track) => track.id)).toEqual(['dQw4w9WgXcQ', 'aaaaaaaaaaa']);
    expect(load.sourceId).toBe('phone-a');
    expect(load.positionMs).toBeGreaterThanOrEqual(1000);
    await a.client.waitFor((m) => m.t === 'release');
    await a.client.waitFor((m) => m.t === 'devices' && m.activeId === 'pc-b');
    const bDevices = await b.client.waitFor<{ activeId: string }>((m) => m.t === 'devices' && m.activeId === 'pc-b');
    expect(bDevices.activeId).toBe('pc-b');
  });

  it('keeps background playing devices visible and keeps relaying their updates', async () => {
    const { server, url } = await startServer();
    const a = await enroll(server, url, 'phone-a');
    const b = await enroll(server, url, 'ipad-b');
    await a.client.waitFor((m) => m.t === 'devices' && (m.targets as unknown[]).length === 2);

    a.client.send({ t: 'presence', phase: 'background' });
    const background = await b.client.waitFor<{ targets: Array<{ id: string; connected: boolean; presence: string }> }>(
      (m) => m.t === 'devices' && (m.targets as Array<{ id: string; presence: string }>).some((t) => t.id === 'phone-a' && t.presence === 'background'),
    );
    expect(background.targets.find((target) => target.id === 'phone-a')).toMatchObject({ connected: true, presence: 'background' });

    a.client.send({
      t: 'state',
      active: true,
      playing: true,
      track: { id: 'dQw4w9WgXcQ', title: 'Background track' },
      positionMs: 2000,
      durationMs: 100_000,
      volume: 1,
      repeat: 'all',
      shuffle: false,
    });
    const state = await b.client.waitFor<{ sourceId: string; playing: boolean; track: { title: string } }>(
      (m) => m.t === 'state' && m.sourceId === 'phone-a',
    );
    expect(state).toMatchObject({ playing: true, track: { title: 'Background track' } });

    b.client.send({ t: 'control', action: 'pause' });
    const control = await a.client.waitFor<{ action: string }>((m) => m.t === 'control');
    expect(control.action).toBe('pause');
  });

  it('stores Replay snapshots per device with revisions and sends them to other devices', async () => {
    const { server, url } = await startServer();
    const a = await enroll(server, url, 'phone-a');
    const b = await enroll(server, url, 'pc-b');
    await a.client.waitFor((m) => m.t === 'devices' && (m.targets as unknown[]).length === 2);

    const snapshot = {
      t: 'replaySync',
      months: [
        {
          month: '2026-12',
          tracks: {
            dQw4w9WgXcQ: { id: 'dQw4w9WgXcQ', title: 'Track', artist: 'Artist', ms: 1000, plays: 1 },
          },
          days: { '2026-12-18': { hours: [1000], tracks: {} } },
        },
      ],
      deleted: { oldTrack111: 1234 },
    };
    a.client.send(snapshot);
    const first = await b.client.waitFor<{ sourceId: string; revision: number; deleted?: Record<string, number> }>(
      (m) => m.t === 'replaySync' && m.sourceId === 'phone-a',
    );
    expect(first.revision).toBe(1);
    expect(first.deleted).toEqual({ oldTrack111: 1234 });

    a.client.send({ ...snapshot, deleted: { oldTrack111: 1234, newerTrack1: 5678 } });
    const second = await b.client.waitFor<{ sourceId: string; revision: number; deleted?: Record<string, number> }>(
      (m) => m.t === 'replaySync' && m.sourceId === 'phone-a' && m.revision === 2,
    );
    expect(second.deleted).toEqual({ oldTrack111: 1234, newerTrack1: 5678 });

    b.client.send({ t: 'replaySync', months: [], deleted: { bDeleted111: 99 } });
    const fromB = await a.client.waitFor<{ sourceId: string; revision: number }>((m) => m.t === 'replaySync' && m.sourceId === 'pc-b');
    expect(fromB.revision).toBe(1);

    // A third device receives both stored snapshots on connect, never its own.
    const c = await enroll(server, url, 'ipad-c');
    const fromA = await c.client.waitFor<{ sourceId: string; revision: number }>((m) => m.t === 'replaySync' && m.sourceId === 'phone-a');
    expect(fromA.revision).toBe(2);
    await c.client.waitFor((m) => m.t === 'replaySync' && m.sourceId === 'pc-b');
  });

  it('persists enrollment, Replay snapshots and the active device across a restart', async () => {
    const { server, dbPath } = await startServer();
    const dir = mkdtempSync(join(tmpdir(), 'bitchord-relay-restart-'));
    dirs.push(dir);
    // Use a dedicated file so the second server can reopen the same database.
    void dbPath;
    const sharedDb = join(dir, 'relay.sqlite');
    const first = await startServer({ dbPath: sharedDb });
    const a = await enroll(first.server, first.url, 'phone-a');
    const b = await enroll(first.server, first.url, 'pc-b');
    await a.client.waitFor((m) => m.t === 'devices' && (m.targets as unknown[]).length === 2);
    a.client.send({
      t: 'state',
      active: true,
      playing: true,
      track: { id: 'dQw4w9WgXcQ', title: 'Persisted' },
      positionMs: 500,
      durationMs: 1000,
      volume: 1,
      repeat: 'all',
      shuffle: false,
    });
    await b.client.waitFor((m) => m.t === 'devices' && m.activeId === 'phone-a');
    a.client.send({ t: 'replaySync', months: [], deleted: { savedTrack11: 777 } });
    await b.client.waitFor((m) => m.t === 'replaySync' && m.sourceId === 'phone-a');

    await first.server.close();
    servers.splice(servers.indexOf(first.server), 1);
    a.client.close();
    b.client.close();
    await server.close();
    servers.splice(servers.indexOf(server), 1);

    const second = await startServer({ dbPath: sharedDb });
    const b2 = await TestClient.open(second.url);
    b2.send(hello('pc-b', { token: b.token }));
    await b2.waitFor((m) => m.t === 'welcome');
    const devices = await b2.waitFor<{
      activeId: string | null;
      targets: Array<{ id: string; connected: boolean; state?: { track?: { title: string } } | null }>;
    }>((m) => m.t === 'devices');
    expect(devices.activeId).toBe('phone-a');
    expect(devices.targets.find((target) => target.id === 'phone-a')).toMatchObject({
      connected: false,
      state: { track: { title: 'Persisted' } },
    });
    const replay = await b2.waitFor<{ sourceId: string; deleted?: Record<string, number> }>(
      (m) => m.t === 'replaySync' && m.sourceId === 'phone-a',
    );
    expect(replay.deleted).toEqual({ savedTrack11: 777 });
  });

  it('revokes devices and closes their sessions', async () => {
    const { server, url } = await startServer();
    const a = await enroll(server, url, 'phone-a');
    const b = await enroll(server, url, 'pc-b');
    await a.client.waitFor((m) => m.t === 'devices' && (m.targets as unknown[]).length === 2);

    b.client.send({ t: 'revoke', deviceId: 'phone-a' });
    const error = await a.client.waitFor<{ code: string }>((m) => m.t === 'error');
    expect(error.code).toBe('revoked');
    const devices = await b.client.waitFor<{ targets: Array<{ id: string }> }>(
      (m) => m.t === 'devices' && !(m.targets as Array<{ id: string }>).some((target) => target.id === 'phone-a'),
    );
    expect(devices.targets.map((target) => target.id)).toEqual(['pc-b']);

    const reconnect = await TestClient.open(url);
    reconnect.send(hello('phone-a', { token: a.token }));
    const denied = await reconnect.waitFor<{ code: string }>((m) => m.t === 'error');
    expect(['revoked', 'unauthenticated']).toContain(denied.code);

    // Out-of-band CLI revoke is picked up by the running server.
    server.store.revokeDevice('pc-b');
    await b.client.waitFor((m) => m.t === 'error' && m.code === 'revoked');
  });

  it('clears the active device after the idle timeout', async () => {
    let clock = 1_700_000_000_000;
    const { server, url } = await startServer({ now: () => clock, activeIdleMs: 1000 });
    const a = await enroll(server, url, 'phone-a');
    const b = await enroll(server, url, 'pc-b');
    await a.client.waitFor((m) => m.t === 'devices' && (m.targets as unknown[]).length === 2);

    a.client.send({
      t: 'state',
      active: true,
      playing: true,
      track: { id: 'dQw4w9WgXcQ', title: 'Track' },
      positionMs: 0,
      durationMs: 1000,
      volume: 1,
      repeat: 'all',
      shuffle: false,
    });
    await b.client.waitFor((m) => m.t === 'devices' && m.activeId === 'phone-a');

    a.client.send({
      t: 'state',
      active: true,
      playing: false,
      track: { id: 'dQw4w9WgXcQ', title: 'Track' },
      positionMs: 100,
      durationMs: 1000,
      volume: 1,
      repeat: 'all',
      shuffle: false,
    });
    await b.client.waitFor((m) => m.t === 'state' && m.playing === false);
    clock += 2000;
    server.hub.tick();
    await b.client.waitFor((m) => m.t === 'devices' && m.activeId === null);
  });
});
