import test from 'node:test';
import assert from 'node:assert/strict';

import { loadConfig, loadDotEnvIfPresent } from '../server/config.js';
import { COLLECTIONS, connectMongo, ensureIndexes } from '../server/db/mongoClient.js';
import { createApp } from '../server/app.js';
import { createRateLimiter } from '../server/auth/rateLimit.js';
import {
  SAMPLE_DEPLOYMENT_DOCUMENT,
  SAMPLE_USE_CASE_DOCUMENT
} from '../js/uml/SampleDiagrams.js';
import { MAX_JSON_FILE_BYTES, getUtf8ByteLength, prepareJsonExport } from '../js/io/JsonSerializer.js';
import { DiagramModel } from '../js/core/DiagramModel.js';
import { UseCaseCatalog } from '../js/uml/use-case/UseCaseCatalog.js';

loadDotEnvIfPresent('.env');
const config = loadConfig(process.env);

const TEST_DB_NAME = `${config.testDbName}_diagrams`;

async function startTestServer() {
  const mongo = await connectMongo(config.mongodbUri, TEST_DB_NAME);
  await ensureIndexes(mongo.db);
  await Promise.all([
    mongo.db.collection(COLLECTIONS.users).deleteMany({}),
    mongo.db.collection(COLLECTIONS.sessions).deleteMany({}),
    mongo.db.collection(COLLECTIONS.diagrams).deleteMany({})
  ]);

  const server = createApp({
    db: mongo.db,
    config,
    rateLimiter: createRateLimiter({ windowMs: 60_000, maxAttempts: 100 })
  });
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

async function registerUser(baseUrl, email, password = 'Password123!') {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
    body: JSON.stringify({ email, password })
  });
  assert.equal(res.status, 201);
  const setCookie = res.headers.get('set-cookie') || '';
  const match = setCookie.match(new RegExp(`${config.sessionCookieName}=([^;]+)`));
  return `${config.sessionCookieName}=${match[1]}`;
}

test('PERSIST-01 CRUD completo de diagramas (Casos de Uso y Despliegue), fidelidad y concurrencia optimista', async () => {
  const ctx = await startTestServer();
  try {
    const cookieA = await registerUser(ctx.baseUrl, 'usuarioa@ejemplo.com');

    // Crear diagrama de Casos de Uso
    const createUc = await fetch(`${ctx.baseUrl}/api/diagrams`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: cookieA
      },
      body: JSON.stringify({
        title: 'Banca en Línea A',
        document: SAMPLE_USE_CASE_DOCUMENT
      })
    });
    assert.equal(createUc.status, 201);
    const ucCreated = (await createUc.json()).diagram;
    assert.equal(ucCreated.title, 'Banca en Línea A');
    assert.equal(ucCreated.diagramType, 'use-case');
    assert.equal(ucCreated.revision, 1);
    assert.equal(ucCreated.document.name, 'Banca en Línea A');
    assert.equal(ucCreated.document.schemaVersion, 1);

    // Crear diagrama de Despliegue
    const createDep = await fetch(`${ctx.baseUrl}/api/diagrams`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: cookieA
      },
      body: JSON.stringify({
        title: 'Comercio Electrónico A',
        document: SAMPLE_DEPLOYMENT_DOCUMENT
      })
    });
    assert.equal(createDep.status, 201);
    const depCreated = (await createDep.json()).diagram;

    // Listar solo metadatos (sin campo `document`)
    const listRes = await fetch(`${ctx.baseUrl}/api/diagrams`, {
      headers: { Cookie: cookieA }
    });
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.diagrams.length, 2);
    assert.equal(listBody.diagrams[0].document, undefined);

    // Recuperar documento completo y verificar fidelidad
    const getRes = await fetch(`${ctx.baseUrl}/api/diagrams/${ucCreated.id}`, {
      headers: { Cookie: cookieA }
    });
    assert.equal(getRes.status, 200);
    const fetched = (await getRes.json()).diagram;
    assert.deepEqual(fetched.document.model, SAMPLE_USE_CASE_DOCUMENT.model);
    assert.deepEqual(fetched.document.view, SAMPLE_USE_CASE_DOCUMENT.view);

    // Actualizar sin duplicar registro e incrementando revision
    const updateRes = await fetch(`${ctx.baseUrl}/api/diagrams/${ucCreated.id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: cookieA
      },
      body: JSON.stringify({
        title: 'Banca Actualizada',
        document: fetched.document,
        expectedRevision: 1
      })
    });
    assert.equal(updateRes.status, 200);
    const updated = (await updateRes.json()).diagram;
    assert.equal(updated.revision, 2);

    const listAfterUpdate = await (await fetch(`${ctx.baseUrl}/api/diagrams`, { headers: { Cookie: cookieA } })).json();
    assert.equal(listAfterUpdate.diagrams.length, 2);

    // Conflicto de revisión obsoleta (409)
    const staleUpdate = await fetch(`${ctx.baseUrl}/api/diagrams/${ucCreated.id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: cookieA
      },
      body: JSON.stringify({
        title: 'Conflicto',
        document: fetched.document,
        expectedRevision: 1
      })
    });
    assert.equal(staleUpdate.status, 409);

    // Eliminar diagrama propio
    const delRes = await fetch(`${ctx.baseUrl}/api/diagrams/${depCreated.id}`, {
      method: 'DELETE',
      headers: { 'X-Requested-With': 'fetch', Cookie: cookieA }
    });
    assert.equal(delRes.status, 200);

    const listAfterDel = await (await fetch(`${ctx.baseUrl}/api/diagrams`, { headers: { Cookie: cookieA } })).json();
    assert.equal(listAfterDel.diagrams.length, 1);
  } finally {
    await ctx.close();
  }
});

test('SEC-01 Aislamiento entre usuarios (IDOR/BOLA), manipulación de ownerId, validación UML y archivos privados', async () => {
  const ctx = await startTestServer();
  try {
    const cookieA = await registerUser(ctx.baseUrl, 'propa@ejemplo.com');
    const cookieB = await registerUser(ctx.baseUrl, 'propb@ejemplo.com');

    // Usuario A crea diagrama intentando manipular ownerId en el cuerpo
    const createRes = await fetch(`${ctx.baseUrl}/api/diagrams`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: cookieA
      },
      body: JSON.stringify({
        title: 'Privado A',
        ownerId: '000000000000000000000000',
        document: SAMPLE_USE_CASE_DOCUMENT
      })
    });
    assert.equal(createRes.status, 201);
    const diagramA = (await createRes.json()).diagram;

    // Usuario B no lo ve en su lista
    const listB = await (await fetch(`${ctx.baseUrl}/api/diagrams`, { headers: { Cookie: cookieB } })).json();
    assert.equal(listB.diagrams.length, 0);

    // Usuario B no puede consultar, modificar ni eliminar diagrama de A
    const getB = await fetch(`${ctx.baseUrl}/api/diagrams/${diagramA.id}`, { headers: { Cookie: cookieB } });
    assert.equal(getB.status, 404);

    const putB = await fetch(`${ctx.baseUrl}/api/diagrams/${diagramA.id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: cookieB
      },
      body: JSON.stringify({
        title: 'Secuestrado',
        document: SAMPLE_USE_CASE_DOCUMENT,
        expectedRevision: 1
      })
    });
    assert.equal(putB.status, 404);

    const delB = await fetch(`${ctx.baseUrl}/api/diagrams/${diagramA.id}`, {
      method: 'DELETE',
      headers: { 'X-Requested-With': 'fetch', Cookie: cookieB }
    });
    assert.equal(delB.status, 404);

    // Identificador ObjectId inválido -> 400
    const badId = await fetch(`${ctx.baseUrl}/api/diagrams/no-es-objectid`, { headers: { Cookie: cookieA } });
    assert.equal(badId.status, 400);

    // Inyección NoSQL en login -> 400
    const nosqlRes = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ email: { $ne: null }, password: 'Password123!' })
    });
    assert.equal(nosqlRes.status, 400);

    // Documento UML inválido (Include entre dos Actor) -> 422
    const invalidDoc = structuredClone(SAMPLE_USE_CASE_DOCUMENT);
    invalidDoc.model.relationships.push({
      id: 'bad-inc',
      type: 'Include',
      sourceId: invalidDoc.model.elements.find((e) => e.type === 'Actor').id,
      targetId: invalidDoc.model.elements.find((e) => e.type === 'Actor').id
    });
    const invalidDocRes = await fetch(`${ctx.baseUrl}/api/diagrams`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: cookieA
      },
      body: JSON.stringify({ title: 'UML Inválido', document: invalidDoc })
    });
    assert.equal(invalidDocRes.status, 422);

    // Documento > 2 MiB -> 413
    const hugeDoc = structuredClone(SAMPLE_USE_CASE_DOCUMENT);
    hugeDoc.model.elements.push({
      id: 'huge-note',
      type: 'Comment',
      name: 'Nota',
      properties: { body: 'X'.repeat(2_150_000) }
    });
    hugeDoc.view.elements['huge-note'] = { x: 10, y: 10, width: 160, height: 90 };
    hugeDoc.view.drawOrder.push('huge-note');
    const hugeRes = await fetch(`${ctx.baseUrl}/api/diagrams`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: cookieA
      },
      body: JSON.stringify({ title: 'Gigante', document: hugeDoc })
    });
    assert.equal(hugeRes.status, 413);

    // Protección CSRF por origen cruzado -> 403
    const csrfRes = await fetch(`${ctx.baseUrl}/api/diagrams`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://atacante.externo.test',
        Cookie: cookieA
      },
      body: JSON.stringify({ title: 'CSRF', document: SAMPLE_USE_CASE_DOCUMENT })
    });
    assert.equal(csrfRes.status, 403);

    // Bloqueo de archivos privados y path traversal
    for (const forbiddenPath of ['/.env', '/.git/HEAD', '/server/index.js', '/package.json', '/../.env']) {
      const privRes = await fetch(`${ctx.baseUrl}${forbiddenPath}`);
      assert.equal(privRes.status, 404, `Ruta privada expuesta inesperadamente: ${forbiddenPath}`);
    }

    // Recurso público permitido
    const indexRes = await fetch(`${ctx.baseUrl}/`);
    assert.equal(indexRes.status, 200);
  } finally {
    await ctx.close();
  }
});

test('PERSIST-03 (H-04) expectedRevision obligatorio en PUT y límite unificado de 2 MiB en JSON formateado con Unicode', async () => {
  const ctx = await startTestServer();
  try {
    const cookie = await registerUser(ctx.baseUrl, 'frontera@ejemplo.com');
    const createRes = await fetch(`${ctx.baseUrl}/api/diagrams`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: cookie
      },
      body: JSON.stringify({ title: 'Base', document: SAMPLE_USE_CASE_DOCUMENT })
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()).diagram;

    // PUT sin expectedRevision o con valor inválido -> 400 INVALID_REVISION
    for (const badRev of [undefined, 0, -1, 1.5, '1']) {
      const badPut = await fetch(`${ctx.baseUrl}/api/diagrams/${created.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          Cookie: cookie
        },
        body: JSON.stringify({
          title: 'Sin rev',
          document: created.document,
          ...(badRev !== undefined ? { expectedRevision: badRev } : {})
        })
      });
      assert.equal(badPut.status, 400);
    }

    // Frontera Unicode: documento cuyo JSON compacto < 2 MiB pero formateado (indentado) > 2 MiB -> rechazado 413
    const overFormattedDoc = structuredClone(SAMPLE_USE_CASE_DOCUMENT);
    const unicodeBase = 'áéíóúñ€'; // 15 bytes UTF-8 por 7 chars
    // Ajustar comentario para quedar cerca y por encima de MAX_JSON_FILE_BYTES al formatear
    overFormattedDoc.model.elements.push({
      id: 'u-over',
      type: 'Comment',
      name: 'Unicode',
      properties: { body: unicodeBase.repeat(139_810) }
    });
    overFormattedDoc.view.elements['u-over'] = { x: 10, y: 10, width: 160, height: 90 };
    overFormattedDoc.view.drawOrder.push('u-over');
    const formattedLen = getUtf8ByteLength(JSON.stringify({ ...overFormattedDoc, name: 'Unicode Límite' }, null, 2));
    assert.ok(formattedLen > MAX_JSON_FILE_BYTES);

    const overRes = await fetch(`${ctx.baseUrl}/api/diagrams`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: cookie
      },
      body: JSON.stringify({ title: 'Unicode Límite', document: overFormattedDoc })
    });
    assert.equal(overRes.status, 413);

    // Documento válido cercano al límite (<= 2 MiB formateado) se guarda y puede re-exportarse localmente
    const okDoc = structuredClone(SAMPLE_USE_CASE_DOCUMENT);
    okDoc.model.elements.push({
      id: 'u-ok',
      type: 'Comment',
      name: 'Unicode OK',
      properties: { body: unicodeBase.repeat(130_000) }
    });
    okDoc.view.elements['u-ok'] = { x: 10, y: 10, width: 160, height: 90 };
    okDoc.view.drawOrder.push('u-ok');

    const okRes = await fetch(`${ctx.baseUrl}/api/diagrams`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        Cookie: cookie
      },
      body: JSON.stringify({ title: 'Unicode Válido', document: okDoc })
    });
    assert.equal(okRes.status, 201);
    const savedOk = (await okRes.json()).diagram;
    const model = DiagramModel.fromJSON(savedOk.document, UseCaseCatalog);
    const reexported = prepareJsonExport(model);
    assert.equal(reexported.isValid, true);
  } finally {
    await ctx.close();
  }
});

test('SEC-02 Comprobación de identidad esperada (X-Expected-User-Id) impide transferencias accidentales entre cuentas', async () => {
  const ctx = await startTestServer();
  try {
    const cookieA = await registerUser(ctx.baseUrl, 'cuentaa@ejemplo.com');
    const meA = await (await fetch(`${ctx.baseUrl}/api/auth/me`, { headers: { Cookie: cookieA } })).json();

    const cookieB = await registerUser(ctx.baseUrl, 'cuentab@ejemplo.com');
    const meB = await (await fetch(`${ctx.baseUrl}/api/auth/me`, { headers: { Cookie: cookieB } })).json();

    // Sesión activa B intentando guardar esperando identidad A -> 409 SESSION_USER_MISMATCH
    const mismatchPost = await fetch(`${ctx.baseUrl}/api/diagrams`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        'X-Expected-User-Id': meA.user.id,
        Cookie: cookieB
      },
      body: JSON.stringify({ title: 'No transferir a B', document: SAMPLE_USE_CASE_DOCUMENT })
    });
    assert.equal(mismatchPost.status, 409);
    assert.equal((await mismatchPost.json()).code, 'SESSION_USER_MISMATCH');

    // Con la identidad coincidente B -> 201
    const okPost = await fetch(`${ctx.baseUrl}/api/diagrams`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
        'X-Expected-User-Id': meB.user.id,
        Cookie: cookieB
      },
      body: JSON.stringify({ title: 'Propio de B', document: SAMPLE_USE_CASE_DOCUMENT })
    });
    assert.equal(okPost.status, 201);
  } finally {
    await ctx.close();
  }
});
