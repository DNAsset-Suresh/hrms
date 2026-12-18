/**
 * Central, validated configuration. Values come only from process.env (loaded
 * from an untracked .env locally, or from Vercel project settings). Nothing here
 * is exposed to the browser bundle.
 */
export type AppEnv = {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  appOrigin: string;
  appUrl: string;
  databaseUrl: string;
  dbPoolMax: number;
  dbSsl: boolean;
  dbSslRejectUnauthorized: boolean;
  sessionSecret: string;
  sessionTtlHours: number;
  isProd: boolean;
  allowDevSeed: boolean;
  adminBootstrap?: {
    email?: string;
    password?: string;
  };
  storage: null | {
    bucket: string;
    region: string;
    endpoint?: string;
    accessKeyId: string;
    secretAccessKey: string;
    forcePathStyle: boolean;
  };
  anthropic: null | { apiKey: string; model: string };
  gemini: null | { apiKey: string; model: string };
  email: {
    provider: string;
    smtp: {
      host: string;
      port: number;
      secure: boolean;
      user: string;
      pass: string;
      from: string;
    };
    isConfigured: boolean;
  };
  gps: {
    maxAccuracyMeters: number;
    hardMaxAccuracyMeters: number;
  };
};

const REQUIRED = ['DATABASE_URL', 'SESSION_SECRET'] as const;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

let cached: AppEnv | null = null;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  if (cached && source === process.env) return cached;
  const missing = REQUIRED.filter((k) => !source[k] || !String(source[k]).trim());
  if (missing.length) {
    // Names only: never print values.
    throw new ConfigError(`Missing required configuration: ${missing.join(', ')}. See .env.example and README "Configuration".`);
  }
  const nodeEnv = (source.NODE_ENV === 'production' ? 'production' : source.NODE_ENV === 'test' ? 'test' : 'development') as AppEnv['nodeEnv'];
  const secret = String(source.SESSION_SECRET);
  if (secret.length < 32) throw new ConfigError('SESSION_SECRET must be at least 32 characters long.');
  const s3Keys = ['STORAGE_BUCKET', 'STORAGE_ACCESS_KEY_ID', 'STORAGE_SECRET_ACCESS_KEY'];
  const storage = s3Keys.every((k) => source[k])
    ? {
        bucket: String(source.STORAGE_BUCKET),
        region: source.STORAGE_REGION || 'auto',
        endpoint: source.STORAGE_ENDPOINT || undefined,
        accessKeyId: String(source.STORAGE_ACCESS_KEY_ID),
        secretAccessKey: String(source.STORAGE_SECRET_ACCESS_KEY),
        forcePathStyle: source.STORAGE_FORCE_PATH_STYLE === 'true',
      }
    : null;
  const appUrl = source.APP_URL || source.APP_ORIGIN || (source.VERCEL_PROJECT_PRODUCTION_URL ? `https://${source.VERCEL_PROJECT_PRODUCTION_URL}` : 'http://localhost:5173');
  const env: AppEnv = {
    nodeEnv,
    isProd: nodeEnv === 'production',
    port: Number(source.PORT || 5000),
    appOrigin: appUrl,
    appUrl,
    databaseUrl: String(source.DATABASE_URL).trim(),
    dbPoolMax: Math.max(1, Number(source.DB_POOL_MAX || 10) || 10),
    dbSsl: source.DB_SSL === 'true',
    dbSslRejectUnauthorized: source.DB_SSL_REJECT_UNAUTHORIZED !== 'false',
    sessionSecret: secret,
    sessionTtlHours: Number(source.SESSION_TTL_HOURS || 12),
    allowDevSeed: source.ALLOW_DEV_SEED === 'true' && nodeEnv !== 'production',
    adminBootstrap: {
      email: source.ADMIN_EMAIL ? String(source.ADMIN_EMAIL).trim().toLowerCase() : undefined,
      password: source.ADMIN_BOOTSTRAP_PASSWORD ? String(source.ADMIN_BOOTSTRAP_PASSWORD).trim() : undefined,
    },
    storage,
    anthropic: source.ANTHROPIC_API_KEY ? { apiKey: source.ANTHROPIC_API_KEY, model: source.ANTHROPIC_MODEL || 'claude-opus-5-5' } : null,
    gemini: source.GEMINI_API_KEY ? { apiKey: source.GEMINI_API_KEY.trim(), model: source.GEMINI_MODEL ? source.GEMINI_MODEL.trim() : 'gemini-flash-latest' } : null,
    email: {
      provider: source.MAIL_PROVIDER || 'smtp',
      smtp: {
        host: source.SMTP_HOST || '',
        port: Number(source.SMTP_PORT || 587),
        secure: source.SMTP_SECURE === 'true' || source.SMTP_PORT === '465',
        user: source.SMTP_USER || '',
        pass: source.SMTP_PASS || '',
        from: source.MAIL_FROM || 'DNAsset HRMS <noreply@example.com>',
      },
      isConfigured: Boolean(source.SMTP_HOST && source.SMTP_USER && source.SMTP_PASS),
    },
    gps: {
      maxAccuracyMeters: Math.max(10, Number(source.GPS_MAX_ACCURACY_METERS || 150) || 150),
      hardMaxAccuracyMeters: Math.max(100, Number(source.GPS_HARD_MAX_ACCURACY_METERS || 1000) || 1000),
    },
  };
  if (source === process.env) cached = env;
  return env;
}

export function resetEnvCache() {
  cached = null;
}

function extractDatabaseName(databaseUrl: string): string {
  try {
    const u = new URL(databaseUrl);
    return u.pathname.replace(/^\//, '') || 'postgres';
  } catch {
    return 'postgres';
  }
}

/** Sanitized description for the health endpoint and startup logs. */
export function describeEnv(env: AppEnv) {
  return {
    nodeEnv: env.nodeEnv,
    database: extractDatabaseName(env.databaseUrl),
    storageConfigured: !!env.storage,
    aiConfigured: !!(env.gemini || env.anthropic),
    geminiConfigured: !!env.gemini,
    geminiModel: env.gemini?.model || null,
    emailConfigured: env.email.isConfigured,
  };
}
