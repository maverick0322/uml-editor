/**
 * Punto de entrada del servidor Node.js del Editor UML (UML-08).
 */

import { loadConfig, loadDotEnvIfPresent } from './config.js';
import { connectMongo, ensureIndexes } from './db/mongoClient.js';
import { createApp } from './app.js';

async function startServer() {
  loadDotEnvIfPresent('.env');
  const config = loadConfig(process.env);
  const { db, close } = await connectMongo(config.mongodbUri, config.dbName);
  await ensureIndexes(db);

  const server = createApp({ db, config });

  await new Promise((resolve) => {
    server.listen(config.port, config.host, resolve);
  });

  console.log(`[UML-SERVER] Escuchando en http://${config.host}:${config.port} (DB: ${config.dbName})`);

  async function shutdown(signal) {
    console.log(`[UML-SERVER] Recibida señal ${signal}, cerrando servidor...`);
    await new Promise((resolve) => server.close(resolve));
    await close();
    process.exit(0);
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startServer().catch((error) => {
  console.error('[UML-SERVER] Error fatal al iniciar:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
