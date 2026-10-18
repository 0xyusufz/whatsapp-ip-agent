import {
  applyTestDatabaseConfig,
  readTestDatabaseEnvironment,
  validateTestDatabaseConfig
} from './testDatabaseConfig';

const testEnvironment = readTestDatabaseEnvironment();
const config = validateTestDatabaseConfig(testEnvironment);

Object.assign(process.env, testEnvironment);
applyTestDatabaseConfig(process.env, config);
