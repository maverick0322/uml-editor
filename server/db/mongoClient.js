/**
 * Conexión oficial a MongoDB (sin ODM) e inicialización idempotente de índices.
 */

import { MongoClient } from 'mongodb';

export const COLLECTIONS = Object.freeze({
  users: 'users',
  sessions: 'sessions',
  diagrams: 'diagrams'
});

/**
 * Conecta con MongoDB y retorna el cliente, la base de datos y un método `close()`.
 *
 * @param {string} uri
 * @param {string} dbName
 * @returns {Promise<{ client: MongoClient, db: import('mongodb').Db, close: () => Promise<void> }>}
 */
export async function connectMongo(uri, dbName) {
  const client = new MongoClient(uri, {
    serverSelectionTimeoutMS: 5000
  });
  await client.connect();
  const db = client.db(dbName);
  await db.command({ ping: 1 });
  return {
    client,
    db,
    close: () => client.close()
  };
}

/**
 * Crea de forma idempotente los índices requeridos en `users`, `sessions` y `diagrams`.
 *
 * @param {import('mongodb').Db} db
 */
export async function ensureIndexes(db) {
  await Promise.all([
    db.collection(COLLECTIONS.users).createIndex(
      { email: 1 },
      { unique: true, name: 'users_email_unique' }
    ),
    db.collection(COLLECTIONS.sessions).createIndex(
      { tokenHash: 1 },
      { unique: true, name: 'sessions_tokenHash_unique' }
    ),
    db.collection(COLLECTIONS.sessions).createIndex(
      { expiresAt: 1 },
      { expireAfterSeconds: 0, name: 'sessions_expiresAt_ttl' }
    ),
    db.collection(COLLECTIONS.sessions).createIndex(
      { userId: 1 },
      { name: 'sessions_userId_idx' }
    ),
    db.collection(COLLECTIONS.diagrams).createIndex(
      { ownerId: 1, updatedAt: -1 },
      { name: 'diagrams_owner_updated_idx' }
    )
  ]);
}
