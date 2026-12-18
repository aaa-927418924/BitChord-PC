import { ChevronDown, ChevronRight, Laptop, Loader2, Monitor, Plus, Server, Smartphone, Wifi } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { normalizeRelayUrl, type ConnectAddon, type ConnectDevice, type RelayState } from '@bitchord/shared/connect';
import { ensureAddonsLoaded, useAddons } from '@/addons/store';
import { PageHeader } from '@/components/PageHeader';
import { forgetDevice, hasAddon, installAddon, pairWith, rescan, setConnect, setRelay, useConnect } from '@/connect/session';
import { Toggle } from './IntegrationSettings';
import { settingsUi } from './settingsStyles';

/**
 * Settings → Connect to Phone: the desktop half of BitChord Connect. The
 * preferred connection is a Tailscale-reachable relay server; direct LAN
 * discovery remains as an explicit legacy mode.
 */
export default function ConnectSettingsPage() {
  const snapshot = useConnect((s) => s.snapshot);
  const [name, setName] = useState<string | null>(null);
  const [urlDraft, setUrlDraft] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [invite, setInvite] = useState('');
  const [busy, setBusy] = useState(false);
  const [legacyOpen, setLegacyOpen] = useState(false);

  const relay = snapshot?.relay;
  const relayEnabled = relay?.enabled === true;
  const relayMode = snapshot?.mode === 'relay';

  useEffect(() => {
    if (relay?.url !== undefined) setUrlDraft(relay.url ?? '');
  }, [relay?.url]);

  useEffect(() => void ensureAddonsLoaded(), []);
  useAddons((s) => s.sources);

  // Only scan on the LAN when legacy mode is in use.
  useEffect(() => {
    if (relayMode) return;
    void rescan();
    const timer = window.setInterval(() => void rescan(), 5000);
    return () => window.clearInterval(timer);
  }, [relayMode]);

  const saveRelayUrl = async (event?: FormEvent) => {
    event?.preventDefault();
    const normalized = normalizeRelayUrl(urlDraft);
    if (!normalized.ok) {
      setUrlError(normalized.error);
      return;
    }
    setUrlError(null);
    setBusy(true);
    try {
      await setRelay({ url: normalized.base, enabled: true });
      setUrlDraft(normalized.base);
    } finally {
      setBusy(false);
    }
  };

  const registerSetupCode = async () => {
    if (!invite.trim()) return;
    setBusy(true);
    try {
      await setRelay({ invite: invite.trim() });
      setInvite('');
    } finally {
      setBusy(false);
    }
  };

  const removeRelayServer = async () => {
    if (relay?.url && !window.confirm('Remove this relay server? You will need to enter the address and a setup code again to reconnect.')) {
      return;
    }
    setUrlDraft('');
    setUrlError(null);
    await setRelay({ url: null, enabled: false });
  };

  const devices = snapshot?.devices ?? [];
  const paired = devices.filter((d) => d.paired);
  const found = devices.filter((d) => !d.paired);
  const status = relay?.status ?? 'disabled';

  return (
    <div className={settingsUi.centered}>
      <PageHeader title="Connect to Phone" back fallback="/settings" />
      <div className={settingsUi.body}>
        <h2 className={settingsUi.sectionHeaderFirst}>Relay Server</h2>
        <section className={settingsUi.group}>
          <Toggle
            label="Use Relay Server"
            detail="Sync with your iPhone, iPad and other computers through your always-on Tailscale relay."
            icon={<Server size={18} />}
            checked={relayEnabled}
            onChange={(on) => void setRelay({ enabled: on })}
          />
          {relayEnabled && (
            <>
              <form onSubmit={(event) => void saveRelayUrl(event)} className={settingsUi.controlRow}>
                <span className={settingsUi.rowIcon}>
                  <Server size={18} />
                </span>
                <span className={settingsUi.rowText}>
                  <span>Server URL</span>
                  <span className={settingsUi.rowDetail}>Your relay’s Tailscale HTTPS address.</span>
                </span>
                <input
                  className={settingsUi.inputWide}
                  value={urlDraft}
                  placeholder="https://your-server.tailnet.ts.net:47232"
                  aria-label="Relay server URL"
                  spellCheck={false}
                  autoComplete="off"
                  inputMode="url"
                  onChange={(e) => setUrlDraft(e.currentTarget.value)}
                />
                <button type="submit" className={settingsUi.primaryButton} disabled={busy || !urlDraft.trim()}>
                  {busy ? 'Connecting…' : relay?.connected ? 'Reconnect' : 'Connect'}
                </button>
              </form>
              {urlError && <div className="px-4 pb-3 type-footnote text-[var(--color-key,#fa2d48)]">{urlError}</div>}
              <div className={settingsUi.controlRow}>
                <span className={settingsUi.rowIcon}>
                  <span className={`size-2 rounded-full ${relayDotClass(status)}`} />
                </span>
                <span className={settingsUi.rowText}>
                  <span>Status</span>
                  <span className={settingsUi.rowDetail}>{relayStatusText(relay)}</span>
                  {relay?.url && <span className="type-footnote text-tertiary">{relay.url}</span>}
                </span>
                {status === 'connecting' && <Loader2 size={18} className="animate-spin text-secondary" />}
                {relay?.url && (
                  <button className={settingsUi.secondaryButton} onClick={() => void removeRelayServer()}>
                    Remove Server
                  </button>
                )}
              </div>
              {status === 'needsSetup' && (
                <div className={settingsUi.controlRow}>
                  <span className={settingsUi.rowIcon} />
                  <span className={settingsUi.rowText}>
                    <span>Setup Code</span>
                    <span className={settingsUi.rowDetail}>
                      Run <code className="text-primary">bitchord-relay invite</code> on the relay server and enter the one-time code here.
                    </span>
                    {relay?.error && <span className="type-footnote text-secondary">{relay.error}</span>}
                  </span>
                  <input
                    className={settingsUi.inputWide}
                    value={invite}
                    placeholder="ABCD-EFGH"
                    aria-label="Setup code"
                    maxLength={16}
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(e) => setInvite(e.currentTarget.value)}
                    onKeyDown={(e) => e.key === 'Enter' && void registerSetupCode()}
                  />
                  <button
                    type="button"
                    className={settingsUi.primaryButton}
                    disabled={busy || !invite.trim()}
                    onClick={() => void registerSetupCode()}
                  >
                    Register
                  </button>
                </div>
              )}
            </>
          )}
        </section>
        <p className={settingsUi.footer}>
          The relay stores playback state, queues and Replay snapshots; audio still plays on each device. Keep the server on your
          tailnet and use its https:// address.
        </p>

        <h2 className={settingsUi.sectionHeader}>This Computer</h2>
        <section className={settingsUi.group}>
          <div className={settingsUi.controlRow}>
            <span className={settingsUi.rowIcon}>{snapshot?.form === 'desktop' ? <Monitor size={18} /> : <Laptop size={18} />}</span>
            <span className={settingsUi.rowText}>
              <span>Name</span>
              <span className={settingsUi.rowDetail}>What your other devices call this computer.</span>
            </span>
            <input
              className={settingsUi.input}
              value={name ?? snapshot?.name ?? ''}
              maxLength={60}
              onChange={(e) => setName(e.currentTarget.value)}
              onBlur={() => {
                if (name !== null) void setConnect({ name: name.trim() || null });
                setName(null);
              }}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            />
          </div>
          <div className={settingsUi.controlRow}>
            <span className={settingsUi.rowIcon} />
            <span className={settingsUi.rowText}>
              <span>Show As</span>
              <span className={settingsUi.rowDetail}>The icon other devices show for it.</span>
            </span>
            <span className="flex gap-1.5">
              {(['laptop', 'desktop'] as const).map((form) => (
                <button
                  key={form}
                  className={snapshot?.form === form ? settingsUi.primaryButton : settingsUi.secondaryButton}
                  onClick={() => void setConnect({ form })}
                >
                  {form === 'laptop' ? 'Laptop' : 'Desktop'}
                </button>
              ))}
            </span>
          </div>
        </section>

        {relayMode ? (
          <>
            <h2 className={settingsUi.sectionHeader}>Your Devices</h2>
            <section className={settingsUi.group}>
              <RelaySelfRow snapshot={snapshot} />
              {paired.length === 0 && (
                <div className={settingsUi.controlRow}>
                  <span className={settingsUi.rowIcon}>
                    <Smartphone size={18} />
                  </span>
                  <span className={settingsUi.rowText}>
                    <span>No other devices yet</span>
                    <span className={settingsUi.rowDetail}>
                      Enter this relay server’s URL and a setup code in BitChord on your iPhone or iPad.
                    </span>
                  </span>
                </div>
              )}
              {paired.map((device) => (
                <PhoneRow key={device.id} device={device} active={snapshot?.activeId === device.id} />
              ))}
            </section>
            <section className={`${settingsUi.group} mt-4`}>
              <button
                type="button"
                className={`${settingsUi.controlRow} w-full text-start`}
                onClick={() => setLegacyOpen((open) => !open)}
              >
                <span className={settingsUi.rowIcon}>
                  <Wifi size={18} />
                </span>
                <span className={settingsUi.rowText}>
                  <span>Local Network (Legacy)</span>
                  <span className={settingsUi.rowDetail}>Direct Wi-Fi pairing while BitChord for PC is open.</span>
                </span>
                {legacyOpen ? <ChevronDown size={18} className="text-tertiary" /> : <ChevronRight size={18} className="text-tertiary" />}
              </button>
              {legacyOpen && (
                <div className="px-4 pb-4 type-callout text-secondary">
                  Turn off <b className="text-primary">Use Relay Server</b> above to return to direct Wi-Fi pairing. Existing LAN
                  pairings and keys are kept.
                </div>
              )}
            </section>
            <p className={settingsUi.footer}>
              Replay listening stats and favorite stars sync through the relay. Each device’s Replay snapshot is stored separately
              and combined on this device.
            </p>
          </>
        ) : (
          <LegacyNetworkPanel
            snapshot={snapshot}
            paired={paired}
            found={found}
            onEnable={(on) => void setConnect({ enabled: on })}
          />
        )}
      </div>
    </div>
  );
}

function RelaySelfRow({ snapshot }: { snapshot: ReturnType<typeof useConnect.getState>['snapshot'] }) {
  if (!snapshot) return null;
  const active = snapshot.activeId === snapshot.id;
  const relayConnected = snapshot.relay?.connected === true;
  const subtitle = !relayConnected
    ? 'Connecting to relay…'
    : active
      ? 'Active device'
      : 'Online through relay';
  return (
    <div className={settingsUi.controlRow}>
      <span className={settingsUi.rowIcon}>
        {snapshot.form === 'desktop' ? <Monitor size={18} /> : <Laptop size={18} />}
      </span>
      <span className={settingsUi.rowText}>
        <span>
          {snapshot.name} <span className="type-footnote text-tertiary">· This computer</span>
        </span>
        <span className={settingsUi.rowDetail}>{subtitle}</span>
      </span>
      <span className={`size-2 rounded-full ${relayConnected ? 'bg-green' : 'bg-tertiary'}`} />
    </div>
  );
}

function LegacyNetworkPanel({
  snapshot,
  paired,
  found,
  onEnable,
}: {
  snapshot: ReturnType<typeof useConnect.getState>['snapshot'];
  paired: ConnectDevice[];
  found: ConnectDevice[];
  onEnable: (on: boolean) => void;
}) {
  return (
    <>
      <h2 className={settingsUi.sectionHeader}>Local Network (Legacy)</h2>
      <section className={settingsUi.group}>
        <Toggle
          label="Find Phones on This Network"
          detail="Play on BitChord for Android, iPhone or iPad over the same Wi-Fi or Ethernet, a phone's hotspot, or USB tethering. Only phones you pair can be controlled."
          icon={<Wifi size={18} />}
          checked={snapshot?.enabled ?? true}
          onChange={onEnable}
        />
        <div className={settingsUi.controlRow}>
          <span className={settingsUi.rowIcon}>
            <Wifi size={18} />
          </span>
          <span className={settingsUi.rowText}>
            <span>Find Phones</span>
            <span className={settingsUi.rowDetail}>Scanning every few seconds while this page is open.</span>
          </span>
          <button className={settingsUi.secondaryButton} onClick={() => void rescan()}>
            Rescan
          </button>
        </div>
      </section>

      <h2 className={settingsUi.sectionHeader}>Your Phones</h2>
      <section className={settingsUi.group}>
        {paired.length === 0 && (
          <div className={settingsUi.controlRow}>
            <span className={settingsUi.rowIcon}>
              <Smartphone size={18} />
            </span>
            <span className={settingsUi.rowText}>
              <span>No phones paired yet</span>
              <span className={settingsUi.rowDetail}>Open BitChord on your phone on this network, then pair it below.</span>
            </span>
          </div>
        )}
        {paired.map((d) => (
          <PhoneRow key={d.id} device={d} active={false} />
        ))}
      </section>

      {found.length > 0 && (
        <>
          <h2 className={settingsUi.sectionHeader}>Phones on This Network</h2>
          <section className={settingsUi.group}>
            {found.map((d) => (
              <div key={d.id} className={settingsUi.controlRow}>
                <span className={settingsUi.rowIcon}>
                  <Smartphone size={18} />
                </span>
                <span className={settingsUi.rowText}>
                  <span>{d.name}</span>
                  {snapshot?.pairing?.deviceId === d.id && snapshot.pairing.code ? (
                    <span className={settingsUi.rowDetail}>
                      Code <b className="font-mono text-primary">{snapshot.pairing.code}</b> — accept it on the phone
                    </span>
                  ) : (
                    <span className={settingsUi.rowDetail}>
                      {d.platform === 'ios' ? 'BitChord for iPhone/iPad' : 'BitChord for Android'}
                    </span>
                  )}
                </span>
                <button className={settingsUi.primaryButton} onClick={() => void pairWith(d.id)}>
                  Pair
                </button>
              </div>
            ))}
          </section>
        </>
      )}
      <p className={settingsUi.footer}>
        A paired phone reconnects by itself, after a restart or a new IP address. Replay listening stats and favorite stars are
        shared with paired phones on this network.
      </p>
    </>
  );
}

function relayDotClass(status: RelayState['status']): string {
  if (status === 'connected') return 'bg-green';
  if (status === 'connecting') return 'bg-yellow-400';
  if (status === 'needsSetup') return 'bg-orange-400';
  if (status === 'error') return 'bg-[var(--color-key,#fa2d48)]';
  return 'bg-tertiary';
}

function relayStatusText(relay: RelayState | undefined): string {
  switch (relay?.status) {
    case 'connected':
      return 'Connected via Tailscale';
    case 'connecting':
      return 'Connecting…';
    case 'needsSetup':
      return relay.error && relay.error !== 'Enter the setup code shown on the relay server.'
        ? relay.error
        : 'Setup code required';
    case 'error':
      return relay.error ?? 'Can’t reach the relay server. Check Tailscale and the server address.';
    case 'notConfigured':
      return 'Enter your relay server address.';
    default:
      return 'Off — using local network mode below.';
  }
}

function PhoneRow({ device, active }: { device: ConnectDevice; active: boolean }) {
  const addons = device.addons ?? [];
  return (
    <div className="border-b border-white/8 last:border-b-0">
      <div className={settingsUi.controlRow}>
        <span className={settingsUi.rowIcon}>
          <Smartphone size={18} />
        </span>
        <span className={settingsUi.rowText}>
          <span>{device.name}</span>
          <span className={settingsUi.rowDetail}>
            {!device.connected
              ? 'Offline'
              : active
                ? device.state?.track
                  ? `Playing ${device.state.track.title}`
                  : 'Active device'
                : device.state?.active && device.state.track
                  ? `Playing ${device.state.track.title}`
                  : 'Online'}
          </span>
        </span>
        <button
          className={settingsUi.secondaryButton}
          onClick={() => {
            if (
              device.paired &&
              !window.confirm(`Forget ${device.name}? It will need a new setup code to reconnect to this relay.`)
            ) {
              return;
            }
            void forgetDevice(device.id);
          }}
        >
          Forget
        </button>
      </div>
      {addons.length > 0 && (
        <div className="px-4 pb-3">
          <div className="mb-1 type-footnote text-secondary">Addons on {device.name}</div>
          {addons.map((addon) => (
            <AddonRow key={addon.url} addon={addon} />
          ))}
        </div>
      )}
    </div>
  );
}

function AddonRow({ addon }: { addon: ConnectAddon }) {
  const here = hasAddon(addon.url);
  const phoneOnly = addon.kind === 'module';
  return (
    <div className="flex items-center gap-2 py-1">
      <span className="min-w-0 flex-1 truncate type-callout text-primary">{addon.name}</span>
      {phoneOnly ? (
        <span className="type-footnote text-tertiary">Phone only</span>
      ) : here ? (
        <span className="type-footnote text-secondary">Added</span>
      ) : (
        <button className={settingsUi.inlineButton} onClick={() => void installAddon(addon)}>
          <Plus size={12} className="inline" /> Add
        </button>
      )}
    </div>
  );
}
