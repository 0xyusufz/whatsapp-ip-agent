import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import {
  applyTestDatabaseConfig,
  readTestDatabaseEnvironment,
  validateTestDatabaseConfig
} from './testDatabaseConfig';

const validEnvironment = {
  NODE_ENV: 'test',
  TEST_DATABASE_TARGET_ENVIRONMENT: 'test',
  TEST_DATABASE_ALLOWED_PORT: '5544',
  TEST_DATABASE_URL: 'postgresql://test_role:test_secret@127.0.0.1:5544/whatsapp_agent_test',
  TEST_DATABASE_ALLOWED_HOSTS: '127.0.0.1',
  TEST_DATABASE_ALLOWED_USER: 'test_role',
  TEST_DATABASE_AUTHORIZED: 'true',
  TEST_DATABASE_RESET_AUTHORIZED: 'true'
};

test('requires the dedicated test URL and never falls back to an application DATABASE_URL', () => {
  const { TEST_DATABASE_URL: _testUrl, ...withoutTestUrl } = validEnvironment;
  const inheritedApplicationConfig = {
    ...withoutTestUrl,
    DATABASE_URL: 'postgresql://app:secret@prod.internal:5432/whatsapp_agent_test'
  };

  assert.throws(
    () => validateTestDatabaseConfig(inheritedApplicationConfig),
    /TEST_DATABASE_URL is required/
  );
});

test('process environment overrides .env.test safety configuration', () => {
  const environment = readTestDatabaseEnvironment({
    NODE_ENV: 'test',
    TEST_DATABASE_TARGET_ENVIRONMENT: 'test',
    TEST_DATABASE_URL: 'postgresql://process_test_role@process-db.internal:5545/whatsapp_agent_test',
    TEST_DATABASE_ALLOWED_HOSTS: 'process-db.internal',
    TEST_DATABASE_ALLOWED_PORT: '5545',
    TEST_DATABASE_ALLOWED_USER: 'process_test_role',
    TEST_DATABASE_AUTHORIZED: 'true',
    TEST_DATABASE_RESET_AUTHORIZED: 'true'
  });

  assert.strictEqual(environment.NODE_ENV, 'test');
  assert.strictEqual(environment.TEST_DATABASE_TARGET_ENVIRONMENT, 'test');
  assert.strictEqual(environment.TEST_DATABASE_URL, 'postgresql://process_test_role@process-db.internal:5545/whatsapp_agent_test');
  assert.strictEqual(environment.TEST_DATABASE_ALLOWED_HOSTS, 'process-db.internal');
  assert.strictEqual(environment.TEST_DATABASE_ALLOWED_PORT, '5545');
  assert.strictEqual(environment.TEST_DATABASE_ALLOWED_USER, 'process_test_role');
  assert.strictEqual(environment.TEST_DATABASE_AUTHORIZED, 'true');
  assert.strictEqual(environment.TEST_DATABASE_RESET_AUTHORIZED, 'true');
});

test('rejects environment overrides that broaden the pinned test endpoint', () => {
  assert.throws(
    () => validateTestDatabaseConfig({
      ...validEnvironment,
      TEST_DATABASE_URL: 'postgresql://test_role@process-db.internal:5545/whatsapp_agent_test',
      TEST_DATABASE_ALLOWED_HOSTS: 'process-db.internal',
      TEST_DATABASE_ALLOWED_PORT: '5545'
    }, true),
    /TEST_DATABASE_ALLOWED_HOSTS must be 127\.0\.0\.1/
  );
  assert.throws(
    () => validateTestDatabaseConfig({
      ...validEnvironment,
      TEST_DATABASE_URL: 'postgresql://test_role@127.0.0.1:5545/whatsapp_agent_test',
      TEST_DATABASE_ALLOWED_PORT: '5545'
    }, true),
    /TEST_DATABASE_ALLOWED_PORT must be 5544/
  );
});

test('applies validated test database configuration to a child environment', () => {
  const environment: NodeJS.ProcessEnv = {
    DATABASE_URL: 'postgresql://app_role@old-app-db.internal:5432/application'
  };
  const databaseUrl = 'postgresql://process_test_role@process-db.internal:5545/whatsapp_agent_test';

  applyTestDatabaseConfig(environment, {
    databaseUrl,
    allowedHosts: ['process-db.internal'],
    allowedPort: 5545,
    allowedUser: 'process_test_role'
  });

  assert.strictEqual(environment.DATABASE_URL, databaseUrl);
  assert.strictEqual(environment.TEST_DATABASE_URL, databaseUrl);
  assert.strictEqual(environment.TEST_DATABASE_ALLOWED_HOSTS, 'process-db.internal');
  assert.strictEqual(environment.TEST_DATABASE_ALLOWED_PORT, '5545');
  assert.strictEqual(environment.TEST_DATABASE_ALLOWED_USER, 'process_test_role');
  assert.strictEqual(environment.TEST_DATABASE_AUTHORIZED, 'true');
  assert.strictEqual(environment.NODE_ENV, 'test');
  assert.strictEqual(environment.TEST_DATABASE_TARGET_ENVIRONMENT, 'test');
});

test('reader does not use DATABASE_URL when TEST_DATABASE_URL is missing', () => {
  const environment = readTestDatabaseEnvironment({
    NODE_ENV: 'test',
    TEST_DATABASE_TARGET_ENVIRONMENT: 'test',
    TEST_DATABASE_URL: '',
    TEST_DATABASE_ALLOWED_HOSTS: '127.0.0.1',
    TEST_DATABASE_ALLOWED_PORT: '5544',
    TEST_DATABASE_ALLOWED_USER: 'test_role',
    TEST_DATABASE_AUTHORIZED: 'true',
    TEST_DATABASE_RESET_AUTHORIZED: 'true',
    DATABASE_URL: 'postgresql://app_role@prod.internal:5432/whatsapp_agent_test'
  });

  assert.throws(
    () => validateTestDatabaseConfig(environment, true),
    /TEST_DATABASE_URL is required/
  );
});

test('rejects missing test URL and an incorrect database name', () => {
  assert.throws(
    () => validateTestDatabaseConfig({ ...validEnvironment, TEST_DATABASE_URL: undefined }),
    /TEST_DATABASE_URL is required/
  );
  assert.throws(
    () => validateTestDatabaseConfig({
      ...validEnvironment,
      TEST_DATABASE_URL: 'postgresql://test_role:test_secret@127.0.0.1:5544/application'
    }),
    /designated test database/
  );
});

test('requires the pinned local test database host', () => {
  assert.throws(
    () => validateTestDatabaseConfig({ ...validEnvironment, TEST_DATABASE_ALLOWED_HOSTS: undefined }),
    /TEST_DATABASE_ALLOWED_HOSTS must be 127\.0\.0\.1/
  );
  assert.throws(
    () => validateTestDatabaseConfig({ ...validEnvironment, TEST_DATABASE_ALLOWED_HOSTS: '*' }),
    /TEST_DATABASE_ALLOWED_HOSTS must be 127\.0\.0\.1/
  );
  assert.throws(
    () => validateTestDatabaseConfig({
      ...validEnvironment,
      TEST_DATABASE_URL: 'postgresql://test_role:test_secret@other.internal:5432/whatsapp_agent_test'
    }),
    /database host is not explicitly allowed/
  );
});

test('requires the pinned local test database port', () => {
  assert.throws(
    () => validateTestDatabaseConfig({ ...validEnvironment, TEST_DATABASE_ALLOWED_PORT: undefined }),
    /TEST_DATABASE_ALLOWED_PORT must be 5544/
  );
  assert.throws(
    () => validateTestDatabaseConfig({
      ...validEnvironment,
      TEST_DATABASE_URL: `${validEnvironment.TEST_DATABASE_URL.replace(':5544', '')}`
    }),
    /database port is not explicitly allowed/
  );
  assert.throws(
    () => validateTestDatabaseConfig({
      ...validEnvironment,
      TEST_DATABASE_URL: validEnvironment.TEST_DATABASE_URL.replace(':5544/', ':5545/')
    }),
    /database port is not explicitly allowed/
  );
  assert.throws(
    () => validateTestDatabaseConfig({
      ...validEnvironment,
      TEST_DATABASE_ALLOWED_PORT: '65536'
    }),
    /TEST_DATABASE_ALLOWED_PORT must be 5544/
  );
});

test('rejects malformed ports and all PostgreSQL URL query or fragment options', () => {
  const baseUrl = validEnvironment.TEST_DATABASE_URL.replace(':5544/', ':');
  for (const suffix of [
    'not-a-port/whatsapp_agent_test',
    '65536/whatsapp_agent_test',
    '5544/whatsapp_agent_test?schema=public',
    '5544/whatsapp_agent_test?host=other.internal',
    '5544/whatsapp_agent_test?port=5545',
    '5544/whatsapp_agent_test?user=other_role',
    '5544/whatsapp_agent_test#fragment'
  ]) {
    assert.throws(
      () => validateTestDatabaseConfig({
        ...validEnvironment,
        TEST_DATABASE_URL: `${baseUrl}${suffix}`
      })
    );
  }
});

test('rejects empty or ambiguous PostgreSQL URL hosts, paths, and authority syntax', () => {
  const invalidUrls = [
    'postgresql://test_role@:5544/whatsapp_agent_test',
    'postgresql://test_role@127.0.0.1:5544/',
    'postgresql://test_role@127.0.0.1:5544//whatsapp_agent_test',
    'postgresql://test_role@127.0.0.1:5544/application/../whatsapp_agent_test',
    'postgresql://test_role@127.0.0.1:5544/whatsapp_agent_test%2F',
    'postgresql://test_role@127.0.0.1:5544/whatsapp_agent_test%',
    'postgresql://test_role@127.0.0.1\\@other.internal:5544/whatsapp_agent_test',
    'postgresql://test_role@other.internal@127.0.0.1:5544/whatsapp_agent_test',
    'postgresql://test_role@127.0.0.1:05544/whatsapp_agent_test'
  ];

  for (const TEST_DATABASE_URL of invalidUrls) {
    assert.throws(() => validateTestDatabaseConfig({
      ...validEnvironment,
      TEST_DATABASE_URL
    }));
  }
});

test('accepts a decoded test database path and safely escaped credentials', () => {
  const TEST_DATABASE_URL =
    'postgresql://test_role:synthetic%40password@127.0.0.1:5544/%77hatsapp_agent_test';

  assert.doesNotThrow(() => validateTestDatabaseConfig({
    ...validEnvironment,
    TEST_DATABASE_URL
  }));
});

test('requires an explicitly approved test database role', () => {
  assert.throws(
    () => validateTestDatabaseConfig({ ...validEnvironment, TEST_DATABASE_ALLOWED_USER: undefined }),
    /TEST_DATABASE_ALLOWED_USER is required/
  );
  assert.throws(
    () => validateTestDatabaseConfig({
      ...validEnvironment,
      TEST_DATABASE_URL: 'postgresql://application_role:test_secret@127.0.0.1:5544/whatsapp_agent_test'
    }),
    /database user does not match/
  );
});

test('requires test mode and explicit database and reset authorization', () => {
  assert.throws(
    () => validateTestDatabaseConfig({ ...validEnvironment, NODE_ENV: 'production' }),
    /NODE_ENV must be test/
  );
  assert.throws(
    () => validateTestDatabaseConfig({
      ...validEnvironment,
      TEST_DATABASE_TARGET_ENVIRONMENT: undefined
    }),
    /TEST_DATABASE_TARGET_ENVIRONMENT must be test/
  );
  assert.throws(
    () => validateTestDatabaseConfig({ ...validEnvironment, TEST_DATABASE_AUTHORIZED: undefined }),
    /TEST_DATABASE_AUTHORIZED must be true/
  );
  assert.throws(
    () => validateTestDatabaseConfig({ ...validEnvironment, TEST_DATABASE_RESET_AUTHORIZED: undefined }, true),
    /TEST_DATABASE_RESET_AUTHORIZED must be true/
  );
});

test('rejects a production target even when all database URL fields are approved', () => {
  assert.throws(
    () => validateTestDatabaseConfig({
      ...validEnvironment,
      TEST_DATABASE_TARGET_ENVIRONMENT: 'production'
    }, true),
    /TEST_DATABASE_TARGET_ENVIRONMENT must be test/
  );
});

test('accepts a valid explicitly approved test configuration without requiring reset authorization', () => {
  const { TEST_DATABASE_RESET_AUTHORIZED: _resetAuthorization, ...testOnlyEnvironment } = validEnvironment;
  assert.deepStrictEqual(validateTestDatabaseConfig(testOnlyEnvironment), {
    databaseUrl: validEnvironment.TEST_DATABASE_URL,
    allowedHosts: ['127.0.0.1'],
    allowedPort: 5544,
    allowedUser: 'test_role'
  });
});

test('accepts an explicitly authorized reset configuration', () => {
  assert.doesNotThrow(() => validateTestDatabaseConfig(validEnvironment, true));
});

test('a child process rejects a production target before loading Prisma', () => {
  const productionEnvironment = {
    ...validEnvironment,
    TEST_DATABASE_TARGET_ENVIRONMENT: 'production'
  };
  const probe = `
    const Module = require('node:module');
    const originalLoad = Module._load;
    let prismaLoaded = false;
    Module._load = function(request, ...args) {
      if (request === '@prisma/client') {
        prismaLoaded = true;
        throw new Error('Prisma must not load for rejected configuration');
      }
      return originalLoad.call(this, request, ...args);
    };
    const { validateTestDatabaseConfig } = require('./test/testDatabaseConfig.ts');
    try {
      validateTestDatabaseConfig(JSON.parse(process.env.TEST_DATABASE_CONFIG), true);
      require('@prisma/client');
      process.exitCode = 1;
    } catch {
      if (prismaLoaded) process.exitCode = 2;
      else console.log('rejected-before-prisma');
    }
  `;
  const result = spawnSync(process.execPath, ['--import', 'tsx', '-e', probe], {
    cwd: path.resolve(__dirname, '..'),
    encoding: 'utf8',
    env: {
      ...process.env,
      TEST_DATABASE_CONFIG: JSON.stringify(productionEnvironment)
    }
  });

  assert.strictEqual(result.status, 0, result.stderr);
  assert.strictEqual(result.stdout.trim(), 'rejected-before-prisma');
  assert.strictEqual(result.stderr, '');
});

test('configuration errors never include URL credentials', () => {
  const unsafeUrl =
    'postgresql://test_role:synthetic@unapproved.internal:5432/whatsapp_agent_test';
  try {
    validateTestDatabaseConfig({ ...validEnvironment, TEST_DATABASE_URL: unsafeUrl }, true);
    assert.fail('Expected unsafe host to be rejected');
  } catch (error) {
    assert.match((error as Error).message, /database host is not explicitly allowed/);
    assert.ok(!(error as Error).message.includes('synthetic'));
    assert.ok(!(error as Error).message.includes(unsafeUrl));
  }
});
