import adminRoutes from './routes/admin.routes.js';
import authRoutes from './routes/auth.routes.js';
import {
  checkDatabaseHealth,
  closeDatabasePools,
  pool,
  testDatabaseConnection,
} from './config/database.config.js';
import {
  checkRedisHealth,
  closeRedisConnection,
  testRedisConnection,
} from './config/redis.config.js';
import compression from 'compression';
import { config } from './config/env.config.js';
import cookieParser from 'cookie-parser';
import crypto from 'crypto';
import { csrfProtectionMiddleware } from './middlewares/csrf.middleware.js';
import { errorHandlerMiddleware, httpLoggerMiddleware } from './middlewares/logger.middleware.js';
import { escapeHtml } from './utils/html.util.js';
import express, { Request, Response } from 'express';
import fs from 'fs';
import { getValidatedAdminSession } from './middlewares/auth.middleware.js';
import http from 'http';
import { initPrivateBackupsBucket, initS3Bucket } from './services/s3.service.js';
import { logger } from './utils/logger.js';
import path from 'path';
import { startBackupScheduler } from './services/backup.service.js';

const app = express();
const PORT = config.port;
const HOST = config.host;
let isShuttingDown = false;

if (config.trustProxy) {
  app.set('trust proxy', config.trustProxy);
}

app.use(compression({ threshold: 1024 }));
app.use(cookieParser());
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.use(httpLoggerMiddleware);
app.use(csrfProtectionMiddleware);

async function runDatabaseHousekeeping(): Promise<void> {
  try {
    await pool.execute('DELETE FROM verification_codes WHERE expires_at < CURRENT_TIMESTAMP');
    await pool.execute('DELETE FROM password_resets WHERE expires_at < CURRENT_TIMESTAMP OR used = TRUE');
  } catch (error) {
    logger.system.error('[Housekeeping] Error cleaning expired tokens:', error);
  }
}

const housekeepingInterval = setInterval(() => {
  void runDatabaseHousekeeping();
}, 3600000);
housekeepingInterval.unref();

app.use('/api', authRoutes);
app.use('/api', adminRoutes);

app.get('/api/health', (_req: Request, res: Response) => {
  if (isShuttingDown) {
    res.status(503).json({
      app: 'BoardAppAdmin',
      ok: false,
      status: 'shutting_down',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
    });
    return;
  }

  res.status(200).json({
    app: 'BoardAppAdmin',
    ok: true,
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

app.get('/api/ready', async (_req: Request, res: Response) => {
  if (isShuttingDown) {
    res.status(503).json({
      app: 'BoardAppAdmin',
      ok: false,
      status: 'shutting_down',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
    });
    return;
  }

  const [database, redis] = await Promise.all([
    checkDatabaseHealth(),
    checkRedisHealth(),
  ]);
  const ready = database.ok && redis;

  res.status(ready ? 200 : 503).json({
    app: 'BoardAppAdmin',
    checks: {
      database,
      redis,
    },
    ok: ready,
    status: ready ? 'ready' : 'degraded',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

app.get('/robots.txt', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.type('text/plain; charset=utf-8').send('User-agent: *\nDisallow: /\n');
});

const appRoot = fs.existsSync(path.resolve(process.cwd(), 'apps/boardAppAdmin/public'))
  ? path.resolve(process.cwd(), 'apps/boardAppAdmin')
  : process.cwd();

const clientDistPath = path.resolve(appRoot, 'dist/client');
const publicPath = path.resolve(appRoot, 'public');
const STYLESHEET_FILES = ['root.css', 'components.css', 'overlays.css'];

function getStylesheetVersionHash(fileName: string): string {
  const distFile = path.join(clientDistPath, 'css', fileName);
  const publicFile = path.join(publicPath, 'css', fileName);
  const targetFile = fs.existsSync(distFile) ? distFile : (fs.existsSync(publicFile) ? publicFile : null);
  if (!targetFile) {
    return '';
  }
  try {
    const buf = fs.readFileSync(targetFile);
    return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);
  } catch {
    return '';
  }
}

function injectStylesheetVersions(html: string): string {
  let result = html;
  for (const fileName of STYLESHEET_FILES) {
    const hash = getStylesheetVersionHash(fileName);
    if (!hash) continue;
    result = result.replace(
      new RegExp(`href="/css/${fileName.replace('.', '\\.')}"`, 'g'),
      `href="/css/${fileName}?v=${hash}"`
    );
  }
  return result;
}

function setStaticCacheHeaders(res: Response, filePath: string): void {
  const normalized = filePath.replace(/\\/g, '/');
  if (normalized.includes('/assets/')) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    return;
  }
  const ext = path.extname(normalized).toLowerCase();
  if (
    ext === '.png' ||
    ext === '.jpg' ||
    ext === '.jpeg' ||
    ext === '.webp' ||
    ext === '.svg' ||
    ext === '.ico' ||
    ext === '.woff2'
  ) {
    res.setHeader('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
    return;
  }
  if (ext === '.css' || ext === '.js') {
    const hasVersionQuery = Boolean(res.req && typeof res.req.query?.v === 'string' && res.req.query.v.length > 0);
    if (hasVersionQuery) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      return;
    }
    res.setHeader('Cache-Control', 'public, no-cache, must-revalidate');
    return;
  }
  res.setHeader('Cache-Control', 'public, max-age=3600');
}

if (fs.existsSync(clientDistPath)) {
  app.use(
    express.static(clientDistPath, {
      etag: true,
      index: false,
      lastModified: true,
      setHeaders: setStaticCacheHeaders,
    })
  );
}
app.use(
  express.static(publicPath, {
    etag: true,
    index: false,
    lastModified: true,
    setHeaders: setStaticCacheHeaders,
  })
);

const SUPPORTED_LANGS = [
  'es', 'en', 'de', 'fr', 'it', 'pt', 'ca', 'gl', 'eu', 'nl', 'pl',
  'ru', 'ja', 'zh', 'ko', 'ar', 'hi', 'tr', 'sv', 'da', 'fi', 'cs', 'el', 'id', 'uk'
];
const DEFAULT_LANG = 'es';

interface RouteSeo {
  description: string;
  title: string;
}

const ROUTE_SEO: Record<string, RouteSeo> = {
  '/': {
    description: 'Consola de administración centralizada para aplicaciones, usuarios y roles en BoardStack.',
    title: 'Resumen - BoardAppAdmin',
  },
  '/apps': {
    description: 'Administra las aplicaciones registradas y las páginas activas de cada aplicación.',
    title: 'Aplicaciones y Páginas - BoardAppAdmin',
  },
  '/audit': {
    description: 'Consulta el registro histórico de auditoría administrativa y seguridad.',
    title: 'Auditoría - BoardAppAdmin',
  },
  '/backups': {
    description: 'Gestiona respaldos cifrados AES-256-GCM en AWS S3 para todas las bases de datos de la plataforma.',
    title: 'Respaldos - BoardAppAdmin',
  },
  '/billing': {
    description: 'Supervisa suscripciones activas, compras y facturación de la aplicación.',
    title: 'Suscripciones y Facturación - BoardAppAdmin',
  },
  '/canvases': {
    description: 'Gestiona los lienzos de píxeles, dimensiones, precios y estado en Board App One.',
    title: 'Lienzos - BoardAppAdmin',
  },
  '/designs': {
    description: 'Supervisa, oculta o elimina logos y diseños publicados en los lienzos de Board App One.',
    title: 'Diseños - BoardAppAdmin',
  },
  '/designs/reports': {
    description: 'Revisa y modera los reportes enviados sobre diseños publicados en Board App One.',
    title: 'Reportes de Diseño - BoardAppAdmin',
  },
  '/forgot-password': {
    description: 'Restablece el acceso a tu cuenta administrativa de BoardStack.',
    title: 'Recuperar Contraseña - BoardAppAdmin',
  },
  '/login': {
    description: 'Inicia sesión con una cuenta administrativa autorizada en BoardAppAdmin.',
    title: 'Acceso Administrativo - BoardAppAdmin',
  },
  '/reset-password': {
    description: 'Configura una nueva contraseña segura para tu cuenta administrativa.',
    title: 'Restablecer Contraseña - BoardAppAdmin',
  },
  '/roles': {
    description: 'Explora el catálogo completo de roles, categorías y matriz de permisos RBAC.',
    title: 'Roles y Permisos - BoardAppAdmin',
  },
  '/users': {
    description: 'Gestiona usuarios, membresías por aplicación y asignación de roles.',
    title: 'Usuarios - BoardAppAdmin',
  },
};

function detectLanguage(req: Request): string {
  const cookieLang = req.cookies?.app_language?.toLowerCase();
  if (cookieLang && SUPPORTED_LANGS.includes(cookieLang)) {
    return cookieLang;
  }

  const acceptLang = req.headers['accept-language'];
  if (acceptLang) {
    const preferred = acceptLang
      .split(',')
      .map((part) => {
        const [code, qVal] = part.trim().split(';q=');
        return {
          code: code.trim().slice(0, 2).toLowerCase(),
          q: qVal ? parseFloat(qVal) : 1.0,
        };
      })
      .sort((a, b) => b.q - a.q);

    for (const { code } of preferred) {
      if (SUPPORTED_LANGS.includes(code)) {
        return code;
      }
    }
  }

  return DEFAULT_LANG;
}

let cachedIndexHtml: string | null = null;
let cachedIndexPath: string | null = null;

function getIndexTemplate(): { content: string; path: string } | null {
  const prodIndex = path.join(clientDistPath, 'index.html');
  const rootIndex = path.resolve(appRoot, 'index.html');
  const resolvedPath = fs.existsSync(prodIndex) ? prodIndex : (fs.existsSync(rootIndex) ? rootIndex : null);

  if (!resolvedPath) {
    return null;
  }

  if (cachedIndexPath === resolvedPath && cachedIndexHtml !== null) {
    return { content: cachedIndexHtml, path: resolvedPath };
  }

  cachedIndexHtml = injectStylesheetVersions(fs.readFileSync(resolvedPath, 'utf-8'));
  cachedIndexPath = resolvedPath;
  return { content: cachedIndexHtml, path: resolvedPath };
}

app.get('*', async (req: Request, res: Response) => {
  if (req.path.startsWith('/api')) {
    return res.status(404).json({ error: 'API endpoint not found.', ok: false });
  }

  if (/\.[a-zA-Z0-9]{2,5}$/.test(req.path)) {
    return res.status(404).send('Not found');
  }

  const cleanPath = req.path.replace(/\/+$/, '') || '/';
  const segments = cleanPath.replace(/^\/+/, '').split('/');
  const firstSegment = segments[0]?.toLowerCase();

  if (!firstSegment || !SUPPORTED_LANGS.includes(firstSegment)) {
    const detectedLang = detectLanguage(req);
    const targetPath = cleanPath === '/' ? `/${detectedLang}` : `/${detectedLang}${cleanPath}`;
    const queryString = req.url.includes('?') ? '?' + req.url.split('?')[1] : '';
    return res.redirect(302, `${targetPath}${queryString}`);
  }

  const lang = firstSegment;
  const remainingRoute = '/' + segments.slice(1).join('/');
  const normRoute = remainingRoute.replace(/\/+$/, '') || '/';
  const isAuth = ['/login', '/forgot-password', '/reset-password'].includes(normRoute);

  const validated = await getValidatedAdminSession(req, res);
  if (!isAuth && !validated) {
    return res.redirect(302, `/${lang}/login`);
  }

  if (normRoute === '/login' && validated && req.query.addAccount !== '1') {
    return res.redirect(302, `/${lang}`);
  }

  const indexData = getIndexTemplate();
  if (!indexData) {
    return res.status(404).send('BoardAppAdmin: index.html not found');
  }

  try {
    let html = indexData.content;
    const isDesignReportsRoute = /^\/designs\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/reports$/i.test(normRoute);
    const seo = isDesignReportsRoute ? ROUTE_SEO['/designs/reports'] : (ROUTE_SEO[normRoute] || ROUTE_SEO['/']);
    const appBaseUrl = config.appUrl.replace(/\/+$/, '');
    const localizedUrl = `${appBaseUrl}/${lang}${normRoute === '/' ? '' : normRoute}`;

    const user = validated ? validated.user : null;
    const accounts = validated ? validated.accounts : [];
    const adminContext = validated ? validated.adminContext : null;

    const htmlClasses: string[] = [];
    if (isAuth) {
      htmlClasses.push('is-auth-view');
    }
    if (user) {
      htmlClasses.push('has-user-session');
    } else {
      htmlClasses.push('no-user-session');
    }

    const classAttr = htmlClasses.length > 0 ? ` class="${htmlClasses.join(' ')}"` : '';
    html = html.replace(/<html[^>]*>/i, `<html lang="${lang}"${classAttr} data-theme="light">`);

    const safeLocalizedUrl = escapeHtml(encodeURI(localizedUrl));
    const safeSeoTitle = escapeHtml(seo.title);
    const safeSeoDesc = escapeHtml(seo.description);

    html = html.replace(/<title>.*?<\/title>/i, `<title>${safeSeoTitle}</title>`);
    html = html.replace(/<meta\s+name="description"\s+content="[^"]*"/i, `<meta name="description" content="${safeSeoDesc}"`);
    html = html.replace(/<link\s+rel="canonical"\s+href="[^"]*"/i, `<link rel="canonical" href="${safeLocalizedUrl}"`);

    html = html.replace(/<meta\s+property="og:url"\s+content="[^"]*"/i, `<meta property="og:url" content="${safeLocalizedUrl}"`);
    html = html.replace(/<meta\s+property="og:title"\s+content="[^"]*"/i, `<meta property="og:title" content="${safeSeoTitle}"`);
    html = html.replace(/<meta\s+property="og:description"\s+content="[^"]*"/i, `<meta property="og:description" content="${safeSeoDesc}"`);
    html = html.replace(/<meta\s+property="og:locale"\s+content="[^"]*"/i, `<meta property="og:locale" content="${lang === 'es' ? 'es_ES' : `${lang}_${lang.toUpperCase()}`}"`);

    html = html.replace(/<meta\s+name="twitter:url"\s+content="[^"]*"/i, `<meta name="twitter:url" content="${safeLocalizedUrl}"`);
    html = html.replace(/<meta\s+name="twitter:title"\s+content="[^"]*"/i, `<meta name="twitter:title" content="${safeSeoTitle}"`);
    html = html.replace(/<meta\s+name="twitter:description"\s+content="[^"]*"/i, `<meta name="twitter:description" content="${safeSeoDesc}"`);

    const sessionPayload = validated ? { accounts, adminContext, user } : null;
    const serializedSession = JSON.stringify(sessionPayload)
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
    const sessionScript = `<script>window.__INITIAL_SESSION__ = ${serializedSession};</script>\n</head>`;
    html = html.replace('</head>', sessionScript);

    if (isAuth) {
      html = html.replace('class="component-nav"', 'class="component-nav is-hidden"');
      html = html.replace('class="component-wrapper component-wrapper--full"', 'class="component-wrapper component-wrapper--full is-hidden"');
    }

    if (user) {
      html = html.replace('class="component-rail__user-box is-hidden" data-ref="avatar-container"', 'class="component-rail__user-box" data-ref="avatar-container"');

      const avatarSrc = (user.avatar_url && user.avatar_url.trim() !== '')
        ? escapeHtml(user.avatar_url)
        : `/api/avatar?name=${encodeURIComponent(user.username || user.email || 'Admin')}&size=80`;

      const placeholderDataUri = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'%3E%3C/svg%3E";
      html = html.replace(`data-ref="avatar-img" src="${placeholderDataUri}"`, `data-ref="avatar-img" src="${avatarSrc}"`);
      html = html.replace(`data-ref="active-account-avatar" src="${placeholderDataUri}"`, `data-ref="active-account-avatar" src="${avatarSrc}"`);

      const safeName = escapeHtml(user.username || '');
      const safeEmail = escapeHtml(user.email || '');
      html = html.replace('<span class="component-account-item__name" data-ref="active-account-name"></span>', `<span class="component-account-item__name" data-ref="active-account-name">${safeName}</span>`);
      html = html.replace('<span class="component-account-item__email" data-ref="active-account-email"></span>', `<span class="component-account-item__email" data-ref="active-account-email">${safeEmail}</span>`);
    }

    res.setHeader('Cache-Control', 'no-store, private');
    res.type('html').send(html);
  } catch (err) {
    logger.system.error('Error serving index.html:', err);
    res.sendFile(indexData.path);
  }
});

app.use(errorHandlerMiddleware);

const server = http.createServer(app);

server.listen(PORT, HOST, async () => {
  logger.system.info(`[BoardAppAdmin] Server listening on http://${HOST}:${PORT}`);
  void testDatabaseConnection();
  void testRedisConnection();
  void initS3Bucket();
  void initPrivateBackupsBucket();
  void runDatabaseHousekeeping();
  startBackupScheduler();
});

const gracefulShutdown = async (signal: string, exitCode = 0): Promise<void> => {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  logger.system.info(`[BoardAppAdmin] Signal ${signal} received. Starting graceful shutdown...`);
  clearInterval(housekeepingInterval);

  const forceExitTimer = setTimeout(() => {
    logger.system.error('[BoardAppAdmin] Graceful shutdown timed out. Forcing exit.');
    process.exit(1);
  }, 10000);
  forceExitTimer.unref();

  try {
    await new Promise<void>((resolve) => {
      server.close(() => {
        logger.system.info('[BoardAppAdmin] HTTP server closed.');
        resolve();
      });
      if (typeof (server as any).closeIdleConnections === 'function') {
        (server as any).closeIdleConnections();
      }
    });
  } catch (err) {
    logger.system.error('[BoardAppAdmin] Error closing HTTP server:', err);
  }

  await Promise.allSettled([closeDatabasePools(), closeRedisConnection()]);
  clearTimeout(forceExitTimer);
  logger.system.info('[BoardAppAdmin] Database pools and Redis closed. Exiting.');
  process.exit(exitCode);
};

process.on('SIGTERM', () => {
  void gracefulShutdown('SIGTERM', 0);
});
process.on('SIGINT', () => {
  void gracefulShutdown('SIGINT', 0);
});

process.on('uncaughtException', (err: Error) => {
  logger.error(`[Process] Uncaught Exception: ${err.message}`, {
    name: err.name,
    stack: err.stack,
  });
  void gracefulShutdown('uncaughtException', 1);
});

process.on('unhandledRejection', (reason: any) => {
  logger.error('[Process] Unhandled Rejection:', {
    reason: reason instanceof Error ? { message: reason.message, stack: reason.stack } : reason,
  });
});

export default app;
