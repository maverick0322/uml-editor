/**
 * Cliente HTTP ligero para las APIs REST de autenticación y persistencia (`/api/*`).
 * Utiliza rutas relativas y `credentials: 'same-origin'` para enviar cookies `HttpOnly`.
 */

export class ApiError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * Crea un cliente HTTP desacoplado e inyectable (facilita pruebas unitarias y de integración).
 *
 * @param {{ fetchImpl?: typeof fetch }} [options]
 */
export function createApiClient({ fetchImpl = globalThis.fetch } = {}) {
  async function request(path, { method = 'GET', body = undefined, expectedUserId = undefined } = {}) {
    if (typeof fetchImpl !== 'function') {
      throw new ApiError(0, 'FETCH_UNAVAILABLE', 'El navegador no soporta fetch().');
    }

    const headers = {
      'X-Requested-With': 'fetch'
    };
    if (expectedUserId) {
      headers['X-Expected-User-Id'] = String(expectedUserId);
    }
    const init = {
      method,
      credentials: 'same-origin',
      headers
    };

    if (body !== undefined) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      init.body = JSON.stringify(body);
    }

    let response;
    try {
      response = await fetchImpl(path, init);
    } catch (error) {
      throw new ApiError(
        0,
        'NETWORK_ERROR',
        `No se pudo contactar con el servidor (${error instanceof Error ? error.message : String(error)}).`
      );
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const msg = (payload && payload.error) || `Error HTTP ${response.status}.`;
      const code = (payload && payload.code) || `HTTP_${response.status}`;
      throw new ApiError(response.status, code, msg, payload && payload.details);
    }

    return payload;
  }

  return {
    register: (email, password) =>
      request('/api/auth/register', { method: 'POST', body: { email, password } }),
    login: (email, password) =>
      request('/api/auth/login', { method: 'POST', body: { email, password } }),
    logout: () => request('/api/auth/logout', { method: 'POST' }),
    getSession: () => request('/api/auth/me', { method: 'GET' }),
    listDiagrams: () => request('/api/diagrams', { method: 'GET' }),
    createDiagram: ({ title, document, expectedUserId }) =>
      request('/api/diagrams', { method: 'POST', body: { title, document }, expectedUserId }),
    getDiagram: (id) => request(`/api/diagrams/${encodeURIComponent(id)}`, { method: 'GET' }),
    updateDiagram: (id, { title, document, expectedRevision, expectedUserId }) =>
      request(`/api/diagrams/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: { title, document, expectedRevision },
        expectedUserId
      }),
    deleteDiagram: (id, { expectedUserId } = {}) =>
      request(`/api/diagrams/${encodeURIComponent(id)}`, { method: 'DELETE', expectedUserId })
  };
}
