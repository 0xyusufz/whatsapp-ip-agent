import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  applyTestDatabaseConfig,
  readTestDatabaseEnvironment,
  validateTestDatabaseConfig
} from './testDatabaseConfig';
import { getClassifiedTestFiles, resolveTestFile } from './testSuites';

const testDirectory = __dirname;
const tsxBinary = path.resolve(__dirname, '../node_modules/.bin/tsx');
const resetUtility = path.resolve(testDirectory, 'resetTestDatabase.ts');
const testFiles = getClassifiedTestFiles(testDirectory).integration
  .map(file => resolveTestFile(testDirectory, file));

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
let databaseReady = false;
let completedTestFiles = 0;
let childEnvironment: NodeJS.ProcessEnv | undefined;

try {
  const testEnvironment = readTestDatabaseEnvironment();
  const testDatabaseConfig = validateTestDatabaseConfig(testEnvironment, true);
  childEnvironment = {
    ...testEnvironment,
    ...process.env,
    UNIT_TESTS_NO_DATABASE: 'false',
    UNIT_TESTS_NO_DATABASE_TOKEN: ''
  };
  applyTestDatabaseConfig(childEnvironment, testDatabaseConfig);
} catch (error) {
  const message = error instanceof Error
    ? error.message
    : 'Test database configuration is invalid.';
  console.error(`Database-backed integration tests were not run. ${message}`);
  exitCode = 1;
}

if (childEnvironment) {
  try {
    for (const testFile of testFiles) {
      const resetStatus = run(tsxBinary, [resetUtility]);
      if (resetStatus !== 0) {
        console.error(
          `Integration suite stopped before ${path.basename(testFile)}; ` +
          `${completedTestFiles} file(s) completed, and remaining integration tests were not run.`
        );
        exitCode = resetStatus;
        break;
      }
      databaseReady = true;

      const testStatus = run(tsxBinary, [
        '--test',
        '--test-concurrency=1',
        testFile
      ]);
      if (testStatus !== 0) {
        exitCode = testStatus;
        break;
      }
      completedTestFiles += 1;
    }
  } catch {
    console.error('Integration test runner failed unexpectedly.');
    if (exitCode === 0) {
      exitCode = 1;
    }
  } finally {
    if (databaseReady) {
      try {
        const cleanupStatus = run(tsxBinary, [resetUtility]);
        if (cleanupStatus !== 0) {
          console.error('Final cleanup of the authorized test database failed.');
          if (exitCode === 0) {
            exitCode = cleanupStatus;
          }
        }
      } catch {
        console.error('Final cleanup of the authorized test database failed unexpectedly.');
        if (exitCode === 0) {
          exitCode = 1;
        }
      }
    }
  }
}

if (exitCode === 0) {
  console.log(`Database-backed integration suite passed (${completedTestFiles} files).`);
}

process.exitCode = exitCode;
