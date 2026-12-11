# Diseño de Autenticación, Sesiones y Persistencia en MongoDB (`UML-08`)

> **Estado:** Implementado en **UML-08** conforme a las decisiones arquitectónicas `DP-06` a `DP-12`.

---

## 1. Decisiones Arquitectónicas (`DP-06` a `DP-12`)

- **DP-06:** Ampliación de alcance para cuentas de usuario, sesiones revocables y persistencia de diagramas.
- **DP-07:** Frontend sin frameworks ni librerías de diagramación (HTML5 semántico, CSS3, ES Modules y Canvas 2D).
- **DP-08:** MongoDB Community (`mongo:8.0`) usando el driver oficial `mongodb` (`^6.16.0`) sin Mongoose ni ODM.
- **DP-09:** Único servidor modular Node.js en ES Modules (`server/`).
- **DP-10:** Sesiones opacas mediante cookies `HttpOnly` almacenadas en MongoDB (`sessions`).
- **DP-11:** Contrato JSON UML existente (`schemaVersion: 1`) preservado íntegramente.
- **DP-12:** Entorno local reproducible mediante Docker Compose y `.env`, listo para despliegue futuro en Render + MongoDB Atlas.

### Evaluación `node:http` vs. Express

Se seleccionó **`node:http` nativo** (`server/app.js`) frente a Express por:
1. **Cero dependencias HTTP adicionales** para únicamente 9 rutas REST y un servidor estático por lista blanca.
2. **Control directo de límites y seguridad:** lectura por streaming con límite exacto de bytes (`maxHttpBodyBytes = 2_300_000`, `413 Payload Too Large`), análisis estricto de cookies sin prototipos, protección CSRF por origen y servidor estático por lista blanca (`server/http/staticFiles.js`).
3. **Menor superficie de ataque y mantenimiento:** sin middlewares implícitos ni resolución automática de directorios.

---

## 2. Modelo Documental e Índices MongoDB (`uml_editor`)

### Colección `users`
- `_id`: `ObjectId`
- `email`: `string` (normalizado en minúsculas y sin espacios)
- `passwordHash`: `string` (`scrypt$16384$8$1$<saltHex>$<derivedHex>`)
- `createdAt`: `Date`
- **Índices:** `{ email: 1 }` (`unique: true`, `users_email_unique`).

### Colección `sessions`
- `_id`: `ObjectId`
- `userId`: `ObjectId` (referencia a `users._id`)
- `tokenHash`: `string` (SHA-256 hexadecimal del token opaco de 32 bytes `base64url`)
- `createdAt`: `Date`
- `expiresAt`: `Date`
- **Índices:**
  - `{ tokenHash: 1 }` (`unique: true`, `sessions_tokenHash_unique`)
  - `{ expiresAt: 1 }` (`expireAfterSeconds: 0`, `sessions_expiresAt_ttl`)
  - `{ userId: 1 }` (`sessions_userId_idx`)

### Colección `diagrams`
- `_id`: `ObjectId`
- `ownerId`: `ObjectId` (determinado exclusivamente desde la sesión autenticada)
- `title`: `string` (`1..160` caracteres, sincronizado con `document.name`)
- `diagramType`: `'use-case' | 'deployment'`
- `revision`: `number` (entero incremental desde `1` para concurrencia optimista)
- `document`: objeto UML completo (`schemaVersion: 1`, `id`, `name`, `diagramType`, `model`, `view`), sin metadatos de MongoDB ni de propietario
- `createdAt`: `Date`
- `updatedAt`: `Date`
- **Índices:** `{ ownerId: 1, updatedAt: -1 }` (`diagrams_owner_updated_idx`).

---

## 3. Seguridad Implementada

1. **Contraseñas (`server/auth/password.js`, `server/auth/authService.js`):** `crypto.scrypt` asíncrono conforme a la recomendación de [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) (`N = 131072`, `r = 8`, `p = 1`, `keylen = 64`, `maxmem = 256 MiB`, superando el requisito de OpenSSL `128 * N * r = 128 MiB` documentado en [Node.js Crypto](https://nodejs.org/api/crypto.html)) con salt aleatorio de 16 bytes por usuario, comparación mediante `crypto.timingSafeEqual()`, límite de tamaño (`8..128`) validado antes de `scrypt` en registro y login, y semáforo de concurrencia con cola acotada (`MAX_CONCURRENT_SCRYPT = 2`, `MAX_SCRYPT_QUEUE = 8`, respondiendo `503 AUTH_BUSY` si se satura). Mantiene compatibilidad de verificación con hashes previos `N = 16384` y los actualiza transparentemente a `N = 131072` al iniciar sesión (`needsPasswordRehash()`).
2. **Limitación de intentos (`server/auth/rateLimit.js`, `server/http/helpers.js`):** en entorno local (`TRUST_PROXY=false`), `getClientIp()` ignora `X-Forwarded-For` y usa `req.socket.remoteAddress`; el limitador purga entradas expiradas y acota el tamaño máximo del mapa (`maxTrackedKeys = 5000`).
3. **Sesiones (`server/auth/authService.js`):** tokens opacos criptográficos de 256 bits (`base64url`), almacenamiento exclusivo de su hash SHA-256, cookie `HttpOnly`, `SameSite=Lax`, `Secure` configurable (`COOKIE_SECURE=true` en HTTPS/producción), verificación explícita de `expiresAt > now` en cada petición, regeneración de sesión al iniciar sesión (anti-fijación) y revocación inmediata en `POST /api/auth/logout`.
4. **Protección CSRF (`server/http/helpers.js`):** validación de `Origin`/`Referer` contra `ALLOWED_ORIGIN` / `Host` en todas las operaciones mutadoras (`POST`, `PUT`, `DELETE`), más cabecera explícita `X-Requested-With: fetch` en `ApiClient.js`.
5. **Aislamiento y validación UML (`server/diagrams/diagramService.js`):** todas las consultas, actualizaciones y borrados filtran simultáneamente por `{ _id, ownerId }`; se reutiliza `parseAndValidateDiagramJson()` de `js/io/JsonSerializer.js` verificando el límite `2 MiB` sobre el JSON formateado (`JSON.stringify(..., null, 2)`) tras normalizar `document.name = title`.
6. **Concurrencia optimista:** `PUT /api/diagrams/:id` exige `expectedRevision` entero positivo (`400 INVALID_REVISION` si falta o es inválido) y retorna `409 REVISION_CONFLICT` si el diagrama fue actualizado en otra pestaña o sesión.
7. **Archivos estáticos (`server/http/staticFiles.js`):** lista blanca estricta (`index.html`, `css/*.css`, `js/**/*.js`), devolviendo `404` ante `.env`, `.git`, `server/`, `tests/`, `docs/`, `package.json` y traversal (`..`).

---

## 4. Portabilidad (Render + MongoDB Atlas)

- Toda la configuración depende de variables de entorno (`PORT`, `HOST`, `NODE_ENV`, `MONGODB_URI`, `MONGODB_DB_NAME`, `SESSION_TTL_HOURS`, `SESSION_COOKIE_NAME`, `COOKIE_SECURE`, `ALLOWED_ORIGIN`).
- El frontend utiliza exclusivamente rutas relativas (`/api/...`), por lo que funciona bajo el mismo origen tanto en local (`http://127.0.0.1:3000`) como detrás de TLS en Render (`COOKIE_SECURE=true` + URI `mongodb+srv://...` de MongoDB Atlas).
