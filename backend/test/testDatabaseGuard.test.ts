import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const backendDirectory = path.resolve(__dirname, '..');
const guardProbe = `
  require('./test/testDatabaseGuard');
  console.log(process.env.DATABASE_URL === '' && process.env.TEST_DATABASE_URL === ''
    ? 'no-database-mode'
    : 'database-url-present');
`;

test('rejects no-database bypass when a test is invoked without runner authorization', () => {
  const result = spawnSync(process.execPath, ['--import', 'tsx', '-e', guardProbe], {
    cwd: backendDirectory,
    encoding: 'utf8',
    env: {
      ...process.env,
      UNIT_TESTS_NO_DATABASE: 'true',
      UNIT_TESTS_NO_DATABASE_TOKEN: ''
    }
  });

  assert.notStrictEqual(result.status, 0);
  assert.match(result.stderr, /without runner authorization/);
  assert.doesNotMatch(result.stdout, /no-database-mode/);
});

test('activates no-database mode with runner authorization', () => {
  const result = spawnSync(process.execPath, ['--import', 'tsx', '-e', guardProbe], {
    cwd: backendDirectory,
    encoding: 'utf8',
    env: {
      ...process.env,
      UNIT_TESTS_NO_DATABASE: 'true',
      UNIT_TESTS_NO_DATABASE_TOKEN: 'a'.repeat(64),
      DATABASE_URL: 'postgresql://must-not-be-used@127.0.0.1:5544/whatsapp_agent_test',
      TEST_DATABASE_URL: 'postgresql://must-not-be-used@127.0.0.1:5544/whatsapp_agent_test'
    }
  });

  assert.strictEqual(result.status, 0, result.stderr);
  assert.match(result.stdout, /no-database-mode/);
});
