const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

function normalizedEndpoint(url: URL): { host: string; port: number } {
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const host = LOOPBACK_HOSTS.has(hostname) ? 'loopback' : hostname;
  const defaultPort = url.protocol === 'rediss:' ? 6380 : 6379;
  return { host, port: Number(url.port || defaultPort) };
}

export function parseDedicatedTestUrl(
  value: string | undefined,
  appRedisUrl: string | undefined
): URL {
  if (!value) {
    throw new Error('AI_QUOTA_TEST_REDIS_URL is required; no Redis connection was attempted.');
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('AI_QUOTA_TEST_REDIS_URL must be a valid loopback Redis URL; no Redis connection was attempted.');
  }

  const database = url.pathname;
  if (
    url.protocol !== 'redis:' ||
    !LOOPBACK_HOSTS.has(url.hostname.toLowerCase().replace(/^\[|\]$/g, '')) ||
    !url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    database !== '/15'
  ) {
    throw new Error(
      'AI_QUOTA_TEST_REDIS_URL must use redis://localhost-or-loopback:port/15 without credentials or query parameters; no Redis connection was attempted.'
    );
  }

  if (appRedisUrl) {
    let appUrl: URL;
    try {
      appUrl = new URL(appRedisUrl);
    } catch {
      throw new Error('APP_REDIS_URL is invalid; the Redis test endpoint cannot be verified safely.');
    }
    if (
      (appUrl.protocol !== 'redis:' && appUrl.protocol !== 'rediss:') ||
      !appUrl.hostname
    ) {
      throw new Error('APP_REDIS_URL is invalid; the Redis test endpoint cannot be verified safely.');
    }

    const testEndpoint = normalizedEndpoint(url);
    const appEndpoint = normalizedEndpoint(appUrl);
    if (appEndpoint.host === testEndpoint.host && appEndpoint.port === testEndpoint.port) {
      throw new Error(
        'AI_QUOTA_TEST_REDIS_URL must use a different Redis endpoint from APP_REDIS_URL; no Redis connection was attempted.'
      );
    }
  }

  return url;
}
