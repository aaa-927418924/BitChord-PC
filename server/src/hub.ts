import type {
  ConnectAddon,
  ConnectError,
  ConnectTarget,
  DevicePresence,
  Devices,
  Load,
  Queue,
  ReplaySync,
  ReplaySyncMonth,
  SessionMessage,
  State,
} from '@bitchord/shared/connect';
import type { DeviceRecord, ReplayRecord, RelayStore, RuntimeRecord } from './store.js';

export const ACTIVE_IDLE_MS = 15 * 60 * 1000;
const RELEASE_GRACE_MS = 3000;

export interface HubConnection {
  /** Returns false when the frame could not be handed to the socket. */
  send(message: unknown): boolean;
  close(code?: number, reason?: string): void;
}

interface Runtime extends RuntimeRecord {
  presence: DevicePresence | 'offline';
  connected: boolean;
  lastHeard: number;
}

type Incoming = Record<string, unknown>;

function isRecord(value: unknown): value is Incoming {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function stringField(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/**
 * The relay room's authoritative hub: device presence, the active speaker,
 * state/queue relay, transfers, and Replay snapshot storage. Audio never
 * crosses this process.
 */
export class RelayHub {
  private readonly devices = new Map<string, DeviceRecord>();
  private readonly runtimes = new Map<string, Runtime>();
  private readonly replays = new Map<string, ReplayRecord>();
  private readonly connections = new Map<string, HubConnection>();
  private readonly releasedAt = new Map<string, number>();
  private activeId: string | null;
  private activeIdleSince: number | null = null;
  private readonly activeIdleMs: number;
  private readonly now: () => number;

  constructor(
    private readonly store: RelayStore,
    options: { activeIdleMs?: number; now?: () => number } = {},
  ) {
    this.activeIdleMs = options.activeIdleMs ?? ACTIVE_IDLE_MS;
    this.now = options.now ?? (() => Date.now());

    for (const device of store.listDevices()) this.devices.set(device.id, device);
    for (const [id, runtime] of store.loadRuntimes()) {
      if (!this.devices.has(id)) continue;
      const device = this.devices.get(id)!;
      this.runtimes.set(id, {
        state: runtime.state,
        queue: runtime.queue,
        addons: runtime.addons,
        presence: 'offline',
        connected: false,
        lastHeard: device.lastSeen,
      });
    }
    for (const device of this.devices.values()) this.runtime(device.id);
    for (const [id, replay] of store.loadReplays()) {
      if (this.devices.has(id)) this.replays.set(id, replay);
    }
    const savedActive = store.getRoom('activeId');
    this.activeId = savedActive && this.devices.has(savedActive) ? savedActive : null;
  }

  deviceCount(): number {
    return this.devices.size;
  }

  /** Adds or refreshes a device after enrollment / login. */
  syncDevice(record: DeviceRecord): void {
    this.devices.set(record.id, record);
    this.runtime(record.id);
  }

  /** Called after authentication succeeded, right after `welcome` was sent. */
  connect(deviceId: string, connection: HubConnection, phase: DevicePresence = 'foreground'): void {
    const previous = this.connections.get(deviceId);
    if (previous && previous !== connection) previous.close(4001, 'replaced');
    this.connections.set(deviceId, connection);
    const runtime = this.runtime(deviceId);
    runtime.connected = true;
    runtime.presence = phase;
    runtime.lastHeard = this.now();
    this.store.touchDevice(deviceId, runtime.lastHeard);

    connection.send(this.devicesMessage());
    this.sendActiveSnapshotTo(deviceId);
    for (const [id, replay] of this.replays) {
      if (id === deviceId || !this.devices.has(id)) continue;
      connection.send(this.replayMessage(id, replay));
    }
    this.broadcast(this.devicesMessage(), deviceId);
  }

  disconnect(deviceId: string, connection: HubConnection): void {
    if (this.connections.get(deviceId) !== connection) return;
    this.connections.delete(deviceId);
    const runtime = this.runtimes.get(deviceId);
    if (runtime) {
      runtime.connected = false;
      runtime.presence = 'offline';
      runtime.lastHeard = this.now();
      this.store.touchDevice(deviceId, runtime.lastHeard);
    }
    this.broadcast(this.devicesMessage(), deviceId);
  }

  receive(deviceId: string, raw: Incoming): void {
    const device = this.devices.get(deviceId);
    if (!device) return;
    const t = stringField(raw.t) ?? '';
    const runtime = this.runtime(deviceId);
    runtime.lastHeard = this.now();
    switch (t) {
      case 'state':
        this.handleState(deviceId, raw as unknown as State);
        break;
      case 'queue':
        this.handleQueue(deviceId, raw as unknown as Queue);
        break;
      case 'select':
        this.handleSelect(deviceId, stringField(raw.targetId));
        break;
      case 'control':
        this.handleControl(deviceId, raw);
        break;
      case 'load':
        this.handleLoad(deviceId, raw);
        break;
      case 'release':
        this.handleRelease(deviceId);
        break;
      case 'presence': {
        const phase = raw.phase;
        if (phase === 'foreground' || phase === 'background' || phase === 'inactive') {
          runtime.presence = phase;
          this.broadcast(this.devicesMessage());
        }
        break;
      }
      case 'replaySync':
        this.handleReplay(deviceId, raw);
        break;
      case 'favorite':
        if (typeof raw.id === 'string' && typeof raw.liked === 'boolean') {
          this.broadcast({ t: 'favorite', id: raw.id, liked: raw.liked, sourceId: deviceId }, deviceId);
        }
        break;
      case 'lyricsRequest':
      case 'lyrics':
        this.broadcast({ ...raw, sourceId: deviceId } as unknown as SessionMessage, deviceId);
        break;
      case 'addonsRequest':
        this.broadcast({ ...raw, t: 'addonsRequest', sourceId: deviceId }, deviceId);
        break;
      case 'addons':
        runtime.addons = Array.isArray(raw.addons) ? (raw.addons as ConnectAddon[]) : [];
        this.store.saveRuntime(deviceId, runtime, this.now());
        this.broadcast({ ...raw, t: 'addons', sourceId: deviceId } as unknown as SessionMessage, deviceId);
        this.broadcast(this.devicesMessage());
        break;
      case 'device':
        this.handleDeviceName(deviceId, device, stringField(raw.name));
        break;
      case 'revoke':
        this.handleRevoke(deviceId, stringField(raw.deviceId));
        break;
      default:
        // sync, ping/pong, devices, welcome and unknown frames are ignored in relay mode.
        break;
    }
  }

  /** Periodically clears stale active devices and expired release grace windows. */
  tick(now = this.now()): void {
    for (const [id, at] of this.releasedAt) {
      if (now - at > RELEASE_GRACE_MS * 2) this.releasedAt.delete(id);
    }
    if (!this.activeId) {
      this.activeIdleSince = null;
      return;
    }
    const runtime = this.runtimes.get(this.activeId);
    const connection = this.connections.get(this.activeId);
    if (!runtime) {
      this.clearActive();
      return;
    }
    const playing = runtime.state?.playing === true;
    if (playing && connection) {
      this.activeIdleSince = null;
      return;
    }
    if (!connection && now - runtime.lastHeard >= this.activeIdleMs) {
      this.clearActive();
      return;
    }
    if (playing) {
      // The active device is briefly offline while it was playing; keep it
      // selected until it has been gone for the same idle window.
      if (now - runtime.lastHeard >= this.activeIdleMs) this.clearActive();
      return;
    }
    if (this.activeIdleSince === null) {
      this.activeIdleSince = now;
      return;
    }
    if (now - this.activeIdleSince >= this.activeIdleMs) this.clearActive();
  }

  /** Removes devices revoked out-of-band (CLI `revoke`). */
  pruneRevoked(): boolean {
    const activeIds = new Set(this.store.listDevices().map((device) => device.id));
    let changed = false;
    for (const id of [...this.devices.keys()]) {
      if (activeIds.has(id)) continue;
      const connection = this.connections.get(id);
      if (connection) {
        connection.send({ t: 'error', code: 'revoked', message: 'This device was removed from the relay.' });
        connection.close(4004, 'revoked');
        this.connections.delete(id);
      }
      this.devices.delete(id);
      this.runtimes.delete(id);
      changed = true;
      if (this.activeId === id) {
        this.activeId = null;
        this.activeIdleSince = null;
        this.store.setRoom('activeId', '');
      }
    }
    if (changed) this.broadcast(this.devicesMessage());
    return changed;
  }

  closeAll(): void {
    for (const connection of this.connections.values()) connection.close(1001, 'shutdown');
    this.connections.clear();
  }

  // ---- state / queue --------------------------------------------------------------------

  private handleState(deviceId: string, state: State): void {
    const now = this.now();
    const stored: State = { ...state, t: 'state', sentAt: now };
    const runtime = this.runtime(deviceId);
    runtime.state = stored;
    runtime.lastHeard = now;
    this.store.saveRuntime(deviceId, runtime, now);

    if (this.activeId === deviceId) {
      if (stored.playing) this.activeIdleSince = null;
      else if (this.activeIdleSince === null) this.activeIdleSince = now;
      this.broadcast(this.outState(deviceId, stored), deviceId);
      return;
    }
    if (this.activeId === null && stored.playing && !this.recentlyReleased(deviceId)) {
      this.setActive(deviceId);
      this.broadcast(this.outState(deviceId, { ...stored, active: true }), deviceId);
      if (runtime.queue) this.broadcast(this.outQueue(deviceId, runtime.queue), deviceId);
    }
  }

  private handleQueue(deviceId: string, queue: Queue): void {
    if (!Array.isArray(queue.tracks) || typeof queue.index !== 'number') return;
    const runtime = this.runtime(deviceId);
    runtime.queue = queue;
    this.store.saveRuntime(deviceId, runtime, this.now());
    if (this.activeId === deviceId) this.broadcast(this.outQueue(deviceId, queue), deviceId);
  }

  private handleSelect(deviceId: string, targetId: string | null): void {
    if (!targetId) return;
    const target = this.devices.get(targetId);
    if (!target) {
      this.sendError(deviceId, 'unknownTarget', 'That device is not registered on this relay.');
      return;
    }
    if (!this.connections.has(targetId)) {
      this.sendError(deviceId, 'targetOffline', `${target.name} is offline.`);
      return;
    }
    if (this.activeId === targetId) {
      this.sendTo(deviceId, this.devicesMessage());
      this.sendActiveSnapshotTo(deviceId);
      return;
    }

    const previous = this.activeId;
    if (previous && previous !== targetId) {
      const prevRuntime = this.runtime(previous);
      const queue = prevRuntime.queue;
      const state = prevRuntime.state;
      if (queue && queue.tracks.length > 0 && queue.index >= 0 && queue.index < queue.tracks.length) {
        const source = this.devices.get(previous);
        const load: Load = {
          t: 'load',
          tracks: queue.tracks,
          index: queue.index,
          positionMs: this.positionMs(state),
          playing: true,
          repeat: state?.repeat,
          shuffle: state?.shuffle,
          sourceId: previous,
          sourceName: source?.name,
        };
        if (!this.sendTo(targetId, load)) {
          this.sendError(deviceId, 'targetOffline', `${target.name} is offline.`);
          return;
        }
        this.sendTo(previous, { t: 'release', stop: true });
        this.noteReleased(previous);
        // The target is replacing its old queue with this Load; clear cached
        // old state so other devices do not briefly mirror stale playback.
        const targetRuntime = this.runtime(targetId);
        targetRuntime.state = null;
        targetRuntime.queue = null;
        this.store.saveRuntime(targetId, targetRuntime, this.now());
        this.setActive(targetId);
        return;
      }
      this.sendTo(previous, { t: 'release', stop: true });
      this.noteReleased(previous);
    }
    this.setActive(targetId);
    if (targetId !== deviceId) {
      const targetRuntime = this.runtime(targetId);
      if (targetRuntime.state) this.broadcast(this.outState(targetId, targetRuntime.state), targetId);
      if (targetRuntime.queue) this.broadcast(this.outQueue(targetId, targetRuntime.queue), targetId);
    }
  }

  private handleControl(deviceId: string, raw: Incoming): void {
    if (!this.activeId) {
      this.sendError(deviceId, 'noActive', 'Nothing is playing right now.');
      return;
    }
    if (this.activeId === deviceId) return;
    if (!this.connections.has(this.activeId)) {
      this.sendError(deviceId, 'targetOffline', 'The active device is offline.');
      return;
    }
    this.sendTo(this.activeId, { ...raw, t: 'control', sourceId: deviceId });
  }

  private handleLoad(deviceId: string, raw: Incoming): void {
    if (!this.activeId) {
      this.sendError(deviceId, 'noActive', 'Nothing is active to play on.');
      return;
    }
    if (this.activeId === deviceId) return;
    if (!this.connections.has(this.activeId)) {
      this.sendError(deviceId, 'targetOffline', 'The active device is offline.');
      return;
    }
    const device = this.devices.get(deviceId);
    this.sendTo(this.activeId, {
      ...raw,
      t: 'load',
      sourceId: deviceId,
      sourceName: device?.name,
    });
  }

  private handleRelease(deviceId: string): void {
    if (!this.activeId || this.activeId === deviceId) return;
    const previous = this.activeId;
    this.sendTo(previous, { t: 'release', stop: true });
    this.noteReleased(previous);
    this.setActive(deviceId);
    this.broadcastActiveSnapshot();
  }

  // ---- replay / misc --------------------------------------------------------------------

  private handleReplay(deviceId: string, raw: Incoming): void {
    if (!Array.isArray(raw.months)) {
      this.sendError(deviceId, 'protocol', 'Invalid Replay snapshot.');
      return;
    }
    const payload: ReplaySync = {
      t: 'replaySync',
      months: raw.months as ReplaySyncMonth[],
      ...(isRecord(raw.deleted) ? { deleted: raw.deleted as Record<string, number> } : {}),
    };
    const saved = this.store.saveReplay(deviceId, payload, this.now());
    const record: ReplayRecord = { deviceId, payload, revision: saved.revision, updatedAt: saved.updatedAt };
    this.replays.set(deviceId, record);
    this.broadcast(this.replayMessage(deviceId, record), deviceId);
  }

  private replayMessage(deviceId: string, replay: ReplayRecord): SessionMessage {
    return {
      ...replay.payload,
      t: 'replaySync',
      sourceId: deviceId,
      revision: replay.revision,
      updatedAt: replay.updatedAt,
    };
  }

  private handleDeviceName(deviceId: string, device: DeviceRecord, requested: string | null): void {
    if (!requested) return;
    const name = requested.trim().slice(0, 60);
    if (!name || name === device.name) return;
    device.name = name;
    this.store.updateProfile(deviceId, { name, platform: device.platform, form: device.form, app: device.app }, this.now());
    this.broadcast(this.devicesMessage());
  }

  private handleRevoke(deviceId: string, targetId: string | null): void {
    if (!targetId) return;
    const target = this.devices.get(targetId);
    if (!target) return;
    this.store.revokeDevice(targetId, this.now());
    this.devices.delete(targetId);
    this.runtimes.delete(targetId);
    const connection = this.connections.get(targetId);
    if (connection) {
      connection.send({ t: 'error', code: 'revoked', message: 'This device was removed from the relay.' });
      connection.close(4004, 'revoked');
      this.connections.delete(targetId);
    }
    if (this.activeId === targetId) {
      this.activeId = null;
      this.activeIdleSince = null;
      this.store.setRoom('activeId', '');
    }
    this.broadcast(this.devicesMessage());
    void deviceId;
  }

  // ---- outgoing helpers -----------------------------------------------------------------

  private activeSnapshotMessages(): SessionMessage[] {
    if (!this.activeId) return [];
    const runtime = this.runtime(this.activeId);
    const out: SessionMessage[] = [];
    if (runtime.state) out.push(this.outState(this.activeId, runtime.state));
    if (runtime.queue) out.push(this.outQueue(this.activeId, runtime.queue));
    return out;
  }

  private sendActiveSnapshotTo(deviceId: string, skipStateToTarget = false): void {
    if (!this.activeId) return;
    for (const message of this.activeSnapshotMessages()) {
      if (skipStateToTarget && this.activeId === deviceId && message.t === 'state') continue;
      this.sendTo(deviceId, message);
    }
  }

  private broadcastActiveSnapshot(): void {
    for (const message of this.activeSnapshotMessages()) this.broadcast(message, this.activeId ?? undefined);
  }

  private devicesMessage(): Devices {
    const targets: ConnectTarget[] = [];
    for (const device of this.devices.values()) {
      const runtime = this.runtime(device.id);
      targets.push({
        id: device.id,
        name: device.name,
        platform: device.platform,
        form: device.form,
        connected: runtime.connected,
        presence: runtime.connected ? runtime.presence : 'offline',
        state: runtime.state,
        addons: runtime.addons,
      });
    }
    return { t: 'devices', targets, activeId: this.activeId };
  }

  private outState(deviceId: string, state: State): State {
    const device = this.devices.get(deviceId);
    return {
      ...state,
      t: 'state',
      sentAt: state.sentAt ?? this.now(),
      sourceId: deviceId,
      sourceName: device?.name,
      sourcePlatform: device?.platform,
      sourceForm: device?.form,
    };
  }

  private outQueue(deviceId: string, queue: Queue): Queue {
    return { ...queue, t: 'queue', sourceId: deviceId };
  }

  private broadcast(message: SessionMessage, except?: string): void {
    for (const [id, connection] of this.connections) {
      if (id === except) continue;
      try {
        connection.send(message);
      } catch {
        // The socket close handler cleans the connection up.
      }
    }
  }

  private sendTo(deviceId: string, message: SessionMessage | Load | ConnectError | Incoming): boolean {
    const connection = this.connections.get(deviceId);
    if (!connection) return false;
    try {
      return connection.send(message);
    } catch {
      return false;
    }
  }

  private sendError(deviceId: string, code: string, message?: string): void {
    const error: ConnectError = message ? { t: 'error', code, message } : { t: 'error', code };
    this.sendTo(deviceId, error);
  }

  private setActive(deviceId: string): void {
    this.activeId = deviceId;
    this.activeIdleSince = null;
    this.releasedAt.delete(deviceId);
    this.store.setRoom('activeId', deviceId);
    this.broadcast(this.devicesMessage());
  }

  private clearActive(): void {
    this.activeId = null;
    this.activeIdleSince = null;
    this.store.setRoom('activeId', '');
    this.broadcast(this.devicesMessage());
  }

  private runtime(deviceId: string): Runtime {
    let runtime = this.runtimes.get(deviceId);
    if (!runtime) {
      runtime = { state: null, queue: null, addons: null, presence: 'offline', connected: false, lastHeard: 0 };
      this.runtimes.set(deviceId, runtime);
    }
    return runtime;
  }

  private noteReleased(deviceId: string): void {
    this.releasedAt.set(deviceId, this.now());
  }

  private recentlyReleased(deviceId: string): boolean {
    const at = this.releasedAt.get(deviceId);
    if (at === undefined) return false;
    if (this.now() - at <= RELEASE_GRACE_MS) return true;
    this.releasedAt.delete(deviceId);
    return false;
  }

  private positionMs(state: State | null): number {
    if (!state) return 0;
    let position = state.positionMs;
    if (state.playing && !state.buffering) {
      const rate = state.rate ?? 1;
      position += Math.max(0, this.now() - (state.sentAt ?? this.now())) * rate;
    }
    if (state.durationMs > 0) position = Math.min(position, state.durationMs);
    return Math.max(0, Math.round(position));
  }
}
