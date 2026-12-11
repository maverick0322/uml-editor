/**
 * Limitador de intentos en memoria por ventana deslizante para proteger endpoints de autenticación.
 * Limpia entradas expiradas y acota el tamaño máximo del mapa para evitar crecimiento indefinido.
 */

export function createRateLimiter({ windowMs = 60_000, maxAttempts = 15, maxTrackedKeys = 5000 } = {}) {
  const buckets = new Map();

  function sweepExpired(now) {
    const cutoff = now - windowMs;
    for (const [trackedKey, timestamps] of buckets.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        buckets.delete(trackedKey);
      } else if (active.length !== timestamps.length) {
        buckets.set(trackedKey, active);
      }
    }
  }

  function check(key) {
    const now = Date.now();
    const cutoff = now - windowMs;

    if (buckets.size >= maxTrackedKeys) {
      sweepExpired(now);
      if (buckets.size >= maxTrackedKeys) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey !== undefined) {
          buckets.delete(oldestKey);
        }
      }
    }

    const recent = (buckets.get(key) || []).filter((ts) => ts > cutoff);

    if (recent.length >= maxAttempts) {
      const oldest = recent[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      buckets.set(key, recent);
      return { allowed: false, retryAfterSeconds };
    }

    recent.push(now);
    buckets.set(key, recent);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  function reset(key) {
    buckets.delete(key);
  }

  return { check, reset };
}
