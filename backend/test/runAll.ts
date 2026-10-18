import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  applyTestDatabaseConfig,
  readTestDatabaseEnvironment,
  validateTestDatabaseConfig
} from './testDatabaseConfig';

const testDirectory = __dirname;
const tsxBinary = path.resolve(__dirname, '../node_modules/.bin/tsx');
const resetUtility = path.resolve(testDirectory, 'resetTestDatabase.ts');
const testEnvironment = readTestDatabaseEnvironment();
const testDatabaseConfig = validateTestDatabaseConfig(testEnvironment, true);
const childEnvironment = {
  ...testEnvironment,
  ...process.env
};
applyTestDatabaseConfig(childEnvironment, testDatabaseConfig);
const testFiles = fs.readdirSync(testDirectory)
  .filter(file => file.endsWith('.test.ts'))
  .sort()
  .map(file => path.resolve(testDirectory, file));

function run(command: string, args: string[]): number {
  const result = spawnSync(command, args, {
    cwd: path.resolve(__dirname, '..'),
    env: childEnvironment,
    stdio: 'inherit'
  });

  if (result.error) {
    console.error(`Failed to start ${command}: ${result.error.message}`);
    return 1;
  }
  if (result.status !== null) return result.status;
  if (result.signal) {
    console.error(`${command} terminated by ${result.signal}`);
    return 1;
  }
  return 1;
}

let exitCode = 0;

try {
  for (const testFile of testFiles) {
    const resetStatus = run(tsxBinary, [resetUtility]);
    if (resetStatus !== 0) {
      exitCode = resetStatus;
      break;
    }

    const testStatus = run(tsxBinary, [
      '--test',
      '--test-concurrency=1',
      testFile
    ]);
    if (testStatus !== 0) {
      exitCode = testStatus;
      break;
    }
  }
} catch {
  console.error('Test runner failed unexpectedly.');
  if (exitCode === 0) {
    exitCode = 1;
  }
} finally {
  try {
    const cleanupStatus = run(tsxBinary, [resetUtility]);
    if (cleanupStatus !== 0) {
      console.error('Final test database cleanup failed.');
      if (exitCode === 0) {
        exitCode = cleanupStatus;
      }
    }
  } catch {
    console.error('Final test database cleanup failed unexpectedly.');
    if (exitCode === 0) {
      exitCode = 1;
    }
  }
}

process.exitCode = exitCode;
