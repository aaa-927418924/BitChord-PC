import { app, powerMonitor, safeStorage } from 'electron';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join } from 'node:path';
import {
  CONNECT_DEFAULT_PORT,
  CONNECT_RELAY_VERSION,
  normalizeRelayUrl,
  type ConnectAddon,
  type ConnectDevice,
  type ConnectEvent,
  type ConnectMode,
  type ConnectPairing,
  type ConnectSnapshot,
  type DeviceForm,
  type RelayClientMessage,
  type RelayState,
  type RelayStatus,
  type SessionMessage,
  type State,
} from '@bitchord/shared/connect';
import { randomId } from './crypto';
import { browse, gateways, networkSignature, type Found } from './discovery';
import { greet, HandshakeError, Link, type Own } from './link';

/**
 * BitChord Connect on the desktop: keeps every paired phone on this network
 * connected, and tells the page what they are doing.
 *
 * A pairing is an identity and a key, never an address. The phone's address
 * is looked up again each time — by its id over mDNS, at the last address it
 * had, and at the default gateway (a hotspot or USB tether) — so a phone that
 * got a new IP, a computer that restarted, or both moving to another network
 * together, all reconnect by themselves without asking anybody anything.
 *
 * It looks every [SCAN_MS] while a paired phone is missing, at once when the
 * computer's networks change or it wakes from sleep, and never while Connect
 * is off.
 */

const SCAN_MS = 12_000;
/** When a paired phone is missing, redial sooner so foreground return recovers quickly. */
const MISSING_SCAN_MS = 2_500;
const NETWORK_POLL_MS = 4_000;

interface Sealed {
  sealed: boolean;
  data: string;
}

interface PairedPhone {
  id: string;
  name: string;
  platform: string;
  form: string;
  /** Base64 pairing key. */
  key: string;
  pairedAt: number;
  /** Where it was last reached: tried first, never relied on. */
  host?: string;
  port?: number;
}

interface Stored {
  deviceId?: string;
  name?: string;
  form?: DeviceForm;
  enabled?: boolean;
  phones?: Sealed;
  relayEnabled?: boolean;
  relayUrl?: string;
  relayToken?: Sealed;
}

interface RelayDeviceInfo {
  id: string;
  name: string;
  platform: string;
  form: string;
  connected: boolean;
  presence: string;
  state: State | null;
  stateAt: number;
  queue: ConnectDevice['queue'];
  addons: ConnectDevice['addons'];
}

interface RelaySocketHandle {
  ws: WebSocket;
  stop: () => void;
}

interface Live {
  found: Found | null;
  link: Link | null;
  hello: { name: string; platform: string; form: string } | null;
  state: State | null;
  stateAt: number;
  queue: ConnectDevice['queue'];
  addons: ConnectDevice['addons'];
}

type Emit = (event: ConnectEvent) => void;

export class ConnectManager {
  private stored: Stored = {};
  private phones: PairedPhone[] = [];
  private readonly live = new Map<string, Live>();
  private pairing: ConnectPairing | null = null;
  private pairingCancel: (() => void) | null = null;
  private scanning: Promise<void> | null = null;
  private scanAgain = false;
  private scanTimer: ReturnType<typeof setTimeout> | null = null;
  private netTimer: ReturnType<typeof setInterval> | null = null;
  private lastNetwork = '';
  private readonly dialling = new Set<string>();

  private relayEnabled = false;
  private relayUrl: string | null = null;
  private relayToken: string | null = null;
  private relayStatus: RelayStatus = 'disabled';
  private relayError: string | null = null;
  private relayPendingInvite: string | null = null;
  private relaySocket: RelaySocketHandle | null = null;
  private relayReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private relayReconnectAttempt = 0;
  private relayAuthBlocked = false;
  private relayDevices = new Map<string, RelayDeviceInfo>();
  private relayActiveId: string | null = null;

  constructor(private readonly emit: Emit) {}

  // ---- Lifecycle ---------------------------------------------------------------------

  start() {
    this.load();
    powerMonitor.on('resume', () => {
      if (this.mode === 'relay') this.startRelay();
      else this.scanSoon();
    });
    if (!this.enabled) return;
    if (this.mode === 'relay') this.startRelay();
    else this.run();
  }

  get mode(): ConnectMode {
    return this.relayEnabled ? 'relay' : 'lan';
  }

  private run() {
    this.lastNetwork = networkSignature();
    this.scanSoon();
    this.netTimer ??= setInterval(() => {
      const now = networkSignature();
      if (now !== this.lastNetwork) {
        this.lastNetwork = now;
        // A new network: every address learnt on the old one is stale.
        for (const [id, entry] of this.live) if (!entry.link) this.live.delete(id);
        this.scanSoon();
      }
    }, NETWORK_POLL_MS);
  }

  private halt() {
    if (this.scanTimer) clearTimeout(this.scanTimer);
    if (this.netTimer) clearInterval(this.netTimer);
    this.scanTimer = null;
    this.netTimer = null;
    for (const entry of this.live.values()) entry.link?.close('off');
    this.live.clear();
    this.scanAgain = false;
    this.pairingCancel?.();
  }

  get enabled() {
    return this.stored.enabled !== false;
  }

  // ---- What the page asks -------------------------------------------------------------

  snapshot(): ConnectSnapshot {
    const own = this.own();
    if (this.mode === 'relay') {
      const devices: ConnectDevice[] = [...this.relayDevices.values()]
        .filter((device) => device.id !== own.id)
        .map((device) => ({
          id: device.id,
          name: device.name,
          platform: device.platform,
          form: device.form,
          paired: true,
          connected: device.connected,
          state: device.state,
          stateAt: device.state?.sentAt ?? device.stateAt,
          queue: device.queue,
          addons: device.addons,
        }));
      return {
        id: own.id,
        platform: own.platform,
        enabled: this.enabled,
        name: own.name,
        form: own.form as DeviceForm,
        devices,
        pairing: null,
        mode: 'relay',
        activeId: this.relayActiveId,
        relay: this.relayState(),
      };
    }
    const ids = new Set([...this.phones.map((p) => p.id), ...this.live.keys()]);
    const devices: ConnectDevice[] = [...ids].map((id) => {
      const paired = this.phones.find((p) => p.id === id);
      const entry = this.live.get(id);
      return {
        id,
        name: paired?.name ?? entry?.hello?.name ?? entry?.found?.name ?? 'Phone',
        platform: paired?.platform ?? entry?.hello?.platform ?? entry?.found?.platform ?? 'android',
        form: paired?.form ?? entry?.hello?.form ?? 'phone',
        paired: !!paired,
        connected: !!entry?.link,
        state: entry?.state ?? null,
        stateAt: entry?.stateAt ?? 0,
        queue: entry?.queue ?? null,
        addons: entry?.addons ?? null,
      };
    });
    return {
      id: this.own().id,
      platform: this.own().platform,
      enabled: this.enabled,
      name: this.own().name,
      form: this.own().form as DeviceForm,
      devices,
      pairing: this.pairing,
      mode: 'lan',
      activeId: null,
      relay: {
        enabled: false,
        url: this.relayUrl,
        status: 'disabled',
        connected: false,
        error: null,
      },
    };
  }

  private relayState(): RelayState {
    if (!this.relayEnabled) {
      return { enabled: false, url: this.relayUrl, status: 'disabled', connected: false, error: null };
    }
    if (!this.enabled) {
      return { enabled: true, url: this.relayUrl, status: 'disabled', connected: false, error: null };
    }
    if (!this.relayUrl) {
      return { enabled: true, url: null, status: 'notConfigured', connected: false, error: null };
    }
    return {
      enabled: true,
      url: this.relayUrl,
      status: this.relayStatus,
      connected: this.relayStatus === 'connected',
      error: this.relayError,
    };
  }

  set(change: { enabled?: boolean; name?: string | null; form?: DeviceForm }) {
    const relay = this.mode === 'relay';
    if (change.name !== undefined) {
      const name = change.name?.trim().slice(0, 60) || undefined;
      this.save({ name });
      if (relay) this.relaySend({ t: 'device', name: this.own().name });
      else for (const entry of this.live.values()) entry.link?.send({ t: 'device', name: this.own().name });
    }
    if (change.form) {
      this.save({ form: change.form });
      if (relay && this.relayStatus === 'connected') this.startRelay();
    }
    if (change.enabled !== undefined && change.enabled !== this.enabled) {
      this.save({ enabled: change.enabled });
      if (change.enabled) {
        if (relay) this.startRelay();
        else this.run();
      } else if (relay) {
        this.stopRelay('disabled');
      } else {
        this.halt();
      }
    }
    this.changed();
  }

  /** Relay settings from the Connect to Phone page. */
  setRelay(change: { enabled?: boolean; url?: string | null; invite?: string }): ConnectSnapshot {
    if (change.url !== undefined) {
      if (change.url === null || !change.url.trim()) {
        this.relayUrl = null;
        this.relayToken = null;
        this.relayPendingInvite = null;
        this.relayError = null;
        this.relayAuthBlocked = false;
        this.relayEnabled = false;
        this.stopRelay('disabled');
        this.saveRelay();
        if (this.enabled) this.run();
        this.changed();
        return this.snapshot();
      }
      const normalized = normalizeRelayUrl(change.url);
      if (!normalized.ok) {
        this.relayError = normalized.error;
        this.relayStatus = 'error';
        this.changed();
        return this.snapshot();
      }
      const changedUrl = normalized.base !== this.relayUrl;
      if (changedUrl) {
        this.relayToken = null;
        this.relayPendingInvite = null;
        this.relayAuthBlocked = false;
        this.relayDevices.clear();
        this.relayActiveId = null;
      }
      this.relayUrl = normalized.base;
      this.relayEnabled = true;
      this.relayError = null;
      this.enableForRelay();
      this.saveRelay();
      this.startRelay();
      this.changed();
      return this.snapshot();
    }
    if (change.enabled !== undefined) {
      if (change.enabled) {
        this.relayEnabled = true;
        this.relayAuthBlocked = false;
        this.relayError = null;
        this.enableForRelay();
        this.saveRelay();
        if (this.relayUrl) this.startRelay();
        else {
          this.stopRelay('notConfigured');
          this.relayStatus = 'notConfigured';
        }
      } else {
        this.relayEnabled = false;
        this.relayAuthBlocked = false;
        this.relayError = null;
        this.stopRelay('disabled');
        this.saveRelay();
        if (this.enabled) this.run();
      }
      this.changed();
      return this.snapshot();
    }
    if (change.invite !== undefined) {
      this.relayPendingInvite = change.invite.trim();
      this.relayError = null;
      this.relayAuthBlocked = false;
      if (this.mode === 'relay' && this.enabled && this.relayUrl) this.startRelay();
      this.changed();
      return this.snapshot();
    }
    return this.snapshot();
  }

  private enableForRelay(): void {
    if (this.enabled) return;
    this.save({ enabled: true });
  }

  private saveRelay(): void {
    this.save({
      relayEnabled: this.relayEnabled || undefined,
      relayUrl: this.relayUrl ?? undefined,
      relayToken: this.relayToken ? seal(this.relayToken) : undefined,
    });
  }

  private stopRelay(status: RelayStatus): void {
    if (this.relayReconnectTimer) {
      clearTimeout(this.relayReconnectTimer);
      this.relayReconnectTimer = null;
    }
    this.relayReconnectAttempt = 0;
    const socket = this.relaySocket;
    this.relaySocket = null;
    if (socket) socket.stop();
    this.relayStatus = status;
    this.relayDevices.clear();
    this.relayActiveId = null;
    this.relayPendingInvite = null;
  }

  private startRelay(): void {
    if (!this.enabled || !this.relayEnabled || !this.relayUrl) return;
    this.halt();
    const normalized = normalizeRelayUrl(this.relayUrl);
    if (!normalized.ok) {
      this.relayStatus = 'error';
      this.relayError = normalized.error;
      this.changed();
      return;
    }
    if (this.relayReconnectTimer) {
      clearTimeout(this.relayReconnectTimer);
      this.relayReconnectTimer = null;
    }
    if (this.relaySocket) {
      this.relaySocket.stop();
      this.relaySocket = null;
    }
    this.relayStatus = 'connecting';
    this.relayError = null;
    this.relayAuthBlocked = false;
    this.changed();

    const socket = new WebSocket(normalized.socket);
    let stopped = false;
    let opened = false;
    let welcomed = false;
    const handle: RelaySocketHandle = {
      ws: socket,
      stop: () => {
        stopped = true;
        try {
          socket.close();
        } catch {
          // already closed
        }
      },
    };
    this.relaySocket = handle;
    const isCurrent = () => this.relaySocket === handle;

    socket.addEventListener('open', () => {
      if (!isCurrent()) return;
      opened = true;
      const own = this.own();
      const hello: Record<string, unknown> = {
        t: 'hello',
        v: CONNECT_RELAY_VERSION,
        id: own.id,
        name: own.name,
        platform: own.platform,
        form: own.form,
        app: own.app,
      };
      if (this.relayPendingInvite) hello.invite = this.relayPendingInvite;
      else if (this.relayToken) hello.token = this.relayToken;
      try {
        socket.send(JSON.stringify(hello));
      } catch {
        // close follows
      }
    });
    socket.addEventListener('message', (event) => {
      if (!isCurrent()) return;
      let raw: unknown;
      try {
        raw = JSON.parse(String((event as MessageEvent).data));
      } catch {
        return;
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
      const message = raw as Record<string, unknown>;
      if (message.t === 'welcome') {
        welcomed = true;
        this.handleRelayWelcome(message);
        return;
      }
      if (message.t === 'error' && !welcomed) {
        this.handleRelayAuthError(message);
        return;
      }
      this.handleRelayMessage(message);
    });
    socket.addEventListener('error', () => {
      // The close event reports the failure and schedules a retry.
    });
    socket.addEventListener('close', () => {
      if (!isCurrent()) return;
      this.relaySocket = null;
      if (stopped || this.relayAuthBlocked) return;
      if (this.relayStatus === 'connected') {
        this.relayStatus = 'error';
        this.relayError = 'Connection to the relay server was lost.';
      } else if (this.relayStatus === 'connecting') {
        this.relayStatus = 'error';
        this.relayError = opened
          ? 'The relay server did not accept the connection.'
          : 'Can’t reach the relay server. Check Tailscale and the server address.';
      }
      this.changed();
      this.scheduleRelayReconnect();
    });
  }

  private handleRelayWelcome(message: Record<string, unknown>): void {
    if (typeof message.token === 'string' && message.token) {
      this.relayToken = message.token;
      this.relayPendingInvite = null;
    }
    this.relayStatus = 'connected';
    this.relayError = null;
    this.relayAuthBlocked = false;
    this.relayReconnectAttempt = 0;
    this.saveRelay();
    this.changed();
  }

  private handleRelayAuthError(message: Record<string, unknown>): void {
    const code = typeof message.code === 'string' ? message.code : 'error';
    const detail = typeof message.message === 'string' ? message.message : null;
    if (code === 'unauthenticated' || code === 'revoked') this.relayToken = null;
    this.relayAuthBlocked = true;
    if (code === 'setupRequired' || code === 'inviteInvalid' || code === 'unauthenticated' || code === 'revoked') {
      this.relayStatus = 'needsSetup';
      this.relayError =
        code === 'setupRequired'
          ? 'Enter the setup code shown on the relay server.'
          : detail ?? 'That setup code is invalid or has expired.';
    } else {
      this.relayStatus = 'error';
      this.relayError = detail ?? 'The relay server rejected the connection.';
    }
    this.saveRelay();
    this.changed();
    const socket = this.relaySocket;
    this.relaySocket = null;
    socket?.stop();
  }

  private handleRelayMessage(message: Record<string, unknown>): void {
    const type = typeof message.t === 'string' ? message.t : '';
    switch (type) {
      case 'devices': {
        const next = new Map<string, RelayDeviceInfo>();
        const rawTargets = Array.isArray(message.targets) ? (message.targets as unknown[]) : [];
        for (const item of rawTargets) {
          if (!item || typeof item !== 'object') continue;
          const target = item as Record<string, unknown>;
          const id = typeof target.id === 'string' ? target.id : '';
          if (!id) continue;
          const previous = this.relayDevices.get(id);
          const state = target.state && typeof target.state === 'object' ? (target.state as State) : null;
          next.set(id, {
            id,
            name: typeof target.name === 'string' && target.name ? target.name : (previous?.name ?? 'Device'),
            platform: typeof target.platform === 'string' ? target.platform : (previous?.platform ?? 'unknown'),
            form: typeof target.form === 'string' ? target.form : (previous?.form ?? 'laptop'),
            connected: target.connected === true,
            presence: typeof target.presence === 'string' ? target.presence : target.connected === true ? 'foreground' : 'offline',
            state: state ?? previous?.state ?? null,
            stateAt: state?.sentAt ?? previous?.stateAt ?? 0,
            queue: previous?.queue ?? null,
            addons: Array.isArray(target.addons) ? (target.addons as ConnectAddon[]) : (previous?.addons ?? null),
          });
        }
        this.relayDevices = next;
        this.relayActiveId = typeof message.activeId === 'string' ? message.activeId : null;
        this.forwardRelayMessage('server', message as unknown as SessionMessage);
        this.changed();
        return;
      }
      case 'state': {
        const sourceId = typeof message.sourceId === 'string' ? message.sourceId : '';
        if (!sourceId) return;
        const state = message as unknown as State;
        const existing = this.relayDevices.get(sourceId);
        if (existing) {
          existing.state = state;
          existing.stateAt = state.sentAt ?? Date.now();
        } else {
          this.relayDevices.set(sourceId, {
            id: sourceId,
            name: state.sourceName ?? 'Device',
            platform: state.sourcePlatform ?? 'unknown',
            form: state.sourceForm ?? 'phone',
            connected: true,
            presence: 'foreground',
            state,
            stateAt: state.sentAt ?? Date.now(),
            queue: null,
            addons: null,
          });
        }
        this.forwardRelayMessage(sourceId, state);
        this.changedQuietly();
        return;
      }
      case 'queue': {
        const sourceId = typeof message.sourceId === 'string' ? message.sourceId : '';
        if (!sourceId) return;
        const existing = this.relayDevices.get(sourceId);
        if (existing) existing.queue = message as unknown as ConnectDevice['queue'];
        this.forwardRelayMessage(sourceId, message as unknown as SessionMessage);
        this.changedQuietly();
        return;
      }
      case 'addons': {
        const sourceId = typeof message.sourceId === 'string' ? message.sourceId : '';
        const existing = sourceId ? this.relayDevices.get(sourceId) : null;
        if (existing && Array.isArray(message.addons)) existing.addons = message.addons as ConnectAddon[];
        this.forwardRelayMessage(sourceId || 'server', message as unknown as SessionMessage);
        this.changed();
        return;
      }
      default: {
        const from = typeof message.sourceId === 'string' && message.sourceId ? message.sourceId : 'server';
        this.forwardRelayMessage(from, message as unknown as SessionMessage);
      }
    }
  }

  private forwardRelayMessage(from: string, message: SessionMessage): void {
    this.emit({ kind: 'message', from, message });
  }

  private scheduleRelayReconnect(): void {
    if (!this.enabled || !this.relayEnabled || !this.relayUrl || this.relayAuthBlocked) return;
    if (this.relayReconnectTimer) return;
    const attempt = this.relayReconnectAttempt;
    this.relayReconnectAttempt += 1;
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5));
    this.relayReconnectTimer = setTimeout(() => {
      this.relayReconnectTimer = null;
      if (this.enabled && this.relayEnabled && this.relayUrl && !this.relayAuthBlocked) this.startRelay();
    }, delay);
  }

  private relaySend(message: RelayClientMessage | Record<string, unknown>): boolean {
    if (this.relayStatus !== 'connected') return false;
    const socket = this.relaySocket?.ws;
    if (!socket || socket.readyState !== 1) return false;
    try {
      socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  send(id: string, message: SessionMessage): boolean {
    if (this.mode === 'relay') return this.relaySend(message as unknown as Record<string, unknown>);
    return this.live.get(id)?.link?.send(message) ?? false;
  }

  forget(id: string) {
    if (this.mode === 'relay') {
      this.relaySend({ t: 'revoke', deviceId: id } as unknown as Record<string, unknown>);
      return;
    }
    this.phones = this.phones.filter((p) => p.id !== id);
    this.savePhones();
    this.live.get(id)?.link?.close('forgotten');
    this.live.delete(id);
    this.changed();
  }

  rescan() {
    if (this.mode === 'relay') return;
    this.scanSoon();
  }

  /** Starts pairing with a phone found on the network: its listener accepts the code there. */
  async pair(id: string) {
    if (this.mode === 'relay') return;
    const entry = this.live.get(id);
    const found = entry?.found;
    if (!found || this.pairing?.status === 'waiting' || this.pairing?.status === 'connecting') return;
    const name = entry.hello?.name ?? found.name ?? 'Phone';
    this.pairing = { deviceId: id, name, code: null, status: 'connecting' };
    this.changed();
    let cancelled = false;
    try {
      const greeting = await greet(found.host, found.port, this.own());
      this.pairingCancel = () => {
        cancelled = true;
        greeting.socket.close('cancelled');
      };
      const link = await Link.pair(
        greeting,
        this.own(),
        (code) => {
          this.pairing = { deviceId: id, name, code, status: 'waiting' };
          this.changed();
        },
        (key) => {
          this.phones = [
            ...this.phones.filter((p) => p.id !== greeting.hello.id),
            {
              id: greeting.hello.id,
              name: greeting.hello.name,
              platform: greeting.hello.platform,
              form: greeting.hello.form,
              key: key.toString('base64'),
              pairedAt: Date.now(),
              host: found.host,
              port: found.port,
            },
          ];
          this.savePhones();
        },
        (message) => this.onMessage(greeting.hello.id, message),
      );
      this.attach(greeting.hello.id, link, found);
      this.pairing = { deviceId: id, name, code: this.pairing?.code ?? null, status: 'paired' };
    } catch (error) {
      const code = error instanceof HandshakeError ? error.code : 'protocol';
      this.pairing = cancelled
        ? null
        : { deviceId: id, name, code: null, status: code === 'declined' ? 'declined' : 'failed', message: String(error instanceof Error ? error.message : error) };
    } finally {
      this.pairingCancel = null;
      this.changed();
    }
  }

  cancelPairing() {
    this.pairingCancel?.();
    this.pairing = null;
    this.changed();
  }

  // ---- Finding and dialling --------------------------------------------------------------

  private scanSoon() {
    if (!this.enabled) return;
    if (this.scanTimer) {
      clearTimeout(this.scanTimer);
      this.scanTimer = null;
    }
    if (this.scanning) {
      // A scan just started before the phone advertised (or before a page
      // opened): run one more as soon as it settles instead of dropping it.
      this.scanAgain = true;
      return;
    }
    this.scanAgain = false;
    this.scanning = this.scan().finally(() => {
      this.scanning = null;
      if (!this.enabled) return;
      if (this.scanAgain) {
        this.scanAgain = false;
        this.scanSoon();
      } else {
        const missing = this.phones.some((phone) => !this.live.get(phone.id)?.link);
        this.scanTimer = setTimeout(() => {
          this.scanTimer = null;
          this.scanSoon();
        }, missing ? MISSING_SCAN_MS : SCAN_MS);
      }
    });
  }

  private async scan() {
    const [mdns, gws] = await Promise.all([browse().catch(() => [] as Found[]), gateways().catch(() => [] as string[])]);
    const candidates: Found[] = [...mdns];
    // Where each paired phone was last, then the gateways: both are guesses
    // until the phone's hello says who it is.
    for (const phone of this.phones) {
      if (phone.host && !candidates.some((c) => c.id === phone.id)) {
        candidates.push({ id: phone.id, name: phone.name, host: phone.host, port: phone.port ?? CONNECT_DEFAULT_PORT, via: 'remembered' });
      }
    }
    for (const host of gws) {
      if (!candidates.some((c) => c.host === host)) {
        candidates.push({ id: null, name: null, host, port: CONNECT_DEFAULT_PORT, via: 'gateway' });
      }
    }
    await Promise.all(candidates.map((candidate) => this.consider(candidate)));
    this.changed();
  }

  /** Says hello to one candidate; resumes the session when it is a paired phone, lists it when not. */
  private async consider(candidate: Found) {
    if (candidate.id && this.live.get(candidate.id)?.link) return;
    // mDNS already names the phone and its address: list it at once, even if
    // the WebSocket greeting is still in flight or fails. The page can then
    // show the discovered phone and offer Pair instead of hiding it silently.
    if (candidate.id) {
      const entry = this.entry(candidate.id);
      const name = candidate.name ?? entry.hello?.name ?? entry.found?.name ?? 'Phone';
      const platform = candidate.platform ?? entry.hello?.platform ?? entry.found?.platform ?? null;
      const changed =
        !entry.found ||
        entry.found.host !== candidate.host ||
        entry.found.port !== candidate.port ||
        entry.found.name !== name ||
        entry.found.platform !== platform;
      entry.found = { ...candidate, id: candidate.id, name, platform };
      if (changed) this.changed();
    }
    // An unpaired phone already listed needs no greeting on every scan; keep
    // its address current and let Pair dial it when asked.
    const known = candidate.id ? this.live.get(candidate.id) : null;
    if (candidate.id && known?.hello && !this.phones.some((p) => p.id === candidate.id)) {
      known.found = { ...candidate, id: candidate.id, name: known.hello.name };
      return;
    }
    const key = `${candidate.host}:${candidate.port}`;
    if (this.dialling.has(key)) return;
    this.dialling.add(key);
    try {
      const greeting = await greet(candidate.host, candidate.port, this.own(), candidate.via === 'mdns' ? 3000 : 1500);
      const id = greeting.hello.id;
      const found: Found = { ...candidate, id, name: greeting.hello.name };
      const entry = this.entry(id);
      entry.found = found;
      entry.hello = { name: greeting.hello.name, platform: greeting.hello.platform, form: greeting.hello.form };
      if (entry.link) {
        greeting.socket.close('duplicate');
        return;
      }
      const phone = this.phones.find((p) => p.id === id);
      if (!phone) {
        // Not ours (yet): listed, so the page can offer to pair with it.
        greeting.socket.close('later');
        return;
      }
      if (!greeting.hello.known) {
        // The phone forgot this computer: the key here is no use any more.
        greeting.socket.close('unpaired');
        this.phones = this.phones.filter((p) => p.id !== id);
        this.savePhones();
        return;
      }
      const link = await Link.resume(greeting, Buffer.from(phone.key, 'base64'), this.own(), (m) => this.onMessage(id, m));
      this.attach(id, link, found);
    } catch (error) {
      if (error instanceof HandshakeError && error.code === 'unpaired' && candidate.id) {
        this.phones = this.phones.filter((p) => p.id !== candidate.id);
        this.savePhones();
      }
    } finally {
      this.dialling.delete(key);
    }
  }

  private attach(id: string, link: Link, found: Found) {
    const entry = this.entry(id);
    entry.link?.close('replaced');
    entry.link = link;
    entry.found = found;
    const phone = this.phones.find((p) => p.id === id);
    if (phone && (phone.host !== found.host || phone.port !== found.port || phone.name !== link.peer.name)) {
      phone.host = found.host;
      phone.port = found.port;
      phone.name = link.peer.name;
      this.savePhones();
    }
    link.onClosed(() => {
      if (entry.link !== link) return;
      entry.link = null;
      entry.state = null;
      entry.queue = null;
      this.changed();
      // Straight back, in case it was a blip; the timer covers the rest.
      setTimeout(() => this.scanSoon(), 2000);
    });
    link.send({ t: 'addonsRequest' });
    this.changed();
  }

  private entry(id: string): Live {
    let entry = this.live.get(id);
    if (!entry) {
      entry = { found: null, link: null, hello: null, state: null, stateAt: 0, queue: null, addons: null };
      this.live.set(id, entry);
    }
    return entry;
  }

  private onMessage(id: string, message: SessionMessage) {
    const entry = this.entry(id);
    switch (message.t) {
      case 'state':
        entry.state = message;
        entry.stateAt = Date.now();
        break;
      case 'queue':
        entry.queue = message;
        break;
      case 'addons':
        entry.addons = message.addons;
        break;
      case 'device': {
        const phone = this.phones.find((p) => p.id === id);
        if (phone) {
          phone.name = message.name;
          this.savePhones();
        }
        if (entry.hello) entry.hello.name = message.name;
        break;
      }
      case 'ping':
        entry.link?.send({ t: 'pong', at: message.at });
        return;
      case 'addonsRequest':
        // Answered by the page, which owns the addon list.
        break;
      default:
        break;
    }
    this.emit({ kind: 'message', from: id, message });
    if (message.t !== 'state' && message.t !== 'queue' && message.t !== 'sync') this.changed();
    else this.changedQuietly();
  }

  // ---- Who this computer is ----------------------------------------------------------------

  own(): Own {
    return {
      id: this.stored.deviceId!,
      name: this.stored.name || defaultName(),
      platform: process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux',
      form: this.stored.form ?? 'laptop',
      app: app.getVersion(),
    };
  }

  // ---- Storage ---------------------------------------------------------------------------------

  private file = () => join(app.getPath('userData'), 'bitchord-connect.json');

  private load() {
    try {
      this.stored = JSON.parse(readFileSync(this.file(), 'utf8')) as Stored;
    } catch {
      this.stored = {};
    }
    if (!this.stored.deviceId) this.save({ deviceId: randomId() });
    const raw = unseal(this.stored.phones);
    try {
      this.phones = raw ? (JSON.parse(raw) as PairedPhone[]) : [];
    } catch {
      this.phones = [];
    }
    this.relayEnabled = this.stored.relayEnabled === true;
    this.relayUrl = this.stored.relayUrl ?? null;
    this.relayToken = unseal(this.stored.relayToken);
    this.relayPendingInvite = null;
    this.relayAuthBlocked = false;
    this.relayDevices.clear();
    this.relayActiveId = null;
    this.relayStatus = this.relayEnabled ? (this.relayUrl ? 'connecting' : 'notConfigured') : 'disabled';
  }

  private save(change: Partial<Stored>) {
    this.stored = { ...this.stored, ...change };
    for (const key of Object.keys(change) as (keyof Stored)[]) if (change[key] === undefined) delete this.stored[key];
    const file = this.file();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(this.stored), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }

  private savePhones() {
    this.save({ phones: seal(JSON.stringify(this.phones)) });
  }

  // ---- Telling the page -----------------------------------------------------------------------

  private quietTimer: ReturnType<typeof setTimeout> | null = null;

  private changed() {
    if (this.quietTimer) clearTimeout(this.quietTimer);
    this.quietTimer = null;
    this.emit({ kind: 'snapshot', snapshot: this.snapshot() });
  }

  /** State and queue frames come often; the page reads them off the message events, the snapshot can wait. */
  private changedQuietly() {
    this.quietTimer ??= setTimeout(() => this.changed(), 1000);
  }
}

/**
 * The computer's own name, as phones list it: the host name, minus macOS's
 * `.local` and its dashes for spaces. A Windows default (`DESKTOP-7F3K2QJ`)
 * is kept as it is — it is still what that PC is called on the network — and
 * Settings → Devices can rename it.
 */
function defaultName(): string {
  const host = os.hostname().replace(/\.local$/i, '');
  return process.platform === 'darwin' ? host.replace(/-/g, ' ') : host;
}

function seal(text: string): Sealed {
  if (safeStorage.isEncryptionAvailable()) return { sealed: true, data: safeStorage.encryptString(text).toString('base64') };
  return { sealed: false, data: text };
}

function unseal(value: Sealed | undefined): string | null {
  if (!value) return null;
  try {
    return value.sealed ? safeStorage.decryptString(Buffer.from(value.data, 'base64')) : value.data;
  } catch {
    return null;
  }
}
