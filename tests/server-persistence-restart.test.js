import test from 'node:test';
import assert from 'node:assert/strict';

import { loadConfig, loadDotEnvIfPresent } from '../server/config.js';
import { COLLECTIONS, connectMongo, ensureIndexes } from '../server/db/mongoClient.js';
import { createApp } from '../server/app.js';
import { createRateLimiter } from '../server/auth/rateLimit.js';
import { SAMPLE_DEPLOYMENT_DOCUMENT } from '../js/uml/SampleDiagrams.js';

loadDotEnvIfPresent('.env');
const config = loadConfig(process.env);

const TEST_DB_NAME = `${config.testDbName}_restart`;

async function startEphemeralApp(clearCollections = false) {
  const mongo = await connectMongo(config.mongodbUri, TEST_DB_NAME);
  await ensureIndexes(mongo.db);
  if (clearCollections) {
    await Promise.all([
      mongo.db.collection(COLLECTIONS.users).deleteMany({}),
      mongo.db.collection(COLLECTIONS.sessions).deleteMany({}),
      mongo.db.collection(COLLECTIONS.diagrams).deleteMany({})
    ]);
  }
  const server = createApp({
    db: mongo.db,
    config,
    rateLimiter: createRateLimiter({ windowMs: 60_000, maxAttempts: 100 })
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      await mongo.close();
    }
  };
}

test('PERSIST-02 Persistencia tras reinicio del servidor Node.js y nueva conexión MongoDB', async () => {
  // 1. Primer ciclo de vida del servidor: registrar cuenta, guardar diagrama y cerrar servidor + cliente Mongo
  const server1 = await startEphemeralApp(true);
  let savedDiagramId;
  try {
    const regRes = await fetch(`${server1.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ email: 'persistencia@ejemplo.com', password: 'Password123!' })
    });
    assert.equal(regRes.status, 201);
    const cookie = (regRes.headers.get('set-cookie') || '').match(
      new RegExp(`${config.sessionCookieName}=([^;]+)`)
    )[0];

    const createRes = await fetch(`${server1.baseUrl}/api/diagrams`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: cookie
      },
      body: JSON.stringify({
        title: 'Arquitectura Persistente',
        document: SAMPLE_DEPLOYMENT_DOCUMENT
      })
    });
    assert.equal(createRes.status, 201);
    savedDiagramId = (await createRes.json()).diagram.id;
  } finally {
    await server1.close();
  }

  // 2. Segundo ciclo de vida (nuevo servidor + nueva conexión MongoClient, simulando otro navegador)
  const server2 = await startEphemeralApp(false);
  try {
    const loginRes = await fetch(`${server2.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ email: 'persistencia@ejemplo.com', password: 'Password123!' })
    });
    assert.equal(loginRes.status, 200);
    const cookie2 = (loginRes.headers.get('set-cookie') || '').match(
      new RegExp(`${config.sessionCookieName}=([^;]+)`)
    )[0];

    const listRes = await fetch(`${server2.baseUrl}/api/diagrams`, {
      headers: { Cookie: cookie2 }
    });
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.diagrams.length, 1);
    assert.equal(listBody.diagrams[0].id, savedDiagramId);
    assert.equal(listBody.diagrams[0].title, 'Arquitectura Persistente');

    const getRes = await fetch(`${server2.baseUrl}/api/diagrams/${savedDiagramId}`, {
      headers: { Cookie: cookie2 }
    });
    assert.equal(getRes.status, 200);
    const recovered = (await getRes.json()).diagram;
    assert.deepEqual(recovered.document.model, SAMPLE_DEPLOYMENT_DOCUMENT.model);
    assert.deepEqual(recovered.document.view, SAMPLE_DEPLOYMENT_DOCUMENT.view);
  } finally {
    await server2.close();
  }
});
