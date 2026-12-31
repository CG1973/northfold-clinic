import crypto from 'crypto';
import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  evaluateMasterBootstrapChecks,
  normalizeAndValidateClinicId,
  verifyFirebaseIdToken,
} from './server/firebaseTokenVerifier';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

// Load non-secret Firebase project/database identifiers (never loads service-account keys)
const firebaseAppletConfig = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'firebase-applet-config.json'), 'utf8')
) as { projectId?: string; firestoreDatabaseId?: string };
const FIREBASE_PROJECT_ID = String(firebaseAppletConfig.projectId || '').trim();
const FIRESTORE_DATABASE_ID = String(firebaseAppletConfig.firestoreDatabaseId || '(default)').trim();

// Simple in-memory sliding-window rate limiter for auth mapping endpoint
const attemptBuckets = new Map<string, number[]>();
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_ATTEMPTS = 10;

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  if (attemptBuckets.size > 500) {
    for (const [key, list] of attemptBuckets.entries()) {
      const fresh = list.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
      if (fresh.length === 0) attemptBuckets.delete(key);
      else attemptBuckets.set(key, fresh);
    }
  }
  const timestamps = (attemptBuckets.get(ip) || []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  if (timestamps.length >= RATE_LIMIT_MAX_ATTEMPTS) {
    attemptBuckets.set(ip, timestamps);
    return true;
  }
  timestamps.push(now);
  attemptBuckets.set(ip, timestamps);
  return false;
}

function timingSafeMatch(input: string, target: string): boolean {
  const a = crypto.createHash('sha256').update(input.trim().toLowerCase(), 'utf8').digest();
  const b = crypto.createHash('sha256').update(target.trim().toLowerCase(), 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // Check whether a Firebase Hosting origin (*.web.app / *.firebaseapp.com) is actually live
  app.get('/api/hosting-status', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      res.status(400).json({ error: 'Valid URL is required.' });
      return;
    }

    const hostname = parsed.hostname.toLowerCase();
    const isFirebaseHostingHost =
      parsed.protocol === 'https:' &&
      (/^[a-z0-9-]+\.web\.app$/.test(hostname) || /^[a-z0-9-]+\.firebaseapp\.com$/.test(hostname));

    if (!isFirebaseHostingHost) {
      res.status(400).json({
        error: 'Only HTTPS *.web.app or *.firebaseapp.com Firebase Hosting URLs can be probed.',
      });
      return;
    }

    const originUrl = parsed.origin;
    try {
      let probe = await fetch(originUrl, {
        method: 'HEAD',
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      });
      if (probe.status === 405 || probe.status === 501) {
        probe = await fetch(originUrl, {
          method: 'GET',
          redirect: 'manual',
          signal: AbortSignal.timeout(5000),
        });
      }
      const live = probe.status >= 200 && probe.status < 400;
      res.json({ url: originUrl, live, status: probe.status });
    } catch {
      res.json({ url: originUrl, live: null, status: null });
    }
  });

  interface ClinicDirectoryEntry {
    userId: string;
    clinicId: string;
    email: string;
  }

  function loadClinicAdminDirectory(): ClinicDirectoryEntry[] {
    const raw = process.env.CLINIC_ADMIN_DIRECTORY_JSON?.trim() || '';
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (entry): entry is ClinicDirectoryEntry =>
          Boolean(entry) &&
          typeof entry.userId === 'string' &&
          typeof entry.clinicId === 'string' &&
          typeof entry.email === 'string' &&
          entry.userId.trim().length > 0 &&
          entry.clinicId.trim().length > 0 &&
          entry.email.includes('@')
      );
    } catch {
      return [];
    }
  }

  const SAFE_ID_REGEX = /^[a-z0-9][a-z0-9._-]{1,63}$/i;

  // Non-sensitive setup readiness flags only (never returns env values, emails, credentials, or secrets).
  app.get('/api/auth/setup-status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const rawMasterUsername = (process.env.MASTER_ADMIN_USERNAME || '').trim();
    const masterUsernameConfigured = Boolean(rawMasterUsername);
    const masterUsernameMatchesExpected =
      masterUsernameConfigured && timingSafeMatch(rawMasterUsername, 'northfoldadmin');
    const masterEmailMappingConfigured = Boolean(process.env.MASTER_ADMIN_EMAIL?.trim());
    const masterUidConfigured = Boolean(process.env.MASTER_ADMIN_UID?.trim());
    const legacyAdminMappingConfigured = Boolean(
      process.env.ADMIN_USERNAME?.trim() && process.env.ADMIN_EMAIL?.trim()
    );
    const clinicDirectoryConfigured = loadClinicAdminDirectory().length > 0;
    res.json({
      masterUsernameConfigured,
      masterUsernameMatchesExpected,
      masterEmailMappingConfigured,
      masterUidConfigured,
      legacyAdminMappingConfigured,
      clinicDirectoryConfigured,
      databaseId: FIRESTORE_DATABASE_ID,
      projectId: FIREBASE_PROJECT_ID,
    });
  });

  function extractBearerToken(req: express.Request): string | null {
    const header = req.headers.authorization;
    if (typeof header !== 'string') return null;
    const match = header.match(/^Bearer\s+(.+)$/i);
    return match ? match[1].trim() : null;
  }

  // First-time Master Admin bootstrap check using cryptographically verified Firebase ID token.
  // Never writes to Firestore, never exposes configured secrets/emails/UIDs, and never grants role
  // based only on username, email, or frontend state.
  app.post('/api/auth/master/bootstrap-check', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const clientIp = `bootstrap:${String(req.ip || req.socket.remoteAddress || 'unknown')}`;
    if (isRateLimited(clientIp)) {
      res.status(429).json({
        error: 'Too many verification attempts. Please wait a minute and try again.',
      });
      return;
    }

    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Missing Authorization Bearer Firebase ID token.' });
      return;
    }

    try {
      const claims = await verifyFirebaseIdToken(token, FIREBASE_PROJECT_ID);
      const evaluation = evaluateMasterBootstrapChecks(claims, {
        masterAdminUsername: process.env.MASTER_ADMIN_USERNAME,
        masterAdminEmail: process.env.MASTER_ADMIN_EMAIL,
        masterAdminUid: process.env.MASTER_ADMIN_UID,
        databaseId: FIRESTORE_DATABASE_ID,
      });
      res.json(evaluation);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Firebase ID token verification failed.';
      res.status(401).json({ error: msg });
    }
  });

  // Trusted server-side Master Admin session verification.
  // Returns role: "master_admin" ONLY when the Firebase ID token signature is valid, email is verified,
  // MASTER_ADMIN_USERNAME === "northfoldadmin", MASTER_ADMIN_EMAIL matches, AND MASTER_ADMIN_UID matches.
  app.post('/api/auth/master/verify-session', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const clientIp = `verify:${String(req.ip || req.socket.remoteAddress || 'unknown')}`;
    if (isRateLimited(clientIp)) {
      res.status(429).json({
        error: 'Too many verification attempts. Please wait a minute and try again.',
      });
      return;
    }

    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Missing Authorization Bearer Firebase ID token.' });
      return;
    }

    try {
      const claims = await verifyFirebaseIdToken(token, FIREBASE_PROJECT_ID);
      const evaluation = evaluateMasterBootstrapChecks(claims, {
        masterAdminUsername: process.env.MASTER_ADMIN_USERNAME,
        masterAdminEmail: process.env.MASTER_ADMIN_EMAIL,
        masterAdminUid: process.env.MASTER_ADMIN_UID,
        databaseId: FIRESTORE_DATABASE_ID,
      });
      if (!evaluation.allServerChecksPassed) {
        res.status(403).json({
          authorized: false,
          role: null,
          ...evaluation,
        });
        return;
      }
      res.json({
        authorized: true,
        role: 'master_admin',
        ...evaluation,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Firebase ID token verification failed.';
      res.status(401).json({ authorized: false, role: null, error: msg });
    }
  });

  // Server-side Master Admin User ID -> Firebase Auth Email mapping.
  // Security: Only maps handle to email for Firebase Auth sign-in; NEVER grants admin role.
  // Actual authorization is enforced strictly by Firebase Auth + server UID verification + Firestore /master_admins/{uid}.
  app.post('/api/auth/master/resolve-login', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const clientIp = `master:${String(req.ip || req.socket.remoteAddress || 'unknown')}`;
    if (isRateLimited(clientIp)) {
      res.status(429).json({
        error: 'Too many login attempts. Please wait a minute and try again.',
      });
      return;
    }

    const userId = typeof req.body?.userId === 'string' ? req.body.userId.trim() : '';
    if (!userId || userId.length > 64 || !SAFE_ID_REGEX.test(userId)) {
      res.status(400).json({ error: 'Valid Master Admin User ID is required.' });
      return;
    }

    const configuredUsername = (process.env.MASTER_ADMIN_USERNAME || '').trim();
    const configuredEmail = process.env.MASTER_ADMIN_EMAIL?.trim() || '';

    if (!configuredUsername || !configuredEmail) {
      res.status(503).json({
        error:
          'Master Admin server mapping is not configured yet. Configure MASTER_ADMIN_USERNAME=northfoldadmin and MASTER_ADMIN_EMAIL in server environment secrets.',
      });
      return;
    }

    if (!timingSafeMatch(configuredUsername, 'northfoldadmin')) {
      res.status(503).json({
        error:
          'Server MASTER_ADMIN_USERNAME secret must be set to northfoldadmin before User ID sign-in can be used.',
      });
      return;
    }

    if (!timingSafeMatch(userId, configuredUsername)) {
      res.status(401).json({ error: 'Invalid Master Admin User ID or password.' });
      return;
    }

    res.json({ email: configuredEmail });
  });

  // Server-side Clinic Admin User ID + clinicId -> Firebase Auth Email mapping.
  // Strictly scoped so one clinic's User ID never resolves another clinic's email.
  app.post('/api/auth/clinic/resolve-login', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const clientIp = `clinic:${String(req.ip || req.socket.remoteAddress || 'unknown')}`;
    if (isRateLimited(clientIp)) {
      res.status(429).json({
        error: 'Too many login attempts. Please wait a minute and try again.',
      });
      return;
    }

    const userId = typeof req.body?.userId === 'string' ? req.body.userId.trim() : '';
    const clinicId = normalizeAndValidateClinicId(req.body?.clinicId);

    if (!userId || userId.length > 64 || !SAFE_ID_REGEX.test(userId)) {
      res.status(400).json({ error: 'Valid Clinic Admin User ID is required.' });
      return;
    }
    if (!clinicId) {
      res.status(400).json({ error: 'Valid Clinic ID is required.' });
      return;
    }

    const directory = loadClinicAdminDirectory();
    let matchedEmail: string | null = null;
    for (const entry of directory) {
      const clinicMatches = timingSafeMatch(clinicId, entry.clinicId);
      const userMatches = timingSafeMatch(userId, entry.userId);
      if (clinicMatches && userMatches) {
        matchedEmail = entry.email.trim();
      }
    }

    // Preserve legacy Suraksha mapping only for clinicId === 'suraksha'
    if (!matchedEmail && clinicId === 'suraksha') {
      const legacyUser = process.env.ADMIN_USERNAME?.trim() || '';
      const legacyEmail = process.env.ADMIN_EMAIL?.trim() || '';
      if (legacyUser && legacyEmail && timingSafeMatch(userId, legacyUser)) {
        matchedEmail = legacyEmail;
      }
    }

    if (!matchedEmail) {
      if (directory.length === 0 && !(clinicId === 'suraksha' && process.env.ADMIN_EMAIL)) {
        res.status(503).json({
          error:
            'Clinic Admin User ID mapping is not configured on the server yet. Please sign in with your registered Firebase Auth email or Google account.',
        });
        return;
      }
      res.status(401).json({ error: 'Invalid Clinic Admin User ID or password.' });
      return;
    }

    res.json({ email: matchedEmail });
  });

  // Legacy Server-side Admin User ID -> Firebase Auth Email mapping (preserved for Suraksha /admin)
  // Never exposes admin credentials or passwords in frontend JavaScript.
  app.post('/api/admin/resolve-login', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const clientIp = String(req.ip || req.socket.remoteAddress || 'unknown');
    if (isRateLimited(clientIp)) {
      res.status(429).json({
        error: 'Too many login attempts. Please wait a minute and try again.',
      });
      return;
    }

    const userId = typeof req.body?.userId === 'string' ? req.body.userId.trim() : '';
    if (!userId || userId.length > 120) {
      res.status(400).json({ error: 'Valid User ID is required.' });
      return;
    }

    const configuredUsername = process.env.ADMIN_USERNAME?.trim() || '';
    const configuredEmail = process.env.ADMIN_EMAIL?.trim() || '';

    if (!configuredUsername || !configuredEmail) {
      res.status(503).json({
        error:
          'Custom User ID mapping is not configured on the server yet. Please use Google Sign-In or configure ADMIN_USERNAME and ADMIN_EMAIL in environment secrets.',
      });
      return;
    }

    if (!timingSafeMatch(userId, configuredUsername)) {
      res.status(401).json({ error: 'Invalid administrator User ID or password.' });
      return;
    }

    res.json({ email: configuredEmail });
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Surokkha server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
