# BitChord Relay

`bitchord-relay` is BitChord Connect's always-on, Tailscale-friendly hub. It
stores device enrollment, presence, the active playback device, the latest
state/queue and per-device Replay snapshots. Audio never goes through it.

## Ports

| Purpose | Address | Port |
|---|---|---|
| Tailscale HTTPS/WSS URL (entered in the apps) | `tailscale serve --https=47232` | **47232** |
| Relay daemon on loopback | `127.0.0.1` | **47233** |

Both ports are deliberately chosen away from BitChord's legacy LAN port
(`47231`) and the other services on the server. The daemon itself binds only
to `127.0.0.1`; Tailscale Serve publishes it to the tailnet without Funnel or
a firewall port.

Example URL on the server `aaa-fmva45b2b` in tailnet `tail989515.ts.net`:

```text
https://aaa-fmva45b2b.tail989515.ts.net:47232
```

## Build

```sh
pnpm --filter @bitchord/relay typecheck
pnpm --filter @bitchord/relay test
pnpm --filter @bitchord/relay build
```

The CLI entry point is `server/bin/bitchord-relay.mjs` (after building), and
the database defaults to `~/.local/share/bitchord-relay/relay.sqlite`.

## Run with Tailscale Serve + systemd (user service)

```sh
tailscale serve --bg --https=47232 http://127.0.0.1:47233
mkdir -p ~/.config/systemd/user
cp server/systemd/bitchord-relay.service ~/.config/systemd/user/bitchord-relay.service
systemctl --user daemon-reload
systemctl --user enable --now bitchord-relay.service
loginctl enable-linger "$USER"
```

Check it:

```sh
curl -fsS https://<server>.<tailnet>.ts.net:47232/health
systemctl --user status bitchord-relay.service
```

The unit assumes this repository is at `~/BitChord` and `node` is at
`/usr/bin/node`; adjust `ExecStart` if either path differs.

## Enrolling devices

Run on the relay host (works while the daemon is running):

```sh
node ~/BitChord/server/bin/bitchord-relay.mjs invite --minutes 15
```

Enter the printed one-time code together with the relay URL in:

- iPhone/iPad: **Settings → Connect to Computer → Relay Server**
- PC: **Settings → Connect to Phone → Relay Server**

After enrollment the server issues a per-device token; subsequent connections
only need the saved URL + token. The token is stored in Keychain on Apple
devices and in the desktop app's encrypted Connect file.

List or revoke devices:

```sh
node ~/BitChord/server/bin/bitchord-relay.mjs devices
node ~/BitChord/server/bin/bitchord-relay.mjs revoke <device-id>
node ~/BitChord/server/bin/bitchord-relay.mjs purge-device <device-id>
```

`revoke` removes access and disconnects the device within a few seconds;
`purge-device` also deletes its stored Replay snapshot.

## Notes

- The relay listens on `/connect` (WebSocket) and `/health` (HTTP, loopback).
- Only Tailscale Serve publishes it to the tailnet; do not expose it with
  Funnel or a public port-forward.
- Legacy direct LAN Connect stays available in the apps as "Local Network
  (Legacy)" when no relay server is configured.
- Each device keeps its own Replay bucket; the relay stores latest snapshots
  keyed by device id and never merges totals.
