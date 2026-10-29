import dotenv from 'dotenv';
import { isIP } from 'node:net';

dotenv.config();

export type WhatsappProvider = 'meta' | 'evolution';

export function parseWhatsappProvider(value: string | undefined): WhatsappProvider {
  const provider = value || 'meta';
  if (provider !== 'meta' && provider !== 'evolution') {
    throw new Error('WHATSAPP_PROVIDER must be either "meta" or "evolution"');
  }
  return provider;
}

export function parseAdminSessionTtlSeconds(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return 10 * 60 * 60;
  const ttl = Number(value);
  if (!Number.isSafeInteger(ttl) || ttl <= 0) {
    throw new Error('ADMIN_SESSION_TTL_SECONDS must be a positive integer');
  }
  return ttl;
}

export function parseTrustedProxyIp(value: string | undefined): string | undefined {
  const ip = value?.trim();
  if (!ip) return undefined;
  if (isIP(ip) === 0) {
    throw new Error('TRUSTED_PROXY_IP must be a single IPv4 or IPv6 address');
  }
  return ip;
}

export const env = {
  PORT: parseInt(process.env.PORT || '3000', 10),
  HOST: process.env.HOST || '0.0.0.0',
  TRUSTED_PROXY_IP: parseTrustedProxyIp(process.env.TRUSTED_PROXY_IP),
  DATABASE_URL: process.env.DATABASE_URL as string,
  AI_PROVIDER: process.env.AI_PROVIDER || 'gemini',
  AI_API_KEY: process.env.AI_API_KEY,
  AI_MODEL: process.env.AI_MODEL,
  AI_CONFIDENCE_THRESHOLD: parseFloat(process.env.AI_CONFIDENCE_THRESHOLD || '0.80'),
  AI_TIMEOUT_MS: parseInt(process.env.AI_TIMEOUT_MS || '5000', 10),
  N8N_WEBHOOK_URL: process.env.N8N_WEBHOOK_URL,
  N8N_WEBHOOK_SECRET: process.env.N8N_WEBHOOK_SECRET,
  N8N_TIMEOUT_MS: parseInt(process.env.N8N_TIMEOUT_MS || '5000', 10),
  APP_REDIS_URL: process.env.APP_REDIS_URL ?? (process.env.NODE_ENV === 'test' ? undefined : 'redis://app-redis:6379/1'),

  // Phase 7: Admin Dashboard
  ADMIN_USERNAME: process.env.ADMIN_USERNAME as string,
  ADMIN_PASSWORD_HASH: process.env.ADMIN_PASSWORD_HASH as string,
  JWT_SECRET: process.env.JWT_SECRET as string,
  CORS_ORIGIN: process.env.CORS_ORIGIN || 'http://localhost:3000',
  ADMIN_SESSION_TTL_SECONDS: parseAdminSessionTtlSeconds(process.env.ADMIN_SESSION_TTL_SECONDS),

  // Phase 9: WhatsApp Integration (Optional)
  WHATSAPP_PROVIDER: parseWhatsappProvider(process.env.WHATSAPP_PROVIDER),
  WHATSAPP_PHONE_NUMBER_ID: process.env.WHATSAPP_PHONE_NUMBER_ID,
  WHATSAPP_ACCESS_TOKEN: process.env.WHATSAPP_ACCESS_TOKEN,
  WHATSAPP_VERIFY_TOKEN: process.env.WHATSAPP_VERIFY_TOKEN,
  META_APP_SECRET: process.env.META_APP_SECRET,
  WHATSAPP_GRAPH_API_VERSION: process.env.WHATSAPP_GRAPH_API_VERSION || 'v22.0',
  WHATSAPP_REPLY_UNSUPPORTED: process.env.WHATSAPP_REPLY_UNSUPPORTED || 'Thank you for your message! This service only accepts text replies.\nPlease type your response to continue.',
  EVOLUTION_API_URL: process.env.EVOLUTION_API_URL,
  EVOLUTION_API_KEY: process.env.EVOLUTION_API_KEY,
  EVOLUTION_INSTANCE: process.env.EVOLUTION_INSTANCE,
  EVOLUTION_WEBHOOK_SECRET: process.env.EVOLUTION_WEBHOOK_SECRET,
};

function hasValue(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isWhatsappProviderConfigured(provider: WhatsappProvider): boolean {
  if (provider === 'meta') {
    return !!(
      hasValue(env.WHATSAPP_PHONE_NUMBER_ID) &&
      hasValue(env.WHATSAPP_ACCESS_TOKEN) &&
      hasValue(env.WHATSAPP_VERIFY_TOKEN) &&
      hasValue(env.META_APP_SECRET)
    );
  }

  return !!(
    hasValue(env.EVOLUTION_API_URL) &&
    hasValue(env.EVOLUTION_API_KEY) &&
    hasValue(env.EVOLUTION_INSTANCE) &&
    hasValue(env.EVOLUTION_WEBHOOK_SECRET)
  );
}

export function validateProductionWhatsappConfig(provider: WhatsappProvider = env.WHATSAPP_PROVIDER): void {
  if (process.env.NODE_ENV !== 'production' || provider !== 'evolution') {
    return;
  }

  if (!hasValue(env.EVOLUTION_API_KEY)) {
    throw new Error('EVOLUTION_API_KEY is required when WHATSAPP_PROVIDER=evolution in production');
  }
  if (!hasValue(env.EVOLUTION_INSTANCE)) {
    throw new Error('EVOLUTION_INSTANCE is required when WHATSAPP_PROVIDER=evolution in production');
  }
}

// Phase 9 helper for checking if the active WhatsApp provider is configured
export const isWhatsappConfigured = () => isWhatsappProviderConfigured(env.WHATSAPP_PROVIDER);

// Validate required admin variables
if (!env.ADMIN_USERNAME) throw new Error('ADMIN_USERNAME is required');
if (!env.ADMIN_PASSWORD_HASH) throw new Error('ADMIN_PASSWORD_HASH is required');
if (!env.JWT_SECRET) throw new Error('JWT_SECRET is required');
validateProductionWhatsappConfig();
