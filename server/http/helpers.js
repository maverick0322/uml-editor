/**
 * Utilidades HTTP: lectura segura de JSON con límite de bytes, cookies HttpOnly,
 * protección CSRF por verificación de origen y cabeceras de seguridad.
 */

export class HttpRequestError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin'
});

/**
 * Envía una respuesta JSON con cabeceras de seguridad y `Cache-Control: no-store`.
 */
export function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
    ...extraHeaders
  });
  res.end(body);
}

/**
 * Lee y analiza un cuerpo JSON plano aplicando límite estricto de bytes durante el streaming.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {number} maxBytes
 * @returns {Promise<Record<string, unknown>>}
 */
export async function readJsonBody(req, maxBytes) {
  const contentLength = Number(req.headers['content-length']);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new HttpRequestError(413, 'PAYLOAD_TOO_LARGE', 'La solicitud supera el tamaño máximo permitido.');
  }

  const chunks = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    totalBytes += chunk.length;
    if (totalBytes > maxBytes) {
      throw new HttpRequestError(413, 'PAYLOAD_TOO_LARGE', 'La solicitud supera el tamaño máximo permitido.');
    }
    chunks.push(chunk);
  }

  const rawText = Buffer.concat(chunks).toString('utf8');
  if (rawText.trim().length === 0) {
    throw new HttpRequestError(400, 'EMPTY_BODY', 'El cuerpo de la solicitud no puede estar vacío.');
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new HttpRequestError(400, 'INVALID_JSON', 'El cuerpo de la solicitud no contiene JSON válido.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpRequestError(400, 'INVALID_BODY_OBJECT', 'El cuerpo JSON debe ser un objeto.');
  }

  return parsed;
}

/**
 * Analiza la cabecera `Cookie` sin lanzar excepciones ante valores malformados.
 *
 * @param {string | undefined} cookieHeader
 * @returns {Record<string, string>}
 */
export function parseCookies(cookieHeader) {
  const cookies = Object.create(null);
  if (typeof cookieHeader !== 'string' || cookieHeader.length === 0) {
    return cookies;
  }

  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const eqIndex = pair.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const name = pair.slice(0, eqIndex).trim();
    const rawValue = pair.slice(eqIndex + 1).trim();
    if (!name || name === '__proto__' || name === 'constructor' || name === 'prototype') {
      continue;
    }
    try {
      cookies[name] = decodeURIComponent(rawValue);
    } catch {
      cookies[name] = rawValue;
    }
  }
  return cookies;
}

/**
 * Construye el valor de `Set-Cookie` para la cookie de sesión opaca.
 */
export function buildSessionCookie(name, value, { maxAgeSeconds, secure }) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`
  ];
  if (secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

/**
 * Verifica que las peticiones mutadoras (`POST`, `PUT`, `DELETE`) provengan del mismo origen
 * permitido, mitigando ataques CSRF además de `SameSite=Lax`.
 */
export function isSafeOrigin(req, allowedOrigin) {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }

  const originHeader = req.headers.origin;
  const refererHeader = req.headers.referer;
  const hostHeader = req.headers.host;

  const expectedOrigins = new Set();
  if (allowedOrigin) {
    expectedOrigins.add(allowedOrigin);
  }
  if (hostHeader) {
    expectedOrigins.add(`http://${hostHeader}`);
    expectedOrigins.add(`https://${hostHeader}`);
  }

  if (typeof originHeader === 'string' && originHeader.length > 0) {
    return expectedOrigins.has(originHeader);
  }

  if (typeof refererHeader === 'string' && refererHeader.length > 0) {
    try {
      const refOrigin = new URL(refererHeader).origin;
      return expectedOrigins.has(refOrigin);
    } catch {
      return false;
    }
  }

  // Solicitudes directas sin Origin/Referer (p. ej. curl/clientes no navegador) requieren cabecera explícita
  return req.headers['x-requested-with'] === 'fetch' || req.headers['content-type']?.includes('application/json') === true;
}

export function getClientIp(req, { trustProxy = false } = {}) {
  if (trustProxy) {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
      return forwarded.split(',')[0].trim();
    }
  }
  return req.socket?.remoteAddress || '127.0.0.1';
}
