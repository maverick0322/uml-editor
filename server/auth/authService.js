/**
 * Servicio de autenticación y gestión de sesiones opacas almacenadas en MongoDB.
 */

import crypto from 'node:crypto';
import { COLLECTIONS } from '../db/mongoClient.js';
import {
  hashPassword,
  needsPasswordRehash,
  validateAndNormalizeEmail,
  validatePassword,
  verifyPassword
} from './password.js';

export class AuthError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * Genera un token opaco aleatorio (32 bytes en base64url) y su hash SHA-256 hexadecimal.
 */
export function generateSessionTokenPair() {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(rawToken);
  return { rawToken, tokenHash };
}

/**
 * Calcula el hash SHA-256 hexadecimal de un token de sesión.
 *
 * @param {string} rawToken
 * @returns {string}
 */
export function hashSessionToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

function toPublicUser(userDoc) {
  return {
    id: userDoc._id.toHexString(),
    email: userDoc.email,
    createdAt: userDoc.createdAt.toISOString()
  };
}

/**
 * Crea el servicio de cuentas y sesiones sobre una instancia `Db` de MongoDB.
 *
 * @param {{ db: import('mongodb').Db, sessionTtlMs: number }} deps
 */
export function createAuthService({ db, sessionTtlMs }) {
  const usersCol = db.collection(COLLECTIONS.users);
  const sessionsCol = db.collection(COLLECTIONS.sessions);

  async function issueSession(userId) {
    const { rawToken, tokenHash } = generateSessionTokenPair();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + sessionTtlMs);
    await sessionsCol.insertOne({
      userId,
      tokenHash,
      createdAt: now,
      expiresAt
    });
    return { token: rawToken, expiresAt };
  }

  async function register({ email, password }) {
    const emailCheck = validateAndNormalizeEmail(email);
    if (!emailCheck.isValid) {
      throw new AuthError(400, 'INVALID_EMAIL', emailCheck.error);
    }
    const passwordCheck = validatePassword(password);
    if (!passwordCheck.isValid) {
      throw new AuthError(400, 'INVALID_PASSWORD', passwordCheck.error);
    }

    const passwordHash = await hashPassword(password);
    const now = new Date();
    const doc = {
      email: emailCheck.email,
      passwordHash,
      createdAt: now
    };

    try {
      const insertRes = await usersCol.insertOne(doc);
      const userDoc = { ...doc, _id: insertRes.insertedId };
      const { token, expiresAt } = await issueSession(insertRes.insertedId);
      return { user: toPublicUser(userDoc), token, expiresAt };
    } catch (error) {
      if (error && error.code === 11000) {
        throw new AuthError(409, 'EMAIL_ALREADY_EXISTS', 'Ya existe una cuenta registrada con ese correo electrónico.');
      }
      throw error;
    }
  }

  async function login({ email, password }) {
    const emailCheck = validateAndNormalizeEmail(email);
    const passwordCheck = validatePassword(password);
    if (!emailCheck.isValid || !passwordCheck.isValid) {
      throw new AuthError(400, 'INVALID_CREDENTIALS_FORMAT', 'Debe proporcionar un correo electrónico y una contraseña válidos.');
    }

    const userDoc = await usersCol.findOne({ email: emailCheck.email });
    if (!userDoc) {
      throw new AuthError(401, 'INVALID_CREDENTIALS', 'Credenciales inválidas.');
    }

    const ok = await verifyPassword(password, userDoc.passwordHash);
    if (!ok) {
      throw new AuthError(401, 'INVALID_CREDENTIALS', 'Credenciales inválidas.');
    }

    if (needsPasswordRehash(userDoc.passwordHash)) {
      const upgradedHash = await hashPassword(password);
      await usersCol.updateOne(
        { _id: userDoc._id },
        { $set: { passwordHash: upgradedHash } }
      );
    }

    // Siempre emite una nueva sesión para prevenir fijación de sesión
    const { token, expiresAt } = await issueSession(userDoc._id);
    return { user: toPublicUser(userDoc), token, expiresAt };
  }

  async function getSessionUser(rawToken) {
    if (typeof rawToken !== 'string' || rawToken.trim().length === 0) {
      return null;
    }

    const tokenHash = hashSessionToken(rawToken);
    const session = await sessionsCol.findOne({ tokenHash });
    if (!session) {
      return null;
    }

    const now = new Date();
    if (!(session.expiresAt instanceof Date) || session.expiresAt.getTime() <= now.getTime()) {
      await sessionsCol.deleteOne({ _id: session._id });
      return null;
    }

    const userDoc = await usersCol.findOne({ _id: session.userId });
    if (!userDoc) {
      await sessionsCol.deleteOne({ _id: session._id });
      return null;
    }

    return {
      userId: userDoc._id,
      user: toPublicUser(userDoc)
    };
  }

  async function logout(rawToken) {
    if (typeof rawToken !== 'string' || rawToken.trim().length === 0) {
      return false;
    }
    const tokenHash = hashSessionToken(rawToken);
    const res = await sessionsCol.deleteOne({ tokenHash });
    return res.deletedCount > 0;
  }

  return {
    register,
    login,
    getSessionUser,
    logout
  };
}
