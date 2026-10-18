import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

const TEST_DATABASE_NAME = 'whatsapp_agent_test';
const TEST_ENV_FILE = path.resolve(__dirname, '../.env.test');

export interface TestDatabaseEnvironment {
  NODE_ENV?: string;
  TEST_DATABASE_TARGET_ENVIRONMENT?: string;
  TEST_DATABASE_URL?: string;
  TEST_DATABASE_ALLOWED_HOSTS?: string;
  TEST_DATABASE_ALLOWED_PORT?: string;
  TEST_DATABASE_ALLOWED_USER?: string;
  TEST_DATABASE_AUTHORIZED?: string;
  TEST_DATABASE_RESET_AUTHORIZED?: string;
}

export interface ValidatedTestDatabaseConfig {
  databaseUrl: string;
  allowedHosts: string[];
  allowedPort: number;
  allowedUser: string;
}

export function validateTestDatabaseConfig(
  environment: TestDatabaseEnvironment,
  requireResetAuthorization = false
): ValidatedTestDatabaseConfig {
  if (environment.NODE_ENV !== 'test') {
    throw new Error('Refusing database test operation: NODE_ENV must be test');
  }
  if (environment.TEST_DATABASE_AUTHORIZED !== 'true') {
    throw new Error('Refusing database test operation: TEST_DATABASE_AUTHORIZED must be true');
  }
  if (environment.TEST_DATABASE_TARGET_ENVIRONMENT !== 'test') {
    throw new Error('Refusing database test operation: TEST_DATABASE_TARGET_ENVIRONMENT must be test');
  }
  if (requireResetAuthorization && environment.TEST_DATABASE_RESET_AUTHORIZED !== 'true') {
    throw new Error('Refusing database reset: TEST_DATABASE_RESET_AUTHORIZED must be true');
  }

  const databaseUrl = environment.TEST_DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error('Refusing database test operation: TEST_DATABASE_URL is required');
  }

  let parsedUrl: URL;
  let databaseName: string;
  let databaseUser: string;
  try {
    if (
      /[\u0000-\u0020\u007f\\]/.test(databaseUrl) ||
      /%(?![0-9a-f]{2})/i.test(databaseUrl)
    ) {
      throw new Error('invalid URL syntax');
    }
    const rawUrl = /^(postgres(?:ql)?):\/\/([^/?#]+)(\/[^?#]*)$/i.exec(databaseUrl);
    if (!rawUrl) {
      throw new Error('invalid URL structure');
    }

    const [, , authority, rawPath] = rawUrl;
    const atIndex = authority.indexOf('@');
    if (atIndex <= 0 || atIndex !== authority.lastIndexOf('@')) {
      throw new Error('invalid URL authority');
    }
    const rawUserInfo = authority.slice(0, atIndex);
    const rawUsername = rawUserInfo.split(':', 1)[0];
    const rawHostPort = authority.slice(atIndex + 1);
    const hostPort = /^(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(?::(\d+))?$/i.exec(rawHostPort);
    if (!rawUsername || !hostPort || rawPath.length < 2 || rawPath.slice(1).includes('/')) {
      throw new Error('invalid URL authority or path');
    }

    parsedUrl = new URL(databaseUrl);
    databaseName = decodeURIComponent(rawPath.slice(1));
    databaseUser = decodeURIComponent(rawUsername);
    if (
      parsedUrl.pathname !== rawPath ||
      decodeURIComponent(parsedUrl.username) !== databaseUser ||
      parsedUrl.hostname.toLowerCase() !== hostPort[1].toLowerCase() ||
      (hostPort[2] !== undefined && parsedUrl.port !== hostPort[2]) ||
      (hostPort[2] === undefined && parsedUrl.port !== '')
    ) {
      throw new Error('URL parser changed validated components');
    }
  } catch {
    throw new Error('Refusing database test operation: TEST_DATABASE_URL is invalid');
  }

  if (parsedUrl.protocol !== 'postgres:' && parsedUrl.protocol !== 'postgresql:') {
    throw new Error('Refusing database test operation: TEST_DATABASE_URL must use PostgreSQL');
  }
  if (parsedUrl.search || parsedUrl.hash || databaseUrl.includes('?') || databaseUrl.includes('#')) {
    throw new Error('Refusing database test operation: TEST_DATABASE_URL query parameters and fragments are not supported');
  }
  if (databaseName !== TEST_DATABASE_NAME) {
    throw new Error('Refusing database test operation: TEST_DATABASE_URL must target the designated test database');
  }

  const rawAllowedHosts = environment.TEST_DATABASE_ALLOWED_HOSTS?.trim();
  if (!rawAllowedHosts) {
    throw new Error('Refusing database test operation: TEST_DATABASE_ALLOWED_HOSTS is required');
  }
  const allowedHosts = rawAllowedHosts.split(',').map(host => host.trim().toLowerCase());
  if (allowedHosts.some(host => !/^(?:\[[0-9a-f:.]+\]|[a-z0-9._-]+)$/i.test(host))) {
    throw new Error('Refusing database test operation: TEST_DATABASE_ALLOWED_HOSTS contains an invalid host');
  }
  if (!allowedHosts.includes(parsedUrl.hostname.toLowerCase())) {
    throw new Error('Refusing database test operation: database host is not explicitly allowed');
  }

  const rawAllowedPort = environment.TEST_DATABASE_ALLOWED_PORT?.trim();
  if (!rawAllowedPort || !/^[1-9]\d{0,4}$/.test(rawAllowedPort)) {
    throw new Error('Refusing database test operation: TEST_DATABASE_ALLOWED_PORT must be an explicit valid port');
  }
  const allowedPort = Number(rawAllowedPort);
  if (allowedPort > 65535) {
    throw new Error('Refusing database test operation: TEST_DATABASE_ALLOWED_PORT must be an explicit valid port');
  }
  if (!parsedUrl.port || Number(parsedUrl.port) !== allowedPort) {
    throw new Error('Refusing database test operation: database port is not explicitly allowed');
  }

  const allowedUser = environment.TEST_DATABASE_ALLOWED_USER?.trim();
  if (!allowedUser) {
    throw new Error('Refusing database test operation: TEST_DATABASE_ALLOWED_USER is required');
  }
  if (!databaseUser || databaseUser !== allowedUser) {
    throw new Error('Refusing database test operation: database user does not match TEST_DATABASE_ALLOWED_USER');
  }

  return { databaseUrl, allowedHosts, allowedPort, allowedUser };
}

export function readTestDatabaseEnvironment(
  processEnvironment: NodeJS.ProcessEnv = process.env
): TestDatabaseEnvironment & Record<string, string> {
  let fileEnvironment: Record<string, string>;
  try {
    fileEnvironment = dotenv.parse(fs.readFileSync(TEST_ENV_FILE));
  } catch {
    fileEnvironment = {};
  }

  const environment = {
    ...fileEnvironment,
    ...processEnvironment
  } as Record<string, string>;
  const explicitTestKeys = [
    'NODE_ENV',
    'TEST_DATABASE_TARGET_ENVIRONMENT',
    'TEST_DATABASE_URL',
    'TEST_DATABASE_ALLOWED_HOSTS',
    'TEST_DATABASE_ALLOWED_PORT',
    'TEST_DATABASE_ALLOWED_USER',
    'TEST_DATABASE_AUTHORIZED',
    'TEST_DATABASE_RESET_AUTHORIZED'
  ] as const;

  for (const key of explicitTestKeys) {
    const value = processEnvironment[key] ?? fileEnvironment[key];
    if (value === undefined) delete environment[key];
    else environment[key] = value;
  }

  return environment as TestDatabaseEnvironment & Record<string, string>;
}

export function applyTestDatabaseConfig(
  environment: NodeJS.ProcessEnv,
  config: ValidatedTestDatabaseConfig
): void {
  environment.NODE_ENV = 'test';
  environment.TEST_DATABASE_TARGET_ENVIRONMENT = 'test';
  environment.DATABASE_URL = config.databaseUrl;
  environment.TEST_DATABASE_URL = config.databaseUrl;
  environment.TEST_DATABASE_ALLOWED_HOSTS = config.allowedHosts.join(',');
  environment.TEST_DATABASE_ALLOWED_PORT = String(config.allowedPort);
  environment.TEST_DATABASE_ALLOWED_USER = config.allowedUser;
  environment.TEST_DATABASE_AUTHORIZED = 'true';
}
