#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const built = fileURLToPath(new URL('../out/relay.mjs', import.meta.url));
if (!existsSync(built)) {
  console.error('bitchord-relay is not built yet. Run `pnpm --filter @bitchord/relay build` first.');
  process.exit(1);
}
await import(built);
