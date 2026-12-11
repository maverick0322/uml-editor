/**
 * Utilidades puras para sincronizar el identificador del diagrama activo en la URL (`/?diagram=ID`)
 * empleando exclusivamente las APIs nativas `URL`, `URLSearchParams` y History API (`replaceState`).
 */

export const DIAGRAM_QUERY_PARAM = 'diagram';

/**
 * Lee el parámetro `?diagram=` desde una URL completa.
 *
 * @param {string} href
 * @returns {string | null}
 */
export function readDiagramIdFromUrl(href) {
  if (typeof href !== 'string' || href.trim().length === 0) {
    return null;
  }
  try {
    const parsed = new URL(href);
    const raw = parsed.searchParams.get(DIAGRAM_QUERY_PARAM);
    if (typeof raw !== 'string') {
      return null;
    }
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

/**
 * Construye la ruta relativa (`pathname + search + hash`) estableciendo o retirando `?diagram=`.
 *
 * @param {string} href
 * @param {string | null | undefined} diagramId
 * @returns {string | null}
 */
export function buildUrlWithDiagramId(href, diagramId) {
  if (typeof href !== 'string' || href.trim().length === 0) {
    return null;
  }
  try {
    const parsed = new URL(href);
    const trimmed = typeof diagramId === 'string' ? diagramId.trim() : '';
    if (trimmed.length > 0) {
      parsed.searchParams.set(DIAGRAM_QUERY_PARAM, trimmed);
    } else {
      parsed.searchParams.delete(DIAGRAM_QUERY_PARAM);
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}

/**
 * Actualiza la barra de direcciones mediante `history.replaceState` sin recargar la página.
 *
 * @param {string | null | undefined} diagramId
 * @param {{ locationObj?: Location, historyObj?: History }} [options]
 * @returns {boolean}
 */
export function syncDiagramIdInUrl(
  diagramId,
  { locationObj = globalThis.location, historyObj = globalThis.history } = {}
) {
  if (!locationObj || typeof locationObj.href !== 'string' || !historyObj || typeof historyObj.replaceState !== 'function') {
    return false;
  }
  const currentRelative = `${locationObj.pathname || '/'}${locationObj.search || ''}${locationObj.hash || ''}`;
  const nextRelative = buildUrlWithDiagramId(locationObj.href, diagramId);
  if (!nextRelative || nextRelative === currentRelative) {
    return false;
  }
  historyObj.replaceState(null, '', nextRelative);
  return true;
}
