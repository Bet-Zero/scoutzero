import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

test('native Node boots the emitted Architect world handler with the endpoint disabled', () => {
  // Keep the emitted ESM under the app package so native package resolution
  // finds the same runtime dependencies as the deployed handler.
  const output = mkdtempSync(join(process.cwd(), '.world-boot-'));
  try {
    execFileSync(process.execPath, [
      'node_modules/typescript/bin/tsc', '--noCheck', '--target', 'ES2022',
      '--module', 'ESNext', '--moduleResolution', 'bundler', '--resolveJsonModule',
      '--rootDir', '.', '--outDir', output, 'api/architect/world.ts',
    ]);
    const entry = pathToFileURL(join(output, 'api/architect/world.js')).href;
    const stdout = execFileSync(process.execPath, ['--input-type=module', '--eval', `
      import handler from ${JSON.stringify(entry)};
      const response = { end() { console.log(this.statusCode); } };
      await handler({ method: 'GET', headers: {} }, response);
    `], { encoding: 'utf8', env: { SCOUTZERO_WORLD_HTTP_ENABLED: 'false' } });
    assert.equal(stdout.trim(), '404');
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});
