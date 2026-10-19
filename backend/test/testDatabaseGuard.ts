import {
  applyTestDatabaseConfig,
  readTestDatabaseEnvironment,
  validateTestDatabaseConfig
} from './testDatabaseConfig';

if (process.env.UNIT_TESTS_NO_DATABASE === 'true') {
  if (!/^[a-f0-9]{64}$/.test(process.env.UNIT_TESTS_NO_DATABASE_TOKEN ?? '')) {
    throw new Error('Refusing unit-test no-database mode without runner authorization');
  }
  process.env.DATABASE_URL = '';
  process.env.TEST_DATABASE_URL = '';
  process.env.TEST_DATABASE_AUTHORIZED = 'false';
  process.env.TEST_DATABASE_RESET_AUTHORIZED = 'false';
} else {
  const testEnvironment = readTestDatabaseEnvironment();
  const config = validateTestDatabaseConfig(testEnvironment);

  Object.assign(process.env, testEnvironment);
  applyTestDatabaseConfig(process.env, config);
}
