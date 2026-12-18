import { homedir } from 'node:os';
import { join } from 'node:path';
import { RelayServer } from './server.js';
import { RelayStore } from './store.js';

const DEFAULT_PORT = 47233;
const DEFAULT_HOST = '127.0.0.1';

function defaultDbPath(): string {
  return join(homedir(), '.local', 'share', 'bitchord-relay', 'relay.sqlite');
}

interface Flags {
  command: string;
  port: number;
  host: string;
  db: string;
  minutes: number;
  positional: string[];
}

function parseFlags(argv: string[]): Flags {
  const commands = new Set(['serve', 'invite', 'devices', 'revoke', 'purge-device']);
  const flags: Flags = {
    command: 'serve',
    port: Number(process.env.BITCHORD_RELAY_PORT) || DEFAULT_PORT,
    host: process.env.BITCHORD_RELAY_HOST || DEFAULT_HOST,
    db: process.env.BITCHORD_RELAY_DB || defaultDbPath(),
    minutes: 15,
    positional: [],
  };
  let i = 0;
  if (argv[0] && commands.has(argv[0])) {
    flags.command = argv[0];
    i = 1;
  }
  for (; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--port' && argv[i + 1]) {
      flags.port = Number(argv[++i]);
    } else if (arg === '--host' && argv[i + 1]) {
      flags.host = argv[++i]!;
    } else if (arg === '--db' && argv[i + 1]) {
      flags.db = argv[++i]!;
    } else if ((arg === '--minutes' || arg === '--ttl') && argv[i + 1]) {
      flags.minutes = Number(argv[++i]);
    } else if (arg === '--help' || arg === '-h') {
      flags.command = 'help';
    } else if (!arg.startsWith('-')) {
      flags.positional.push(arg);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  if (!Number.isInteger(flags.port) || flags.port <= 0 || flags.port > 65535) {
    throw new Error('Invalid port.');
  }
  if (!Number.isFinite(flags.minutes) || flags.minutes <= 0) {
    throw new Error('Invalid minutes.');
  }
  return flags;
}

function printHelp(): void {
  console.log(`bitchord-relay — BitChord's Tailscale-friendly sync relay

Usage:
  bitchord-relay [serve] [--host 127.0.0.1] [--port 47233] [--db PATH]
  bitchord-relay invite [--minutes 15] [--db PATH]
  bitchord-relay devices [--db PATH]
  bitchord-relay revoke <device-id> [--db PATH]
  bitchord-relay purge-device <device-id> [--db PATH]

Environment:
  BITCHORD_RELAY_HOST  listen address (default ${DEFAULT_HOST})
  BITCHORD_RELAY_PORT  local relay port (default ${DEFAULT_PORT})
  BITCHORD_RELAY_DB    SQLite database path (default ${defaultDbPath()})
`);
}

async function main(): Promise<void> {
  const flags = parseFlags(process.argv.slice(2));
  switch (flags.command) {
    case 'help':
      printHelp();
      return;
    case 'invite': {
      const store = new RelayStore(flags.db);
      try {
        const { code, expiresAt } = store.createInvite(flags.minutes * 60_000);
        console.log(`Relay setup code: ${code}`);
        console.log(`Valid for ${flags.minutes} minutes (until ${new Date(expiresAt).toLocaleString()}).`);
        console.log('Enter this once in BitChord’s Relay Server settings.');
      } finally {
        store.close();
      }
      return;
    }
    case 'devices': {
      const store = new RelayStore(flags.db);
      try {
        const devices = store.listDevices();
        if (devices.length === 0) {
          console.log('No devices enrolled.');
          return;
        }
        for (const device of devices) {
          const seen = device.lastSeen ? new Date(device.lastSeen).toLocaleString() : 'never';
          console.log(`${device.id}\t${device.name}\t${device.platform}/${device.form}\tlast seen ${seen}`);
        }
      } finally {
        store.close();
      }
      return;
    }
    case 'revoke':
    case 'purge-device': {
      const id = flags.positional[0];
      if (!id) throw new Error(`Usage: bitchord-relay ${flags.command} <device-id>`);
      const store = new RelayStore(flags.db);
      try {
        const revoked = store.revokeDevice(id);
        if (!revoked) {
          const existing = store.findDevice(id);
          if (!existing) {
            console.error(`No device with id ${id}.`);
            process.exitCode = 1;
            return;
          }
        }
        if (flags.command === 'purge-device') store.purgeDevice(id);
        console.log(
          flags.command === 'purge-device'
            ? `Purged device ${id} and its relay data.`
            : `Revoked device ${id}. A running relay disconnects it within a few seconds.`,
        );
      } finally {
        store.close();
      }
      return;
    }
    case 'serve':
    default: {
      const server = new RelayServer({
        dbPath: flags.db,
        host: flags.host,
        port: flags.port,
      });
      const port = await server.listen();
      console.log(`Relay database: ${flags.db}`);
      console.log(`Local endpoint: ws://${flags.host}:${port}/connect`);
      let stopping = false;
      const stop = () => {
        if (stopping) return;
        stopping = true;
        void server.close().finally(() => process.exit(0));
      };
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
      await new Promise<void>(() => {});
    }
  }
}

main().catch((error: unknown) => {
  console.error(`bitchord-relay: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
