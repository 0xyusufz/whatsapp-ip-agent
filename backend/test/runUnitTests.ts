import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { getClassifiedTestFiles, resolveTestFile } from './testSuites';

const testDirectory = __dirname;
const tsxBinary = path.resolve(__dirname, '../node_modules/.bin/tsx');
const testFiles = getClassifiedTestFiles(testDirectory).unit;
const childEnvironment: NodeJS.ProcessEnv = {
  ...process.env,
  NODE_ENV: 'test',
  UNIT_TESTS_NO_DATABASE: 'true',
  UNIT_TESTS_NO_DATABASE_TOKEN: randomBytes(32).toString('hex'),
  DATABASE_URL: '',
  TEST_DATABASE_URL: '',
  TEST_DATABASE_TARGET_ENVIRONMENT: 'test',
  TEST_DATABASE_ALLOWED_HOSTS: '',
  TEST_DATABASE_ALLOWED_PORT: '',
  TEST_DATABASE_ALLOWED_USER: '',
  TEST_DATABASE_AUTHORIZED: 'false',
  TEST_DATABASE_RESET_AUTHORIZED: 'false',
  ADMIN_USERNAME: 'unit-test-admin',
  ADMIN_PASSWORD_HASH: 'unit-test-placeholder-hash',
  JWT_SECRET: 'unit-test-only-signing-secret'
};
let allPassed = true;

for (const testFile of testFiles) {
  console.log(`Running unit test file: ${testFile}`);
  const result = spawnSync(tsxBinary, [
    '--test',
    '--test-concurrency=1',
    resolveTestFile(testDirectory, testFile)
  ], {
    cwd: path.resolve(__dirname, '..'),
    env: childEnvironment,
    stdio: 'inherit'
  });

  if (result.error) {
    console.error(`Failed to start unit test file ${testFile}: ${result.error.message}`);
    process.exitCode = 1;
    allPassed = false;
    break;
  }
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    allPassed = false;
    break;
  }
}

if (allPassed) {
  console.log(
    `Unit suite completed (${testFiles.length} files). ` +
    'Database-backed integration tests were not run; use test:integration with an authorized isolated test database.'
  );
}
