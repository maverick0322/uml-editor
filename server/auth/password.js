/**
 * Utilidades criptográficas de contraseñas y validación estricta de credenciales.
 * Utiliza `crypto.scrypt` asíncrono con salt aleatorio de 16 bytes y comparación en tiempo constante.
 */

import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(crypto.scrypt);

export class ScryptBusyError extends Error {
  constructor(message = 'El servidor está procesando demasiadas operaciones de autenticación. Intenta nuevamente.') {
    super(message);
    this.status = 503;
    this.code = 'AUTH_BUSY';
  }
}

function createConcurrencyLimiter(initialMax = 2, initialMaxQueue = 8) {
  let maxConcurrent = initialMax;
  let maxQueueSize = initialMaxQueue;
  let active = 0;
  const queue = [];

  function setLimits({ maxConcurrent: nextMax, maxQueueSize: nextQueue }) {
    if (Number.isInteger(nextMax) && nextMax >= 1) {
      maxConcurrent = nextMax;
    }
    if (Number.isInteger(nextQueue) && nextQueue >= 0) {
      maxQueueSize = nextQueue;
    }
  }

  async function run(fn) {
    if (active >= maxConcurrent) {
      if (queue.length >= maxQueueSize) {
        throw new ScryptBusyError();
      }
      await new Promise((resolve) => queue.push(resolve));
    }
    active += 1;
    try {
      return await fn();
    } finally {
      active -= 1;
      const next = queue.shift();
      if (next) {
        next();
      }
    }
  }

  return { run, setLimits };
}

const scryptLimiter = createConcurrencyLimiter(2, 8);

export function setScryptLimits({ maxConcurrent, maxQueueSize }) {
  scryptLimiter.setLimits({ maxConcurrent, maxQueueSize });
}

export const SCRYPT_PARAMS = Object.freeze({
  N: 131072,
  r: 8,
  p: 1,
  keylen: 64,
  maxmem: 256 * 1024 * 1024
});

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;
export const MAX_EMAIL_LENGTH = 254;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Valida y normaliza un correo electrónico.
 *
 * @param {unknown} rawEmail
 * @returns {{ isValid: boolean, email?: string, error?: string }}
 */
export function validateAndNormalizeEmail(rawEmail) {
  if (typeof rawEmail !== 'string') {
    return { isValid: false, error: 'El correo electrónico debe ser una cadena de texto.' };
  }
  const normalized = rawEmail.trim().toLowerCase();
  if (normalized.length === 0 || normalized.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(normalized)) {
    return { isValid: false, error: 'El correo electrónico no tiene un formato válido.' };
  }
  return { isValid: true, email: normalized };
}

/**
 * Valida una contraseña en texto plano sin mutarla.
 *
 * @param {unknown} rawPassword
 * @returns {{ isValid: boolean, error?: string }}
 */
export function validatePassword(rawPassword) {
  if (typeof rawPassword !== 'string') {
    return { isValid: false, error: 'La contraseña debe ser una cadena de texto.' };
  }
  if (rawPassword.length < MIN_PASSWORD_LENGTH) {
    return {
      isValid: false,
      error: `La contraseña debe tener al menos ${MIN_PASSWORD_LENGTH} caracteres.`
    };
  }
  if (rawPassword.length > MAX_PASSWORD_LENGTH) {
    return {
      isValid: false,
      error: `La contraseña no puede superar ${MAX_PASSWORD_LENGTH} caracteres.`
    };
  }
  return { isValid: true };
}

/**
 * Genera un hash seguro `scrypt$N$r$p$saltHex$derivedHex`.
 *
 * @param {string} plainPassword
 * @returns {Promise<string>}
 */
export async function hashPassword(plainPassword) {
  const salt = crypto.randomBytes(16);
  const derived = await scryptLimiter.run(() =>
    scryptAsync(plainPassword, salt, SCRYPT_PARAMS.keylen, {
      N: SCRYPT_PARAMS.N,
      r: SCRYPT_PARAMS.r,
      p: SCRYPT_PARAMS.p,
      maxmem: SCRYPT_PARAMS.maxmem
    })
  );
  return `scrypt$${SCRYPT_PARAMS.N}$${SCRYPT_PARAMS.r}$${SCRYPT_PARAMS.p}$${salt.toString('hex')}$${Buffer.from(derived).toString('hex')}`;
}

/**
 * Verifica una contraseña contra su hash almacenado en tiempo constante.
 *
 * @param {string} plainPassword
 * @param {string} storedHash
 * @returns {Promise<boolean>}
 */
export async function verifyPassword(plainPassword, storedHash) {
  if (typeof plainPassword !== 'string' || typeof storedHash !== 'string') {
    return false;
  }
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false;
  }
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const saltHex = parts[4];
  const expectedHex = parts[5];

  if (
    !Number.isInteger(N) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    N < 16384 ||
    N > 131072 ||
    r < 1 ||
    r > 16 ||
    p < 1 ||
    p > 4 ||
    !saltHex ||
    !expectedHex
  ) {
    return false;
  }

  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(expectedHex, 'hex');
  if (salt.length === 0 || expected.length === 0) {
    return false;
  }

  const derived = await scryptLimiter.run(() =>
    scryptAsync(plainPassword, salt, expected.length, {
      N,
      r,
      p,
      maxmem: SCRYPT_PARAMS.maxmem
    })
  );
  const derivedBuf = Buffer.from(derived);
  if (derivedBuf.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(derivedBuf, expected);
}

/**
 * Indica si un hash `scrypt` almacenado utiliza parámetros inferiores a `SCRYPT_PARAMS`
 * y debe actualizarse de forma transparente al siguiente inicio de sesión exitoso.
 *
 * @param {string} storedHash
 * @returns {boolean}
 */
export function needsPasswordRehash(storedHash) {
  if (typeof storedHash !== 'string') {
    return false;
  }
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false;
  }
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) {
    return false;
  }
  return N < SCRYPT_PARAMS.N || r < SCRYPT_PARAMS.r || p < SCRYPT_PARAMS.p;
}
