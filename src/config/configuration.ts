function isProd() {
  return (process.env.NODE_ENV ?? 'development') === 'production';
}

export default () => ({
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 5000),
  databaseUrl: process.env.DATABASE_URL,
  redisUrl: process.env.REDIS_URL,
  operatorId: Number(process.env.OPERATOR_ID ?? 0),
  sharedKey: process.env.SHARED_KEY ?? '',
  rgsIpWhitelist: (process.env.RGS_IP_WHITELIST ?? '')
    .split(',')
    .map((ip) => ip.trim())
    .filter(Boolean),
  frontendUrl: process.env.FRONTEND_URL ?? 'http://localhost:3003',
  jwtSecret: process.env.JWT_SECRET ?? 'dev_jwt_secret_change_me',
  /** Short-lived access JWT (minutes). Refresh token carries the long session. */
  jwtAccessMinutes: Number(process.env.JWT_ACCESS_MINUTES ?? 15),
  /** Opaque refresh token lifetime (days). */
  jwtRefreshDays: Number(process.env.JWT_REFRESH_DAYS ?? 7),
  /** @deprecated use jwtAccessMinutes + jwtRefreshDays */
  jwtExpiresHours: Number(process.env.JWT_EXPIRES_HOURS ?? 168),
  rgsLaunchBaseUrl:
    process.env.RGS_LAUNCH_BASE_URL ??
    'https://games.bcrgslaunchgame.com/authorization.php',
  cmsGamesUrl:
    process.env.CMS_GAMES_URL ??
    'https://www.cmsbetconstruct.com/casino/getGames',
  cmsOptionsUrl:
    process.env.CMS_OPTIONS_URL ??
    'https://www.cmsbetconstruct.com/casino/getOptions',
  gamesCacheTtlSec: Number(process.env.GAMES_CACHE_TTL_SEC ?? 300),
  adminUsername: process.env.ADMIN_USERNAME ?? 'admin',
  adminPassword: process.env.ADMIN_PASSWORD ?? 'admin123456',
  adminDisplayName: process.env.ADMIN_DISPLAY_NAME ?? 'Super Admin',
  /** MMK per 1 USD — used to seed platform_settings if missing */
  mmkPerUsd: process.env.MMK_PER_USD ?? '4500',
  /** Seed for Register → Telegram link (admin can override in DB) */
  telegramRegisterUrl: process.env.TELEGRAM_REGISTER_URL ?? '',
  /**
   * Currency sent to BetConstruct game client (Authenticate.Currency).
   * MMK = show MMK in-game; wallet DB stays USD and we FX at the RGS boundary.
   */
  rgsDisplayCurrency: (process.env.RGS_DISPLAY_CURRENCY ?? 'MMK').toUpperCase(),
  /** Public API base for local media URLs (no trailing slash) */
  publicApiUrl: (process.env.PUBLIC_API_URL ?? '').replace(/\/$/, ''),
  s3: {
    bucket: process.env.S3_BUCKET ?? '',
    region: process.env.S3_REGION ?? 'ap-southeast-1',
    accessKeyId: process.env.S3_ACCESS_KEY_ID ?? '',
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? '',
    /** Optional custom endpoint (Cloudflare R2 / MinIO) */
    endpoint: process.env.S3_ENDPOINT ?? '',
    /** Public CDN / bucket URL prefix for uploaded objects */
    publicBaseUrl: (process.env.S3_PUBLIC_BASE_URL ?? '').replace(/\/$/, ''),
  },
  isProd: isProd(),
});
