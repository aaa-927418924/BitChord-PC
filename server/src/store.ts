import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ConnectAddon, Queue, ReplaySync, State } from '@bitchord/shared/connect';

export interface DeviceRecord {
  id: string;
  name: string;
  platform: string;
  form: string;
  app: string;
  tokenHash: string;
  createdAt: number;
  lastSeen: number;
  revokedAt: number | null;
}

export interface RuntimeRecord {
  state: State | null;
  queue: Queue | null;
  addons: ConnectAddon[] | null;
}

export interface ReplayRecord {
  deviceId: string;
  payload: ReplaySync;
  revision: number;
  updatedAt: number;
}

interface RawDeviceRow {
  id: string;
  name: string;
  platform: string;
  form: string;
  app: string;
  token_hash: string;
  created_at: number;
  last_seen: number;
  revoked_at: number | null;
}

interface RawRuntimeRow {
  device_id: string;
  state: string | null;
  queue: string | null;
  addons: string | null;
}

interface RawReplayRow {
  device_id: string;
  payload: string;
  revision: number;
  updated_at: number;
}

const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const INVITE_LENGTH = 8;

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** Accept "ABCD-EFGH", "abcd efgh", or "ABCDEFGH". */
export function normalizeInviteCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function hashToken(token: string): string {
  return sha256(token);
}

export function generateDeviceToken(): string {
  return randomBytes(32).toString('base64url');
}

export class RelayStore {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        platform TEXT NOT NULL,
        form TEXT NOT NULL,
        app TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_seen INTEGER NOT NULL,
        revoked_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS invites (
        code_hash TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL,
        used_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS replays (
        device_id TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        revision INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS runtime (
        device_id TEXT PRIMARY KEY,
        state TEXT,
        queue TEXT,
        addons TEXT,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS room (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  // ---- enrollment / auth ----------------------------------------------------------------

  createInvite(ttlMs: number, now = Date.now()): { code: string; expiresAt: number } {
    this.db.prepare('DELETE FROM invites WHERE expires_at < ?').run(now);
    for (let attempt = 0; attempt < 8; attempt += 1) {
      let raw = '';
      for (let i = 0; i < INVITE_LENGTH; i += 1) raw += INVITE_ALPHABET[randomInt(INVITE_ALPHABET.length)];
      const code = `${raw.slice(0, 4)}-${raw.slice(4)}`;
      const expiresAt = now + ttlMs;
      const result = this.db
        .prepare('INSERT OR IGNORE INTO invites (code_hash, expires_at, used_at) VALUES (?, ?, NULL)')
        .run(sha256(normalizeInviteCode(code)), expiresAt);
      if (Number(result.changes) > 0) return { code, expiresAt };
    }
    throw new Error('Could not allocate a setup code');
  }

  consumeInvite(code: string, now = Date.now()): boolean {
    const normalized = normalizeInviteCode(code);
    if (normalized.length !== INVITE_LENGTH) return false;
    const result = this.db
      .prepare('UPDATE invites SET used_at = ? WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?')
      .run(now, sha256(normalized), now);
    return Number(result.changes) > 0;
  }

  findDevice(id: string): DeviceRecord | null {
    const row = this.db.prepare('SELECT * FROM devices WHERE id = ?').get(id) as RawDeviceRow | undefined;
    return row ? this.deviceFromRow(row) : null;
  }

  listDevices(): DeviceRecord[] {
    const rows = this.db.prepare('SELECT * FROM devices WHERE revoked_at IS NULL ORDER BY created_at, id').all() as unknown as RawDeviceRow[];
    return rows.map((row) => this.deviceFromRow(row));
  }

  authenticate(id: string, token: string): DeviceRecord | null {
    if (!token) return null;
    const row = this.findDevice(id);
    if (!row || row.revokedAt !== null) return null;
    const actual = Buffer.from(row.tokenHash, 'utf8');
    const wanted = Buffer.from(hashToken(token), 'utf8');
    if (actual.length !== wanted.length || !timingSafeEqual(actual, wanted)) return null;
    return row;
  }

  enrollDevice(
    profile: { id: string; name: string; platform: string; form: string; app: string },
    tokenHash: string,
    now = Date.now(),
  ): DeviceRecord {
    this.db
      .prepare(
        `INSERT INTO devices (id, name, platform, form, app, token_hash, created_at, last_seen, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           platform = excluded.platform,
           form = excluded.form,
           app = excluded.app,
           token_hash = excluded.token_hash,
           last_seen = excluded.last_seen,
           revoked_at = NULL`,
      )
      .run(profile.id, profile.name, profile.platform, profile.form, profile.app, tokenHash, now, now);
    return this.findDevice(profile.id)!;
  }

  updateProfile(
    id: string,
    profile: { name: string; platform: string; form: string; app: string },
    now = Date.now(),
  ): void {
    this.db
      .prepare('UPDATE devices SET name = ?, platform = ?, form = ?, app = ?, last_seen = ? WHERE id = ? AND revoked_at IS NULL')
      .run(profile.name, profile.platform, profile.form, profile.app, now, id);
  }

  touchDevice(id: string, now = Date.now()): void {
    this.db.prepare('UPDATE devices SET last_seen = ? WHERE id = ? AND revoked_at IS NULL').run(now, id);
  }

  revokeDevice(id: string, now = Date.now()): boolean {
    const result = this.db
      .prepare('UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run(now, id);
    return Number(result.changes) > 0;
  }

  purgeDevice(id: string): void {
    this.db.prepare('DELETE FROM runtime WHERE device_id = ?').run(id);
    this.db.prepare('DELETE FROM replays WHERE device_id = ?').run(id);
    this.db.prepare('DELETE FROM devices WHERE id = ?').run(id);
  }

  // ---- runtime state --------------------------------------------------------------------

  loadRuntimes(): Map<string, RuntimeRecord> {
    const rows = this.db.prepare('SELECT device_id, state, queue, addons FROM runtime').all() as unknown as RawRuntimeRow[];
    const out = new Map<string, RuntimeRecord>();
    for (const row of rows) {
      out.set(row.device_id, {
        state: this.parseJson<State>(row.state),
        queue: this.parseJson<Queue>(row.queue),
        addons: this.parseJson<ConnectAddon[]>(row.addons),
      });
    }
    return out;
  }

  saveRuntime(deviceId: string, runtime: RuntimeRecord, now = Date.now()): void {
    this.db
      .prepare(
        `INSERT INTO runtime (device_id, state, queue, addons, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(device_id) DO UPDATE SET
           state = excluded.state,
           queue = excluded.queue,
           addons = excluded.addons,
           updated_at = excluded.updated_at`,
      )
      .run(
        deviceId,
        runtime.state ? JSON.stringify(runtime.state) : null,
        runtime.queue ? JSON.stringify(runtime.queue) : null,
        runtime.addons ? JSON.stringify(runtime.addons) : null,
        now,
      );
  }

  // ---- replay ---------------------------------------------------------------------------

  loadReplays(): Map<string, ReplayRecord> {
    const rows = this.db.prepare('SELECT device_id, payload, revision, updated_at FROM replays').all() as unknown as RawReplayRow[];
    const out = new Map<string, ReplayRecord>();
    for (const row of rows) {
      const payload = this.parseJson<ReplaySync>(row.payload);
      if (payload) {
        out.set(row.device_id, {
          deviceId: row.device_id,
          payload,
          revision: row.revision,
          updatedAt: row.updated_at,
        });
      }
    }
    return out;
  }

  saveReplay(deviceId: string, payload: ReplaySync, now = Date.now()): { revision: number; updatedAt: number } {
    const existing = this.db.prepare('SELECT revision FROM replays WHERE device_id = ?').get(deviceId) as
      | { revision: number }
      | undefined;
    const revision = (existing?.revision ?? 0) + 1;
    this.db
      .prepare(
        `INSERT INTO replays (device_id, payload, revision, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(device_id) DO UPDATE SET
           payload = excluded.payload,
           revision = excluded.revision,
           updated_at = excluded.updated_at`,
      )
      .run(deviceId, JSON.stringify(payload), revision, now);
    return { revision, updatedAt: now };
  }

  // ---- room -----------------------------------------------------------------------------

  getRoom(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM room WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setRoom(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO room (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value);
  }

  private deviceFromRow(row: RawDeviceRow): DeviceRecord {
    return {
      id: row.id,
      name: row.name,
      platform: row.platform,
      form: row.form,
      app: row.app,
      tokenHash: row.token_hash,
      createdAt: row.created_at,
      lastSeen: row.last_seen,
      revokedAt: row.revoked_at,
    };
  }

  private parseJson<T>(value: string | null): T | null {
    if (!value) return null;
    try {
      return JSON.parse(value) as T;
    } catch {
      return null;
    }
  }
}
