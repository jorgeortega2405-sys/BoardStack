import { addAccountToSession } from '../services/auth.service.js';
import { config } from '../config/env.config.js';
import { create2FALoginTicket } from '../services/two-factor.service.js';
import crypto from 'crypto';
import {
  findUserByEmail,
  findUserByGoogleId,
  linkGoogleAccount,
  updateUserLastLogin,
} from '../services/user.service.js';
import { getAdminAccessSummary, recordAdminAuditLog } from '../services/admin-rbac.service.js';
import { getClientIp } from '../utils/ip.util.js';
import { logger } from '../utils/logger.js';
import type { Request, Response } from 'express';
import { sanitizeUser } from '../utils/user.util.js';

interface GoogleAuthStatePayload {
  nonce: string;
  redirect: string;
  timestamp: number;
}

function isValidRedirect(url: unknown): url is string {
  return typeof url === 'string' && url.startsWith('/') && !url.startsWith('//') && !url.includes('\\');
}

function parseVerifiedState(state: unknown): GoogleAuthStatePayload | null {
  if (!state || typeof state !== 'string') return null;
  const [serialized, signature] = state.split('.');
  if (!serialized || !signature) return null;

  const expectedSignature = crypto.createHmac('sha256', config.sessionSecret).update(serialized).digest('hex');
  if (
    signature.length !== expectedSignature.length ||
    !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSignature))
  ) {
    logger.auth.warn('[AdminGoogleAuth] Invalid state signature');
    return null;
  }

  try {
    return JSON.parse(Buffer.from(serialized, 'base64url').toString('utf8')) as GoogleAuthStatePayload;
  } catch {
    return null;
  }
}

function isSecureOAuthCookie(): boolean {
  return (
    config.nodeEnv === 'production' &&
    !config.appUrl.startsWith('http://localhost') &&
    !config.appUrl.startsWith('http://127.0.0.1')
  );
}

const OAUTH_NONCE_COOKIE = 'boardstack_oauth_nonce';

async function initiateGoogleAuth(req: Request, res: Response): Promise<void> {
  try {
    const redirect = isValidRedirect(req.query.redirect) ? req.query.redirect : '/';
    const statePayload: GoogleAuthStatePayload = {
      nonce: crypto.randomBytes(16).toString('hex'),
      redirect,
      timestamp: Date.now(),
    };
    const serialized = Buffer.from(JSON.stringify(statePayload)).toString('base64url');
    const signature = crypto.createHmac('sha256', config.sessionSecret).update(serialized).digest('hex');
    const state = `${serialized}.${signature}`;

    res.cookie(OAUTH_NONCE_COOKIE, statePayload.nonce, {
      httpOnly: true,
      maxAge: 15 * 60 * 1000,
      path: '/',
      sameSite: 'lax',
      secure: isSecureOAuthCookie(),
    });

    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('client_id', config.googleOAuth.clientId);
    authUrl.searchParams.set('redirect_uri', config.googleOAuth.callbackUrl);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', 'openid email profile');
    authUrl.searchParams.set('prompt', 'select_account');
    authUrl.searchParams.set('state', state);

    res.redirect(authUrl.toString());
  } catch (err) {
    logger.auth.error('[AdminGoogleAuth] Error initiating Google OAuth:', err);
    res.redirect('/login?error=google_failed');
  }
}

async function handleGoogleCallback(req: Request, res: Response): Promise<void> {
  try {
    const { code, state } = req.query;
    const cookieNonce = typeof req.cookies?.[OAUTH_NONCE_COOKIE] === 'string' ? req.cookies[OAUTH_NONCE_COOKIE] : '';
    res.clearCookie(OAUTH_NONCE_COOKIE, {
      httpOnly: true,
      path: '/',
      sameSite: 'lax',
      secure: isSecureOAuthCookie(),
    });

    const statePayload = parseVerifiedState(state);

    if (req.query.error) {
      res.redirect('/login?error=google_denied');
      return;
    }

    const hasValidNonce =
      Boolean(statePayload?.nonce) &&
      cookieNonce.length > 0 &&
      cookieNonce.length === statePayload!.nonce.length &&
      crypto.timingSafeEqual(Buffer.from(cookieNonce), Buffer.from(statePayload!.nonce));

    if (!statePayload || !hasValidNonce || !code || typeof code !== 'string') {
      res.redirect('/login?error=invalid_oauth');
      return;
    }

    if (Date.now() - statePayload.timestamp > 15 * 60 * 1000) {
      res.redirect('/login?error=oauth_timeout');
      return;
    }

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      body: new URLSearchParams({
        client_id: config.googleOAuth.clientId,
        client_secret: config.googleOAuth.clientSecret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: config.googleOAuth.callbackUrl,
      }),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      method: 'POST',
    });

    if (!tokenRes.ok) {
      res.redirect('/login?error=google_token_failed');
      return;
    }

    const tokens = (await tokenRes.json()) as { access_token?: string };
    if (!tokens.access_token) {
      res.redirect('/login?error=google_token_failed');
      return;
    }

    const profileRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });

    if (!profileRes.ok) {
      res.redirect('/login?error=google_failed');
      return;
    }

    const profile = (await profileRes.json()) as {
      email?: string;
      email_verified?: boolean;
      sub?: string;
    };

    if (!profile.sub || !profile.email || profile.email_verified !== true) {
      res.redirect('/login?error=google_failed');
      return;
    }

    const googleId = String(profile.sub);
    const googleEmail = profile.email.toLowerCase().trim();
    const clientIp = getClientIp(req);

    let userRow = await findUserByGoogleId(googleId);
    if (!userRow) {
      userRow = await findUserByEmail(googleEmail);
      if (userRow) {
        if (!userRow.google_id) {
          await linkGoogleAccount(userRow.id, googleId, googleEmail);
          userRow.google_id = googleId;
          userRow.google_email = googleEmail;
        } else if (userRow.google_id !== googleId) {
          res.redirect('/login?error=oauth_conflict');
          return;
        }
      }
    }

    if (!userRow || userRow.status !== 'active') {
      res.redirect('/login?error=admin_access_denied');
      return;
    }

    const adminContext = await getAdminAccessSummary(userRow.id, true);
    if (!adminContext.hasAdminAccess) {
      logger.auth.warn(`[AdminGoogleAuth] Denied non-admin Google login for user ID ${userRow.id}`);
      res.redirect('/login?error=admin_access_denied');
      return;
    }

    if (userRow.two_factor_enabled) {
      const ticket = create2FALoginTicket(userRow.id);
      res.redirect(`/login?requires2FA=true&tempToken=${encodeURIComponent(ticket)}`);
      return;
    }

    const roles = Array.from(new Set(adminContext.accessibleScopes.flatMap((s) => s.roles))).sort();
    const permissions = Array.from(new Set(adminContext.accessibleScopes.flatMap((s) => s.permissions))).sort();
    const user = sanitizeUser({ ...userRow, permissions, roles });

    void updateUserLastLogin(user.id, clientIp);
    await recordAdminAuditLog({
      action: 'admin.login',
      actorUserId: user.id,
      details: { method: 'google_oauth' },
      ipAddress: clientIp,
      resourceId: String(user.id),
      resourceType: 'session',
      targetUserId: user.id,
    });
    await addAccountToSession(res, req, user);

    const target = isValidRedirect(statePayload.redirect) ? statePayload.redirect : '/';
    res.redirect(target);
  } catch (err) {
    logger.auth.error('[AdminGoogleAuth] Error in callback handler:', err);
    res.redirect('/login?error=google_failed');
  }
}

export {
  handleGoogleCallback,
  initiateGoogleAuth
};
