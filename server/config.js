/**
 * Carga y valida la configuración del servidor desde variables de entorno.
 * Soporta `.env` local en Node.js >= 22 mediante `process.loadEnvFile`.
 */

const DEFAULT_MAX_HTTP_BODY_BYTES = 2_300_000; // > 2 MiB para documento UML + metadatos
const DEFAULT_SESSION_TTL_HOURS = 168; // 7 días

/**
 * Carga el archivo `.env` si existe, sin sobrescribir variables ya definidas en el entorno.
 */
export function loadDotEnvIfPresent(envPath = '.env') {
  if (typeof process.loadEnvFile === 'function') {
    try {
      process.loadEnvFile(envPath);
    } catch (error) {
      if (error && error.code !== 'ENOENT') {
        throw error;
      }
    }
  }
}

/**
 * Construye el objeto de configuración inmutable a partir de `env`.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{
 *   port: number,
 *   host: string,
 *   nodeEnv: string,
 *   mongodbUri: string,
 *   dbName: string,
 *   testDbName: string,
 *   sessionTtlMs: number,
 *   sessionCookieName: string,
 *   cookieSecure: boolean,
 *   allowedOrigin: string,
 *   trustProxy: boolean,
 *   maxConcurrentScrypt: number,
 *   maxScryptQueue: number,
 *   maxHttpBodyBytes: number
 * }}
 */
export function loadConfig(env = process.env) {
  const portRaw = Number(env.PORT || 3000);
  const port = Number.isInteger(portRaw) && portRaw > 0 && portRaw <= 65535 ? portRaw : 3000;
  const host = String(env.HOST || '127.0.0.1').trim() || '127.0.0.1';
  const nodeEnv = String(env.NODE_ENV || 'development').trim() || 'development';

  const mongodbUri = String(env.MONGODB_URI || '').trim();
  if (!mongodbUri) {
    throw new Error('Falta la variable de entorno obligatoria MONGODB_URI.');
  }

  const dbName = String(env.MONGODB_DB_NAME || 'uml_editor').trim() || 'uml_editor';
  const testDbName = String(env.MONGODB_TEST_DB_NAME || 'uml_editor_test').trim() || 'uml_editor_test';

  const ttlHoursRaw = Number(env.SESSION_TTL_HOURS || DEFAULT_SESSION_TTL_HOURS);
  const ttlHours = Number.isFinite(ttlHoursRaw) && ttlHoursRaw > 0 ? ttlHoursRaw : DEFAULT_SESSION_TTL_HOURS;
  const sessionTtlMs = Math.round(ttlHours * 60 * 60 * 1000);

  const sessionCookieName = String(env.SESSION_COOKIE_NAME || 'uml_sid').trim() || 'uml_sid';
  const cookieSecure = String(env.COOKIE_SECURE || '').toLowerCase() === 'true' || nodeEnv === 'production';
  const allowedOrigin = String(env.ALLOWED_ORIGIN || `http://${host}:${port}`).trim();
  const trustProxy = String(env.TRUST_PROXY || '').toLowerCase() === 'true';
  const scryptConcRaw = Number(env.MAX_CONCURRENT_SCRYPT || 2);
  const maxConcurrentScrypt =
    Number.isInteger(scryptConcRaw) && scryptConcRaw >= 1 && scryptConcRaw <= 16 ? scryptConcRaw : 2;
  const scryptQueueRaw = Number(env.MAX_SCRYPT_QUEUE ?? 8);
  const maxScryptQueue =
    Number.isInteger(scryptQueueRaw) && scryptQueueRaw >= 0 && scryptQueueRaw <= 64 ? scryptQueueRaw : 8;

  return Object.freeze({
    port,
    host,
    nodeEnv,
    mongodbUri,
    dbName,
    testDbName,
    sessionTtlMs,
    sessionCookieName,
    cookieSecure,
    allowedOrigin,
    trustProxy,
    maxConcurrentScrypt,
    maxScryptQueue,
    maxHttpBodyBytes: DEFAULT_MAX_HTTP_BODY_BYTES
  });
}
