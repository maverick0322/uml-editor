/**
 * Servidor estático por lista blanca estricta (allowlist).
 * Expone únicamente `index.html`, archivos CSS bajo `css/` y módulos JS bajo `js/`,
 * bloqueando `.env`, `.git`, `server/`, `tests/`, `docs/`, `package.json` y rutas con traversal (`..`).
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

const ALLOWED_CSS_DIR = path.join(PROJECT_ROOT, 'css');
const ALLOWED_JS_DIR = path.join(PROJECT_ROOT, 'js');
const INDEX_FILE_PATH = path.join(PROJECT_ROOT, 'index.html');

const MIME_BY_EXT = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8'
});

function resolveAllowedFile(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  if (decoded.includes('\0') || decoded.includes('\\')) {
    return null;
  }

  if (decoded === '/' || decoded === '/index.html') {
    return INDEX_FILE_PATH;
  }

  const segments = decoded.split('/').filter(Boolean);
  if (segments.length < 2 || segments.some((seg) => seg === '.' || seg === '..' || seg.startsWith('.'))) {
    return null;
  }

  if (segments[0] === 'css' && decoded.endsWith('.css')) {
    const resolved = path.resolve(ALLOWED_CSS_DIR, ...segments.slice(1));
    if (resolved.startsWith(`${ALLOWED_CSS_DIR}${path.sep}`)) {
      return resolved;
    }
  }

  if (segments[0] === 'js' && decoded.endsWith('.js')) {
    const resolved = path.resolve(ALLOWED_JS_DIR, ...segments.slice(1));
    if (resolved.startsWith(`${ALLOWED_JS_DIR}${path.sep}`)) {
      return resolved;
    }
  }

  return null;
}

/**
 * Atiende archivos estáticos autorizados para peticiones `GET` y `HEAD`.
 * Retorna `true` si la ruta correspondía a un archivo permitido y fue respondida.
 */
export async function serveStaticAsset(req, res, pathname) {
  const filePath = resolveAllowedFile(pathname);
  if (!filePath) {
    return false;
  }

  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) {
      return false;
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_BY_EXT[ext] || 'application/octet-stream';
    const content = await fs.readFile(filePath);

    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': content.byteLength,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin'
    });

    if (req.method === 'HEAD') {
      res.end();
    } else {
      res.end(content);
    }
    return true;
  } catch {
    return false;
  }
}
