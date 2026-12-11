/**
 * Aplicación HTTP principal del Editor UML (`node:http`).
 * Expone la API REST (`/api/auth/*`, `/api/diagrams/*`) y los recursos estáticos públicos.
 */

import http from 'node:http';
import { AuthError, createAuthService } from './auth/authService.js';
import { ScryptBusyError, setScryptLimits } from './auth/password.js';
import { createRateLimiter } from './auth/rateLimit.js';
import { DiagramServiceError, createDiagramService } from './diagrams/diagramService.js';
import {
  HttpRequestError,
  buildSessionCookie,
  getClientIp,
  isSafeOrigin,
  parseCookies,
  readJsonBody,
  sendJson
} from './http/helpers.js';
import { serveStaticAsset } from './http/staticFiles.js';

function handleRouteError(res, error) {
  if (error instanceof ScryptBusyError) {
    sendJson(
      res,
      error.status,
      { error: error.message, code: error.code },
      { 'Retry-After': '2' }
    );
    return;
  }

  if (error instanceof HttpRequestError || error instanceof AuthError || error instanceof DiagramServiceError) {
    const body = { error: error.message, code: error.code };
    if (error.details) {
      body.details = error.details;
    }
    sendJson(res, error.status, body);
    return;
  }

  console.error('[UML-SERVER] Error interno inesperado:', error instanceof Error ? error.message : String(error));
  sendJson(res, 500, {
    error: 'Error interno del servidor.',
    code: 'INTERNAL_SERVER_ERROR'
  });
}

/**
 * Crea la instancia `http.Server` lista para escuchar o ser probada.
 *
 * @param {{
 *   db: import('mongodb').Db,
 *   config: ReturnType<import('./config.js').loadConfig>,
 *   rateLimiter?: ReturnType<typeof createRateLimiter>
 * }} deps
 */
export function createApp({ db, config, rateLimiter = createRateLimiter() }) {
  setScryptLimits({
    maxConcurrent: config.maxConcurrentScrypt || 2,
    maxQueueSize: config.maxScryptQueue ?? 8
  });
  const authService = createAuthService({ db, sessionTtlMs: config.sessionTtlMs });
  const diagramService = createDiagramService({ db });

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    let url;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || `${config.host}:${config.port}`}`);
    } catch {
      sendJson(res, 400, { error: 'URL inválida.', code: 'INVALID_URL' });
      return;
    }

    const pathname = url.pathname;

    try {
      if (!pathname.startsWith('/api/')) {
        if (method === 'GET' || method === 'HEAD') {
          const served = await serveStaticAsset(req, res, pathname);
          if (served) {
            return;
          }
        }
        sendJson(res, 404, { error: 'Recurso no encontrado.', code: 'NOT_FOUND' });
        return;
      }

      if (!isSafeOrigin(req, config.allowedOrigin)) {
        sendJson(res, 403, { error: 'Origen no autorizado para esta operación.', code: 'FORBIDDEN_ORIGIN' });
        return;
      }

      const cookies = parseCookies(req.headers.cookie);
      const sessionToken = cookies[config.sessionCookieName] || '';

      // 1. Rutas de autenticación
      if (pathname === '/api/auth/register' && method === 'POST') {
        const limit = rateLimiter.check(`register:${getClientIp(req, { trustProxy: config.trustProxy })}`);
        if (!limit.allowed) {
          sendJson(
            res,
            429,
            { error: 'Demasiados intentos. Intenta nuevamente más tarde.', code: 'RATE_LIMITED' },
            { 'Retry-After': String(limit.retryAfterSeconds) }
          );
          return;
        }
        const body = await readJsonBody(req, config.maxHttpBodyBytes);
        const { user, token, expiresAt } = await authService.register({
          email: body.email,
          password: body.password
        });
        const maxAgeSeconds = Math.floor((expiresAt.getTime() - Date.now()) / 1000);
        sendJson(
          res,
          201,
          { user },
          {
            'Set-Cookie': buildSessionCookie(config.sessionCookieName, token, {
              maxAgeSeconds,
              secure: config.cookieSecure
            })
          }
        );
        return;
      }

      if (pathname === '/api/auth/login' && method === 'POST') {
        const limit = rateLimiter.check(`login:${getClientIp(req, { trustProxy: config.trustProxy })}`);
        if (!limit.allowed) {
          sendJson(
            res,
            429,
            { error: 'Demasiados intentos de inicio de sesión. Intenta más tarde.', code: 'RATE_LIMITED' },
            { 'Retry-After': String(limit.retryAfterSeconds) }
          );
          return;
        }
        const body = await readJsonBody(req, config.maxHttpBodyBytes);
        const { user, token, expiresAt } = await authService.login({
          email: body.email,
          password: body.password
        });
        const maxAgeSeconds = Math.floor((expiresAt.getTime() - Date.now()) / 1000);
        sendJson(
          res,
          200,
          { user },
          {
            'Set-Cookie': buildSessionCookie(config.sessionCookieName, token, {
              maxAgeSeconds,
              secure: config.cookieSecure
            })
          }
        );
        return;
      }

      if (pathname === '/api/auth/logout' && method === 'POST') {
        await authService.logout(sessionToken);
        sendJson(
          res,
          200,
          { ok: true },
          {
            'Set-Cookie': buildSessionCookie(config.sessionCookieName, '', {
              maxAgeSeconds: 0,
              secure: config.cookieSecure
            })
          }
        );
        return;
      }

      if (pathname === '/api/auth/me' && method === 'GET') {
        const session = await authService.getSessionUser(sessionToken);
        if (!session) {
          sendJson(res, 200, { authenticated: false, user: null });
          return;
        }
        sendJson(res, 200, { authenticated: true, user: session.user });
        return;
      }

      // 2. Rutas protegidas de diagramas
      if (pathname === '/api/diagrams' || pathname.startsWith('/api/diagrams/')) {
        const session = await authService.getSessionUser(sessionToken);
        if (!session) {
          sendJson(res, 401, {
            error: 'Debes iniciar sesión para acceder a tus diagramas guardados.',
            code: 'UNAUTHORIZED'
          });
          return;
        }

        // Comprobación opcional de identidad esperada por el cliente en mutaciones para evitar transferencias entre cuentas
        if (method === 'POST' || method === 'PUT' || method === 'DELETE') {
          const expectedUserId = req.headers['x-expected-user-id'];
          if (typeof expectedUserId === 'string' && expectedUserId.trim().length > 0 && expectedUserId.trim() !== session.user.id) {
            sendJson(res, 409, {
              error: 'La sesión activa en el navegador corresponde a otra cuenta. Recarga o vuelve a iniciar sesión.',
              code: 'SESSION_USER_MISMATCH'
            });
            return;
          }
        }

        if (pathname === '/api/diagrams' && method === 'GET') {
          const diagrams = await diagramService.listDiagrams(session.userId);
          sendJson(res, 200, { diagrams });
          return;
        }

        if (pathname === '/api/diagrams' && method === 'POST') {
          const body = await readJsonBody(req, config.maxHttpBodyBytes);
          const diagram = await diagramService.createDiagram(session.userId, {
            title: body.title,
            document: body.document
          });
          sendJson(res, 201, { diagram });
          return;
        }

        const match = pathname.match(/^\/api\/diagrams\/([^/]+)$/);
        if (match) {
          const diagramId = decodeURIComponent(match[1]);

          if (method === 'GET') {
            const diagram = await diagramService.getDiagram(session.userId, diagramId);
            sendJson(res, 200, { diagram });
            return;
          }

          if (method === 'PUT') {
            const body = await readJsonBody(req, config.maxHttpBodyBytes);
            const diagram = await diagramService.updateDiagram(session.userId, diagramId, {
              title: body.title,
              document: body.document,
              expectedRevision: body.expectedRevision
            });
            sendJson(res, 200, { diagram });
            return;
          }

          if (method === 'DELETE') {
            const result = await diagramService.deleteDiagram(session.userId, diagramId);
            sendJson(res, 200, result);
            return;
          }
        }
      }

      sendJson(res, 404, { error: 'Endpoint no encontrado.', code: 'NOT_FOUND' });
    } catch (error) {
      handleRouteError(res, error);
    }
  });

  return server;
}
