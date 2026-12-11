# Informe de Incremento — UML-08 (con UML-08-FIX y UML-08-FIX2): Autenticación, Sesiones y Persistencia en MongoDB

**Estado técnico recomendado:** **PARTIAL** *(82/82 pruebas automatizadas PASS — incluidas las 63 pruebas base, 11 de backend/integración real con MongoDB 8.0 y 8 de integración cliente; verificación interactiva en navegador real `NOT_RUN` tras este refinamiento de usabilidad; pendiente de auditoría independiente).*

---

## 0. Cierre y Simplificación en UML-08-FIX2

1. **Aislamiento entre cuentas tras expiración (`401`) o cambio de sesión:** `CloudSessionController.js` registra `lastPrivateOwnerId` y purga automáticamente el documento privado e historial si otra cuenta inicia sesión después de una expiración; además envía `X-Expected-User-Id` en mutaciones (`ApiClient.js`) para que `server/app.js` rechace con `409 SESSION_USER_MISMATCH` antes de escribir en MongoDB.
2. **Apertura asíncrona segura y bloqueo de UI:** `openCloudDiagram()` comprueba si el usuario editó el lienzo durante la espera de red y aborta sin sobrescribir cambios locales; `syncCloudUi()` deshabilita controles de cambio de documento mientras `isBusy` es verdadero.
3. **Consistencia de título con `Undo`/`Redo`:** `Editor._executeRecordedMutation()` preserva el título confirmado (`name`) al aplicar instantáneas `Undo`/`Redo`.
4. **Cola criptográfica acotada:** `server/auth/password.js` limita simultaneidad y tamaño máximo de cola (`MAX_CONCURRENT_SCRYPT = 2`, `MAX_SCRYPT_QUEUE = 8`), rechazando ráfagas excedentes con `503 AUTH_BUSY` + `Retry-After: 2`.
5. **Reconciliación documental:** actualizados `README.md`, `docs/openapi.yaml`, `docs/AUTH-PERSISTENCE-DESIGN.md`, `docs/ROADMAP.md` y `REPORT-UML-08.md`.
6. **Refinamiento de usabilidad (`/?diagram=ID` y `<dialog>` unificado):**
   - `js/ui/UrlDiagramState.js` + `restoreInitialSessionAndDiagram()` en `js/main.js` sincronizan la URL (`/?diagram=ID`) mediante `URL`, `URLSearchParams` y `history.replaceState` al abrir o guardar, restauran primero la sesión y luego la última versión persistida al recargar, y limpian `?diagram=` al crear/cargar ejemplo/importar JSON/cerrar sesión o ante error `404`/`401` (sin autosave ni cambios en MongoDB/API).
   - `createConfirmDialogController()` + `<dialog id="confirm-action-dialog">` en `index.html`, `css/editor.css` y `js/main.js` sustituyen por completo `window.confirm()` para confirmaciones de eliminación y descarte de cambios, manteniendo navegación por teclado (`Escape`, `Tab`) y restauración de foco.

---

## 1. Hallazgos de Auditoría Resueltos en UML-08-FIX (H-01 a H-05)

| Hallazgo | Causa raíz demostrada | Resolución implementada |
| --- | --- | --- |
| **H-01 (Privacidad y cierre de sesión)** | `logout()` conservaba el documento privado e historial en el editor y limpiaba el usuario dentro de `finally` aunque fallara la petición al servidor. | `CloudSessionController.logout()` espera confirmación de `apiClient.logout()`; si falla (no 401), informa error sin cerrar sesión. Si se confirma, incrementa épocas, purga usuario/listado/metadatos/tabla DOM (`#my-diagrams-tbody`) y reinicia el editor con un lienzo vacío limpio (limpiando `CommandHistory` y selección). Ante `401` expirado/revocado, limpia identidad manteniendo el documento para descarga JSON local. |
| **H-02 (Condiciones de carrera asíncronas)** | Guardados/aperturas concurrentes podían sobrescribir `isDirty` o asociar el ID persistente de una respuesta tardía a otro documento o sesión. | Estrategia basada en `sessionEpoch`, `documentEpoch` e `inFlightCount` en `CloudSessionController.js`: bloquea operaciones incompatibles simultáneas (y botones de confirmación en `js/main.js`), descarta respuestas obsoletas si cambió la época de sesión o documento, y marca como limpia únicamente la instantánea serializada enviada al servidor (`lastCleanSerialized`), conservando `isDirty = true` para ediciones posteriores en vuelo. |
| **H-03 (Rate limiting y consumo `scrypt`)** | `getClientIp()` confiaba en `X-Forwarded-For` sin proxy; `login()` no acotaba longitud máxima de contraseña antes de `scrypt`; el limitador no purgaba entradas expiradas ni acotaba `scrypt` concurrentes. | `getClientIp(req, { trustProxy })` ignora `X-Forwarded-For` salvo `TRUST_PROXY=true`; `rateLimit.js` purga expirados y acota mapa (`5000` claves); `login()` valida longitud (`8..128`) antes de `scrypt`; `password.js` limita operaciones `scrypt` simultáneas (`MAX_CONCURRENT_SCRYPT = 2`). |
| **H-04 (Consistencia de título, concurrencia y 2 MiB)** | `PUT` permitía omitir `expectedRevision`; el título confirmado no se sincronizaba en el editor sin recarga; el límite de 2 MiB en servidor medía JSON compacto en lugar de formateado. | `expectedRevision` entero positivo obligatorio en `PUT /api/diagrams/:id` (`400 INVALID_REVISION` si falta/inválido, `409 REVISION_CONFLICT` si obsoleto); `DiagramModel.setDocumentName()` / `Editor.setDocumentName()` actualizan el título conservando `CommandHistory`; servidor y cliente validan `<= 2 MiB` sobre el JSON formateado (`JSON.stringify(..., null, 2)`) tras normalizar el título. |
| **H-05 (CSS `[hidden]` y documentación)** | `.btn { display: inline-flex }` anulaba el atributo HTML `hidden` en controles privados de invitados. | Añadida regla `[hidden] { display: none !important; }` en `css/editor.css` (excepción documentada por `GEMINI.md` §6), limpieza DOM en `bindCloudControls()` y actualización de `docs/openapi.yaml`, `docs/AUTH-PERSISTENCE-DESIGN.md`, `docs/ROADMAP.md` y `REPORT-UML-08.md`. |

---

## 2. Arquitectura, Decisiones Técnicas y Modelo MongoDB

1. **`node:http` frente a Express (`DP-09`):** `node:http` nativo (`server/app.js`) sin dependencias HTTP adicionales, con streaming body cap (`maxHttpBodyBytes = 2_300_000`), lista blanca de estáticos y verificación CSRF.
2. **Contraseñas (`DP-10`, OWASP):** `crypto.scrypt` asíncrono (`N = 131072`, `r = 8`, `p = 1`, `keylen = 64`, `maxmem = 256 MiB`) con salt de 16 bytes, `crypto.timingSafeEqual()`, compatibilidad y migración transparente desde `N = 16384`.
3. **Base de datos `uml_editor` e índices (`server/db/mongoClient.js`):**
   - `users`: índice único `{ email: 1 }`.
   - `sessions`: `{ tokenHash: 1 }` único, TTL `{ expiresAt: 1 }` (`expireAfterSeconds: 0`), `{ userId: 1 }`.
   - `diagrams`: `{ ownerId: 1, updatedAt: -1 }`.

---

## 3. Resultados de Pruebas (Diferenciados por Tipo)

- **Comando ejecutado:** `npm test` (`node --test tests/*.test.js`)
- **Resultado global:** **82/82 PASS** (`0` fallos, `0` omitidas, duración `3936.9765 ms`):
  1. **Pruebas unitarias y núcleo UML (63/63 PASS):** `diagram-model.test.js` (11), `uml-02-interactions.test.js` (9), `uml-03-relationships.test.js` (6), `uml-04-use-case.test.js` (6), `uml-05-deployment.test.js` (9), `uml-06-cross-cutting.test.js` (9), `UML-06-INDEPENDENT-REGRESSIONS.test.js` (2), `es-module-integrity.test.js` (`MOD-01`, 1), `uml-07-audit.test.js` (5), `uml-07-fix-accessibility.test.js` (5).
  2. **Pruebas HTTP reales contra MongoDB 8.0 (`uml_editor_test_*`, 11/11 PASS):**
     - `tests/server-auth.test.js` (`AUTH-01`–`AUTH-06`, 6/6 PASS): incluye `scrypt` OWASP (`hash=256.63ms`, `verify=262.45ms`), migración transparente `N=16384→131072`, rechazo de `X-Forwarded-For` falsificado, contraseñas `> 128` chars antes de `scrypt` y cola acotada `503 AUTH_BUSY` (`AUTH-06`).
     - `tests/server-diagrams-security.test.js` (`PERSIST-01`, `SEC-01`, `PERSIST-03`, `SEC-02`, 4/4 PASS): CRUD, aislamiento IDOR/BOLA, `expectedRevision` obligatorio (`400`/`409`), frontera `2 MiB` en JSON formateado con Unicode (`413`), `X-Expected-User-Id` (`409 SESSION_USER_MISMATCH`), CSRF (`403`), NoSQL (`400`) y bloqueo de archivos privados (`404`).
     - `tests/server-persistence-restart.test.js` (`PERSIST-02`, 1/1 PASS): recuperación tras reinicio de servidor Node.js y nueva conexión MongoDB.
  3. **Pruebas simuladas de integración frontend (`tests/frontend-cloud-integration.test.js`, 8/8 PASS):** `FE-CLOUD-01`–`FE-CLOUD-08` con cliente API controlado (carreras con respuestas diferidas, aislamiento tras `401` + cambio de cuenta, apertura asíncrona sin sobrescritura, título consistente con `Undo`/`Redo`, recuperación por URL `/?diagram=ID`, `<dialog>` de confirmación con cero `window.confirm`, purga en logout y `[hidden]`).
  4. **Reinicio real de contenedor MongoDB (`docker compose restart mongo`):** verificado previamente en `uml_editor_test_restart` (`users: 1`, diagrama `"Arquitectura Persistente"` intacto).
  5. **Verificación interactiva en navegador real:** **`NOT_RUN`** en este entorno.

---

## 4. Instrucciones de Ejecución Local y Reproducción

1. `Copy-Item .env.example .env`
2. `docker compose up -d --wait`
3. `npm install`
4. `npm start` → abrir `http://127.0.0.1:3000`
5. Suite completa: `npm test` | Solo pruebas con MongoDB real: `npm run test:server`
6. Detener conservando datos: `docker compose stop` | Reiniciar: `docker compose up -d --wait`

---

## 5. Procedimiento de Comprobación Manual en Navegador (`UML-08-FIX`)

1. Abrir `http://127.0.0.1:3000` como invitado: confirmar que **Guardar diagrama**, **Guardar copia**, **Mis diagramas** y **Cerrar sesión** están ocultos (`display: none`) y no reciben foco con `Tab`.
2. Registrar/iniciar sesión: comprobar visibilidad de botones privados, recarga (`F5`) manteniendo sesión y apertura de **Mis diagramas**.
3. Guardar diagrama con título personalizado: comprobar que el título del lienzo (`#canvas-document-title`) se actualiza al nombre guardado y `Deshacer` sigue funcionando.
4. Editar el diagrama, pulsar **Cerrar sesión** y confirmar: comprobar que el lienzo queda vacío, `Deshacer` deshabilitado, controles privados ocultos y tabla de **Mis diagramas** limpia.
5. Probar fallo de red al cerrar sesión (deteniendo el servidor Node.js): comprobar error explícito sin falso cambio a invitado.

---

## 6. Riesgos Residuales

- **Verificación en navegador real:** pendiente de ejecución (`NOT_RUN` en este entorno).
- **Rate limiter en memoria:** válido para instancia única local; multi-instancia requeriría almacén compartido.
- **Certificación WCAG 2.2 AA:** no se declara conformidad integral hasta auditar visualmente los nuevos diálogos en navegador.
