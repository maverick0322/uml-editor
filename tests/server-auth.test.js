import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import assert from 'node:assert/strict';

import { loadConfig, loadDotEnvIfPresent } from '../server/config.js';
import { COLLECTIONS, connectMongo, ensureIndexes } from '../server/db/mongoClient.js';
import { createApp } from '../server/app.js';
import { createRateLimiter } from '../server/auth/rateLimit.js';
import { hashSessionToken } from '../server/auth/authService.js';
import { SCRYPT_PARAMS, hashPassword, setScryptLimits, verifyPassword } from '../server/auth/password.js';

const scryptAsync = promisify(crypto.scrypt);

loadDotEnvIfPresent('.env');
const config = loadConfig(process.env);

const TEST_DB_NAME = `${config.testDbName}_auth`;

async function startTestServer(rateLimiter = createRateLimiter({ windowMs: 60_000, maxAttempts: 100 })) {
  const mongo = await connectMongo(config.mongodbUri, TEST_DB_NAME);
  await ensureIndexes(mongo.db);
  await Promise.all([
    mongo.db.collection(COLLECTIONS.users).deleteMany({}),
    mongo.db.collection(COLLECTIONS.sessions).deleteMany({}),
    mongo.db.collection(COLLECTIONS.diagrams).deleteMany({})
  ]);

  const server = createApp({ db: mongo.db, config, rateLimiter });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    baseUrl,
    db: mongo.db,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      await mongo.close();
    }
  };
}

function extractCookie(response, cookieName) {
  const setCookie = response.headers.get('set-cookie') || '';
  const match = setCookie.match(new RegExp(`${cookieName}=([^;]+)`));
  return match ? `${cookieName}=${match[1]}` : '';
}

function extractRawToken(cookiePair, cookieName) {
  return decodeURIComponent(cookiePair.replace(`${cookieName}=`, ''));
}

test('AUTH-01 Registro válido, rechazo de duplicado (409) y entradas inválidas (400)', async () => {
  const ctx = await startTestServer();
  try {
    // 1. Entradas inválidas
    const badEmailRes = await fetch(`${ctx.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ email: 'correo-invalido', password: 'Password123!' })
    });
    assert.equal(badEmailRes.status, 400);

    const shortPwdRes = await fetch(`${ctx.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ email: 'ana@ejemplo.com', password: '123' })
    });
    assert.equal(shortPwdRes.status, 400);

    // 2. Registro válido
    const regRes = await fetch(`${ctx.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ email: '  ANA@Ejemplo.COM ', password: 'Password123!' })
    });
    assert.equal(regRes.status, 201);
    const regBody = await regRes.json();
    assert.equal(regBody.user.email, 'ana@ejemplo.com');
    assert.equal(regBody.user.passwordHash, undefined);
    const setCookieHeader = regRes.headers.get('set-cookie') || '';
    assert.ok(setCookieHeader.includes('HttpOnly'));
    assert.ok(setCookieHeader.includes('SameSite=Lax'));

    // Verificar que en MongoDB solo se almacenó hash scrypt OWASP (N=131072) y nunca texto plano
    const storedUser = await ctx.db.collection(COLLECTIONS.users).findOne({ email: 'ana@ejemplo.com' });
    assert.ok(storedUser.passwordHash.startsWith('scrypt$131072$8$1$'));
    assert.notEqual(storedUser.passwordHash, 'Password123!');

    // 3. Registro duplicado
    const dupRes = await fetch(`${ctx.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ email: 'ana@ejemplo.com', password: 'OtraPassword123!' })
    });
    assert.equal(dupRes.status, 409);
  } finally {
    await ctx.close();
  }
});

test('AUTH-02 Inicio de sesión, contraseña incorrecta, /api/auth/me, revocación al cerrar sesión y expiración', async () => {
  const ctx = await startTestServer();
  try {
    await fetch(`${ctx.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ email: 'carlos@ejemplo.com', password: 'MiClaveSegura99' })
    });

    // Contraseña incorrecta
    const wrongRes = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ email: 'carlos@ejemplo.com', password: 'Incorrecta' })
    });
    assert.equal(wrongRes.status, 401);

    // Inicio de sesión correcto
    const loginRes = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ email: 'carlos@ejemplo.com', password: 'MiClaveSegura99' })
    });
    assert.equal(loginRes.status, 200);
    const cookie = extractCookie(loginRes, config.sessionCookieName);
    assert.ok(cookie.length > 0);

    // Consulta de sesión vigente
    const meRes = await fetch(`${ctx.baseUrl}/api/auth/me`, {
      headers: { Cookie: cookie }
    });
    assert.equal(meRes.status, 200);
    const meBody = await meRes.json();
    assert.equal(meBody.authenticated, true);
    assert.equal(meBody.user.email, 'carlos@ejemplo.com');

    // Rechazo de /api/diagrams sin sesión
    const unauthRes = await fetch(`${ctx.baseUrl}/api/diagrams`);
    assert.equal(unauthRes.status, 401);

    // Expiración explícita de sesión en MongoDB (independiente de TTL)
    const rawToken = extractRawToken(cookie, config.sessionCookieName);
    const tokenHash = hashSessionToken(rawToken);
    await ctx.db
      .collection(COLLECTIONS.sessions)
      .updateOne({ tokenHash }, { $set: { expiresAt: new Date(Date.now() - 10_000) } });

    const expiredMe = await fetch(`${ctx.baseUrl}/api/auth/me`, {
      headers: { Cookie: cookie }
    });
    assert.equal((await expiredMe.json()).authenticated, false);

    const expiredDiagrams = await fetch(`${ctx.baseUrl}/api/diagrams`, {
      headers: { Cookie: cookie }
    });
    assert.equal(expiredDiagrams.status, 401);

    // Nuevo login y cierre de sesión con revocación efectiva
    const login2 = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ email: 'carlos@ejemplo.com', password: 'MiClaveSegura99' })
    });
    const cookie2 = extractCookie(login2, config.sessionCookieName);

    const logoutRes = await fetch(`${ctx.baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookie2, 'X-Requested-With': 'fetch' }
    });
    assert.equal(logoutRes.status, 200);

    const afterLogoutDiagrams = await fetch(`${ctx.baseUrl}/api/diagrams`, {
      headers: { Cookie: cookie2 }
    });
    assert.equal(afterLogoutDiagrams.status, 401);
  } finally {
    await ctx.close();
  }
});

test('AUTH-03 Limitación de intentos repetidos de autenticación (429 Rate Limit)', async () => {
  const ctx = await startTestServer(createRateLimiter({ windowMs: 60_000, maxAttempts: 3 }));
  try {
    for (let i = 0; i < 3; i += 1) {
      const res = await fetch(`${ctx.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
        body: JSON.stringify({ email: 'nadie@ejemplo.com', password: 'ClaveEquivocada1' })
      });
      assert.equal(res.status, 401);
    }

    const blockedRes = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ email: 'nadie@ejemplo.com', password: 'ClaveEquivocada1' })
    });
    assert.equal(blockedRes.status, 429);
    assert.ok(Number(blockedRes.headers.get('retry-after')) >= 1);
  } finally {
    await ctx.close();
  }
});

test('AUTH-04 Parámetros OWASP de scrypt (N=131072, r=8, p=1, keylen=64) y rehash transparente de cuentas previas (N=16384)', async () => {
  assert.equal(SCRYPT_PARAMS.N, 131072);
  assert.equal(SCRYPT_PARAMS.r, 8);
  assert.equal(SCRYPT_PARAMS.p, 1);
  assert.equal(SCRYPT_PARAMS.keylen, 64);
  assert.equal(SCRYPT_PARAMS.maxmem, 256 * 1024 * 1024);

  const t0 = performance.now();
  const owaspHash = await hashPassword('ClaveOwasp2026!');
  const hashMs = performance.now() - t0;

  const t1 = performance.now();
  const okValid = await verifyPassword('ClaveOwasp2026!', owaspHash);
  const verifyMs = performance.now() - t1;
  const okWrong = await verifyPassword('ClaveIncorrecta!', owaspHash);

  assert.equal(okValid, true);
  assert.equal(okWrong, false);
  assert.ok(owaspHash.startsWith('scrypt$131072$8$1$'));
  console.log(`[UML-08 SCRYPT BENCHMARK] N=131072 r=8 p=1 keylen=64 -> hash=${hashMs.toFixed(2)}ms, verify=${verifyMs.toFixed(2)}ms`);

  // Compatibilidad con cuenta previa creada con N=16384 y actualización transparente en login
  const ctx = await startTestServer();
  try {
    const legacySalt = crypto.randomBytes(16);
    const legacyDerived = await scryptAsync('ClaveLegacy123!', legacySalt, 64, {
      N: 16384,
      r: 8,
      p: 1,
      maxmem: 64 * 1024 * 1024
    });
    const legacyHash = `scrypt$16384$8$1$${legacySalt.toString('hex')}$${Buffer.from(legacyDerived).toString('hex')}`;

    await ctx.db.collection(COLLECTIONS.users).insertOne({
      email: 'legacy@ejemplo.com',
      passwordHash: legacyHash,
      createdAt: new Date()
    });

    const badLogin = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ email: 'legacy@ejemplo.com', password: 'WrongPassword!' })
    });
    assert.equal(badLogin.status, 401);

    const okLogin = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ email: 'legacy@ejemplo.com', password: 'ClaveLegacy123!' })
    });
    assert.equal(okLogin.status, 200);

    const upgradedUser = await ctx.db.collection(COLLECTIONS.users).findOne({ email: 'legacy@ejemplo.com' });
    assert.ok(upgradedUser.passwordHash.startsWith('scrypt$131072$8$1$'));
    assert.equal(await verifyPassword('ClaveLegacy123!', upgradedUser.passwordHash), true);
  } finally {
    await ctx.close();
  }
});

test('AUTH-05 (H-03) Rate limiter ignora X-Forwarded-For sin proxy confiable y login rechaza contraseñas > 128 chars antes de scrypt', async () => {
  const ctx = await startTestServer(createRateLimiter({ windowMs: 60_000, maxAttempts: 3 }));
  try {
    // Contraseña > 128 caracteres rechazada con 400 sin ejecutar scrypt
    const longPwdRes = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch'
      },
      body: JSON.stringify({ email: 'otro@ejemplo.com', password: 'P'.repeat(200) })
    });
    assert.equal(longPwdRes.status, 400);

    // Variar X-Forwarded-For en cada intento no debe evadir el límite en entorno local (trustProxy=false)
    for (let i = 0; i < 2; i += 1) {
      const res = await fetch(`${ctx.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          'X-Forwarded-For': `203.0.113.${10 + i}`
        },
        body: JSON.stringify({ email: 'atacante@ejemplo.com', password: 'ClaveEquivocada1' })
      });
      assert.equal(res.status, 401);
    }

    const blockedRes = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        'X-Forwarded-For': '198.51.100.99'
      },
      body: JSON.stringify({ email: 'atacante@ejemplo.com', password: 'ClaveEquivocada1' })
    });
    assert.equal(blockedRes.status, 429);
  } finally {
    await ctx.close();
  }
});

test('AUTH-06 Cola criptográfica acotada rechaza ráfagas excedentes con 503 AUTH_BUSY', async () => {
  setScryptLimits({ maxConcurrent: 1, maxQueueSize: 0 });
  try {
    const p1 = hashPassword('PasswordConcurrencia1!');
    await assert.rejects(
      () => hashPassword('PasswordConcurrencia2!'),
      (err) => err && err.status === 503 && err.code === 'AUTH_BUSY'
    );
    await p1;
  } finally {
    setScryptLimits({ maxConcurrent: config.maxConcurrentScrypt, maxQueueSize: config.maxScryptQueue });
  }
});
