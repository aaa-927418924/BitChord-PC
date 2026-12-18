import { chmodSync } from 'node:fs';
import { build } from 'esbuild';

await build({
  entryPoints: ['src/cli.ts'],
  outfile: 'out/relay.mjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  external: ['ws'],
  banner: { js: '#!/usr/bin/env node' },
  logLevel: 'info',
});

chmodSync('out/relay.mjs', 0o755);
