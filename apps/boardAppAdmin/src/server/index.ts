import adminRoutes from './routes/admin.routes.js';
import authRoutes from './routes/auth.routes.js';
import compression from 'compression';
import { config } from './config/env.config.js';
import cookieParser from 'cookie-parser';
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
import { pool, testDatabaseConnection } from './config/database.config.js';
import { startBackupScheduler } from './services/backup.service.js';
import { testRedisConnection } from './config/redis.config.js';

const app = express();
const PORT = config.port;
const HOST = config.host;

if (config.trustProxy) {
  app.set('trust proxy', config.trustProxy);
}

app.use(compression());
app.use(cookieParser());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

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

setInterval(() => {
  void runDatabaseHousekeeping();
}, 3600000);

app.use('/api', authRoutes);
app.use('/api', adminRoutes);

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    app: 'BoardAppAdmin',
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

const appRoot = fs.existsSync(path.resolve(process.cwd(), 'apps/boardAppAdmin/public'))
  ? path.resolve(process.cwd(), 'apps/boardAppAdmin')
  : process.cwd();

const clientDistPath = path.resolve(appRoot, 'dist/client');
const publicPath = path.resolve(appRoot, 'public');

if (fs.existsSync(clientDistPath)) {
  app.use(express.static(clientDistPath, { index: false }));
}
app.use(express.static(publicPath, { index: false }));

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

  cachedIndexHtml = fs.readFileSync(resolvedPath, 'utf-8');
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
    const seo = ROUTE_SEO[normRoute] || ROUTE_SEO['/'];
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

    html = html.replace(/<title>.*?<\/title>/i, `<title>${seo.title}</title>`);
    html = html.replace(/<meta\s+name="description"\s+content="[^"]*"/i, `<meta name="description" content="${seo.description}"`);
    html = html.replace(/<link\s+rel="canonical"\s+href="[^"]*"/i, `<link rel="canonical" href="${localizedUrl}"`);

    html = html.replace(/<meta\s+property="og:url"\s+content="[^"]*"/i, `<meta property="og:url" content="${localizedUrl}"`);
    html = html.replace(/<meta\s+property="og:title"\s+content="[^"]*"/i, `<meta property="og:title" content="${seo.title}"`);
    html = html.replace(/<meta\s+property="og:description"\s+content="[^"]*"/i, `<meta property="og:description" content="${seo.description}"`);
    html = html.replace(/<meta\s+property="og:locale"\s+content="[^"]*"/i, `<meta property="og:locale" content="${lang === 'es' ? 'es_ES' : `${lang}_${lang.toUpperCase()}`}"`);

    html = html.replace(/<meta\s+name="twitter:url"\s+content="[^"]*"/i, `<meta name="twitter:url" content="${localizedUrl}"`);
    html = html.replace(/<meta\s+name="twitter:title"\s+content="[^"]*"/i, `<meta name="twitter:title" content="${seo.title}"`);
    html = html.replace(/<meta\s+name="twitter:description"\s+content="[^"]*"/i, `<meta name="twitter:description" content="${seo.description}"`);

    const sessionPayload = validated ? { accounts, adminContext, user } : null;
    const sessionScript = `<script>window.__INITIAL_SESSION__ = ${JSON.stringify(sessionPayload).replace(/</g, '\\u003c')};</script>\n</head>`;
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
      html = html.replace('<span class="account-item__name" data-ref="active-account-name"></span>', `<span class="account-item__name" data-ref="active-account-name">${safeName}</span>`);
      html = html.replace('<span class="account-item__email" data-ref="active-account-email"></span>', `<span class="account-item__email" data-ref="active-account-email">${safeEmail}</span>`);
    }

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

const gracefulShutdown = (signal: string) => {
  logger.system.info(`[BoardAppAdmin] Signal ${signal} received. Closing HTTP server...`);
  server.close(() => {
    logger.system.info('[BoardAppAdmin] HTTP server closed gracefully.');
    process.exit(0);
  });
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

process.on('uncaughtException', (err: Error) => {
  logger.error(`[Process] Uncaught Exception: ${err.message}`, {
    name: err.name,
    stack: err.stack,
  });
});

process.on('unhandledRejection', (reason: any) => {
  logger.error('[Process] Unhandled Rejection:', {
    reason: reason instanceof Error ? { message: reason.message, stack: reason.stack } : reason,
  });
});

export default app;
