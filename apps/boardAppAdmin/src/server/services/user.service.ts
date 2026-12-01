import { centralPool } from '../config/database.config.js';
import { getRedisClient } from '../config/redis.config.js';
import { hashBackupCode } from './two-factor.service.js';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';

interface CentralUserRow extends RowDataPacket {
  avatar_url: string | null;
  created_at: string;
  email: string;
  google_email: string | null;
  google_id: string | null;
  id: number;
  last_login_at: string | null;
  last_login_ip: string | null;
  password_hash: string | null;
  registration_ip: string | null;
  status: 'active' | 'disabled' | 'suspended';
  two_factor_enabled: number;
  updated_at: string;
  username: string;
  uuid: string;
}

interface UserPreferences {
  extended_alerts: boolean;
  high_contrast: boolean;
  language: string;
  reduce_motion: boolean;
  theme: string;
}

const DEFAULT_PREFERENCES: UserPreferences = {
  extended_alerts: false,
  high_contrast: false,
  language: 'es',
  reduce_motion: false,
  theme: 'light',
};

async function invalidateUserCache(userId: number): Promise<void> {
  try {
    const redis = getRedisClient();
    await redis.del(
      `user:cache:${userId}`,
      `user:cache:board_app_template:${userId}`,
      `user:cache:board_app_admin:${userId}`,
      `admin:access:${userId}`
    );
  } catch {}
}

async function findUserByEmail(email: string): Promise<CentralUserRow | null> {
  const [rows] = await centralPool.execute<CentralUserRow[]>(
    'SELECT * FROM users WHERE email = ? LIMIT 1',
    [email.toLowerCase().trim()]
  );
  return rows[0] || null;
}

async function findUserById(id: number): Promise<CentralUserRow | null> {
  const [rows] = await centralPool.execute<CentralUserRow[]>(
    'SELECT * FROM users WHERE id = ? LIMIT 1',
    [id]
  );
  return rows[0] || null;
}

async function findUserByGoogleId(googleId: string): Promise<CentralUserRow | null> {
  const [rows] = await centralPool.execute<CentralUserRow[]>(
    'SELECT * FROM users WHERE google_id = ? LIMIT 1',
    [googleId]
  );
  return rows[0] || null;
}

async function linkGoogleAccount(
  userId: number,
  googleId: string,
  googleEmail: string
): Promise<void> {
  await centralPool.execute(
    'UPDATE users SET google_id = ?, google_email = ? WHERE id = ?',
    [googleId, googleEmail.toLowerCase().trim(), userId]
  );
  await invalidateUserCache(userId);
}

async function updateUserPassword(
  userId: number,
  passwordHash: string
): Promise<void> {
  await centralPool.execute(
    'UPDATE users SET password_hash = ? WHERE id = ?',
    [passwordHash, userId]
  );
  try {
    const redis = getRedisClient();
    await redis.set(`user:session_revoked:${userId}`, Date.now(), 'EX', 7 * 24 * 3600);
  } catch {}
  await invalidateUserCache(userId);
}

async function updateUserLastLogin(
  userId: number,
  ip: string
): Promise<void> {
  await centralPool.execute(
    'UPDATE users SET last_login_ip = ?, last_login_at = CURRENT_TIMESTAMP WHERE id = ?',
    [ip, userId]
  );
}

async function getUser2FASecret(userId: number): Promise<{
  two_factor_enabled: boolean;
  two_factor_recovery_codes: string | null;
  two_factor_secret: string | null;
} | null> {
  const [rows] = await centralPool.execute<RowDataPacket[]>(
    'SELECT two_factor_enabled, two_factor_secret, two_factor_recovery_codes FROM users WHERE id = ? LIMIT 1',
    [userId]
  );
  if (rows.length === 0) return null;
  return {
    two_factor_enabled: Boolean(rows[0].two_factor_enabled),
    two_factor_recovery_codes: rows[0].two_factor_recovery_codes || null,
    two_factor_secret: rows[0].two_factor_secret || null,
  };
}

async function verifyAndConsumeBackupCode(userId: number, inputCode: string): Promise<boolean> {
  const conn = await centralPool.getConnection();
  try {
    await conn.beginTransaction();

    const [rows] = await conn.execute<RowDataPacket[]>(
      'SELECT two_factor_recovery_codes FROM users WHERE id = ? FOR UPDATE',
      [userId]
    );

    if (rows.length === 0 || !rows[0].two_factor_recovery_codes) {
      await conn.rollback();
      return false;
    }

    let codes: string[] = [];
    try {
      codes = JSON.parse(rows[0].two_factor_recovery_codes);
    } catch {
      await conn.rollback();
      return false;
    }

    const hashed = hashBackupCode(inputCode);
    const index = codes.indexOf(hashed);
    if (index === -1) {
      await conn.rollback();
      return false;
    }

    codes.splice(index, 1);
    await conn.execute<ResultSetHeader>(
      'UPDATE users SET two_factor_recovery_codes = ? WHERE id = ?',
      [JSON.stringify(codes), userId]
    );

    await conn.commit();
    await invalidateUserCache(userId);
    return true;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function getUserPreferences(userId: number): Promise<UserPreferences> {
  const [rows] = await centralPool.execute<RowDataPacket[]>(
    'SELECT theme, language, reduce_motion, high_contrast, extended_alerts FROM user_preferences WHERE user_id = ? LIMIT 1',
    [userId]
  );
  if (!rows[0]) {
    return { ...DEFAULT_PREFERENCES };
  }
  return {
    extended_alerts: Boolean(rows[0].extended_alerts),
    high_contrast: Boolean(rows[0].high_contrast),
    language: rows[0].language || DEFAULT_PREFERENCES.language,
    reduce_motion: Boolean(rows[0].reduce_motion),
    theme: rows[0].theme || DEFAULT_PREFERENCES.theme,
  };
}

export {
  DEFAULT_PREFERENCES,
  findUserByEmail,
  findUserByGoogleId,
  findUserById,
  getUser2FASecret,
  getUserPreferences,
  invalidateUserCache,
  linkGoogleAccount,
  updateUserLastLogin,
  updateUserPassword,
  verifyAndConsumeBackupCode
};

export type {
  CentralUserRow,
  UserPreferences
};
