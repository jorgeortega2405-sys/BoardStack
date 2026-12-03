import { asyncHandler } from './middlewares/async.middleware.js';
import authRoutes from './routes/auth.routes.js';
import canvasRoutes from './routes/canvas.routes.js';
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
import {
  cleanupExpiredPendingPlacements,
  flushPendingCanvasPlacementEvents,
  getCanvasMetaAndPlacementsByUuid,
  getUserPlacementVotesMap,
  isValidCanvasUuid,
  listPublicCanvases,
  warmPublicCanvasCaches,
} from './services/canvas.service.js';
import {
  closeCacheInvalidationSubscriber,
  initCacheInvalidationSubscriber,
} from './utils/cache.util.js';
import compression from 'compression';
import { config } from './config/env.config.js';
import cookieParser from 'cookie-parser';
import { csrfProtectionMiddleware } from './middlewares/csrf.middleware.js';
import { errorHandlerMiddleware, httpLoggerMiddleware } from './middlewares/logger.middleware.js';
import { escapeHtml } from './utils/html.util.js';
import express, { Request, Response } from 'express';
import fs from 'fs';
import { getLinkedAccounts, getValidatedCurrentUser } from './middlewares/auth.middleware.js';
import { getUserPreferences } from './services/user.service.js';
import http from 'http';
import { initS3Bucket } from './services/s3.service.js';
import { logger } from './utils/logger.js';
import path from 'path';
import settingsRoutes from './routes/settings.routes.js';
import { stripeWebhookHandler } from './controllers/stripe-webhook.controller.js';
import subscriptionRoutes from './routes/subscription.routes.js';

const app = express();
const PORT = config.port;
const HOST = config.host;
let isShuttingDown = false;

if (config.trustProxy) {
  app.set('trust proxy', config.trustProxy);
}

app.use(compression({ threshold: 1024 }));
app.use(httpLoggerMiddleware);
app.post(
  '/api/subscription/webhook',
  express.raw({ limit: '2mb', type: 'application/json' }),
  asyncHandler(stripeWebhookHandler)
);
app.use(cookieParser());
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.use(csrfProtectionMiddleware);

async function runDatabaseHousekeeping(): Promise<void> {
  try {
    await pool.execute('DELETE FROM verification_codes WHERE expires_at < CURRENT_TIMESTAMP LIMIT 1000');
    await pool.execute('DELETE FROM password_resets WHERE expires_at < CURRENT_TIMESTAMP OR used = TRUE LIMIT 1000');
  } catch (error) {
    logger.system.error('[Housekeeping] Error cleaning expired tokens:', error);
  }

  try {
    const cleanupResult = await cleanupExpiredPendingPlacements();
    if (cleanupResult.cleanedCount > 0 || cleanupResult.purgedOldRows > 0) {
      logger.system.info(
        `[Housekeeping] Cleaned ${cleanupResult.cleanedCount} expired/abandoned placements and purged ${cleanupResult.purgedOldRows} stale rows.`
      );
    }
  } catch (error) {
    logger.system.error('[Housekeeping] Error cleaning expired canvas placements:', error);
  }
}

const housekeepingInterval = setInterval(() => {
  void runDatabaseHousekeeping();
}, 900000);
housekeepingInterval.unref();

app.use('/api', authRoutes);
app.use('/api', canvasRoutes);
app.use('/api', settingsRoutes);
app.use('/api', subscriptionRoutes);

app.get('/api/health', (_req: Request, res: Response) => {
  if (isShuttingDown) {
    res.status(503).json({
      app: 'BoardStack',
      ok: false,
      status: 'shutting_down',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
    });
    return;
  }

  res.status(200).json({
    app: 'BoardStack',
    ok: true,
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

app.get('/api/ready', async (_req: Request, res: Response) => {
  if (isShuttingDown) {
    res.status(503).json({
      app: 'BoardStack',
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
    app: 'BoardStack',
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

app.get('/robots.txt', (req: Request, res: Response) => {
  const baseUrl = (config.appUrl || '').replace(/\/+$/, '') || `${req.protocol}://${req.get('host') || 'localhost'}`;
  const lines = [
    'User-agent: *',
    'Allow: /',
    'Disallow: /api/',
    'Disallow: /*/settings',
    'Disallow: /*/checkout',
    'Disallow: /*/publications',
    'Disallow: /*/designs',
    'Disallow: /*/login',
    'Disallow: /*/register',
    'Disallow: /*/forgot-password',
    'Disallow: /*/reset-password',
    `Sitemap: ${baseUrl}/sitemap.xml`,
  ];
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.type('text/plain; charset=utf-8').send(`${lines.join('\n')}\n`);
});

app.get('/sitemap.xml', async (req: Request, res: Response) => {
  const baseUrl = (config.appUrl || '').replace(/\/+$/, '') || `${req.protocol}://${req.get('host') || 'localhost'}`;
  const staticRoutes = [
    `/${DEFAULT_LANG}`,
    `/${DEFAULT_LANG}/pricing`,
    `/${DEFAULT_LANG}/help/faq`,
    `/${DEFAULT_LANG}/help/terms`,
    `/${DEFAULT_LANG}/help/privacy`,
    `/${DEFAULT_LANG}/help/cookies`,
    `/${DEFAULT_LANG}/help/refunds`,
    `/${DEFAULT_LANG}/help/security`,
  ];

  const entries: Array<{ lastmod?: string; loc: string; priority: string }> = staticRoutes.map((routePath, idx) => ({
    loc: `${baseUrl}${routePath}`,
    priority: idx === 0 ? '1.0' : '0.6',
  }));

  try {
    const canvases = await listPublicCanvases(DEFAULT_LANG);
    for (const canvas of canvases) {
      const updatedDate = canvas.updated_at ? new Date(canvas.updated_at) : null;
      const lastmod = updatedDate && !Number.isNaN(updatedDate.getTime())
        ? updatedDate.toISOString()
        : undefined;
      entries.push({
        lastmod,
        loc: `${baseUrl}/${DEFAULT_LANG}/c/${encodeURIComponent(canvas.uuid)}`,
        priority: '0.8',
      });
    }
  } catch (err) {
    logger.system.warn('[Sitemap] Failed loading public canvases for sitemap:', err);
  }

  const urlsXml = entries
    .map((entry) => {
      const lastmodTag = entry.lastmod ? `<lastmod>${escapeHtml(entry.lastmod)}</lastmod>` : '';
      return `<url><loc>${escapeHtml(entry.loc)}</loc>${lastmodTag}<priority>${entry.priority}</priority></url>`;
    })
    .join('');

  const xml = `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urlsXml}</urlset>`;
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.type('application/xml; charset=utf-8').send(xml);
});

const appRoot = fs.existsSync(path.resolve(process.cwd(), 'apps/boardAppOne/public'))
  ? path.resolve(process.cwd(), 'apps/boardAppOne')
  : process.cwd();

const clientDistPath = path.resolve(appRoot, 'dist/client');
const publicPath = path.resolve(appRoot, 'public');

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
    res.setHeader('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');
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
    description: 'BoardStack ofrece una interfaz modular de alta precisión con arquitectura basada en componentes y diseño avanzado.',
    title: 'BoardStack - Plataforma Creativa Modular',
  },
  '/c': {
    description: 'Explora e interactúa con el lienzo de píxeles en BoardStack.',
    title: 'Lienzo - BoardStack',
  },
  '/checkout': {
    description: 'Finaliza tu suscripción en BoardStack con procesamiento seguro.',
    title: 'Completar Suscripción - BoardStack',
  },
  '/designs': {
    description: 'Administra tus diseños publicados en los lienzos y consulta sus estadísticas de visibilidad y clics.',
    title: 'Mis Diseños - BoardStack',
  },
  '/forgot-password': {
    description: 'Restablece el acceso a tu cuenta de BoardStack de forma rápida y segura.',
    title: 'Recuperar Contraseña - BoardStack',
  },
  '/help': {
    description: 'Consulta los términos de servicio y políticas legales de BoardStack.',
    title: 'Ayuda y Términos - BoardStack',
  },
  '/help/cookies': {
    description: 'Información sobre el uso de cookies y tecnologías similares en BoardStack.',
    title: 'Política de Cookies - BoardStack',
  },
  '/help/faq': {
    description: 'Respuestas a las preguntas frecuentes sobre lienzos interactivos, compra de píxeles, BoardStack Pro, moderación, pagos y seguridad.',
    title: 'Preguntas Frecuentes - BoardStack',
  },
  '/help/privacy': {
    description: 'Conoce cómo recopilamos, usamos y protegemos tu información personal.',
    title: 'Política de Privacidad - BoardStack',
  },
  '/help/refunds': {
    description: 'Consulta la política de reembolsos, cancelaciones, excepciones legales y disputas de BoardStack.',
    title: 'Política de Reembolsos - BoardStack',
  },
  '/help/security': {
    description: 'Conoce nuestras medidas y protocolos de seguridad en BoardStack.',
    title: 'Política de Seguridad - BoardStack',
  },
  '/help/terms': {
    description: 'Términos y condiciones legales de uso de BoardStack.',
    title: 'Términos y Condiciones - BoardStack',
  },
  '/login': {
    description: 'Inicia sesión en tu cuenta de BoardStack para acceder a tu espacio de trabajo.',
    title: 'Iniciar Sesión - BoardStack',
  },
  '/pricing': {
    description: 'Conoce los planes y opciones de suscripción de BoardStack para creadores y desarrolladores.',
    title: 'Planes y Precios - BoardStack',
  },
  '/publications': {
    description: 'Administra tus diseños de marca y mensajes secretos publicados en los lienzos y consulta sus estadísticas.',
    title: 'Mis Publicaciones - BoardStack',
  },
  '/register': {
    description: 'Regístrate gratis en BoardStack y disfruta de una experiencia modular avanzada.',
    title: 'Crear una Cuenta - BoardStack',
  },
  '/reset-password': {
    description: 'Crea una nueva contraseña segura para tu cuenta en BoardStack.',
    title: 'Restablecer Contraseña - BoardStack',
  },
  '/settings': {
    description: 'Administra tus preferencias de cuenta, tema visual, accesibilidad y seguridad.',
    title: 'Configuración - BoardStack',
  },
  '/settings/accessibility': {
    description: 'Personaliza el tema visual, modo alto contraste y movimiento reducido.',
    title: 'Accesibilidad - BoardStack',
  },
  '/settings/account': {
    description: 'Gestiona la información de tu perfil, correo electrónico y preferencias personales.',
    title: 'Tu Cuenta - BoardStack',
  },
  '/settings/billing': {
    description: 'Administra tus métodos de pago, historial de compras y suscripciones activas.',
    title: 'Facturación - BoardStack',
  },
  '/settings/guest': {
    description: 'Ajusta las preferencias locales de tu sesión en BoardStack.',
    title: 'Configuración de Invitado - BoardStack',
  },
  '/settings/purchases': {
    description: 'Consulta tus transacciones anteriores y recibos en BoardStack.',
    title: 'Historial de Compras - BoardStack',
  },
  '/settings/security': {
    description: 'Configura la seguridad de tu cuenta, autenticación de dos pasos y contraseñas.',
    title: 'Seguridad - BoardStack',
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

function serializeForInlineScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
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

  if (normRoute === '/designs') {
    const queryString = req.url.includes('?') ? '?' + req.url.split('?')[1] : '';
    return res.redirect(301, `/${lang}/publications${queryString}`);
  }

  if (normRoute === '/account') {
    const queryString = req.url.includes('?') ? '?' + req.url.split('?')[1] : '';
    return res.redirect(302, `/${lang}/settings/account${queryString}`);
  }

  const indexData = getIndexTemplate();
  if (!indexData) {
    return res.status(404).send('BoardStack: index.html not found');
  }

  try {
    let html = indexData.content;
    const isStaticKnownRoute = normRoute !== '/c' && Object.prototype.hasOwnProperty.call(ROUTE_SEO, normRoute);
    const canvasMatch = normRoute.match(/^\/c\/([^/]+)$/);
    const isCanvasRoutePath = Boolean(canvasMatch);
    let isNotFound = !isStaticKnownRoute && !isCanvasRoutePath;

    const seo = ROUTE_SEO[normRoute] || (isCanvasRoutePath ? ROUTE_SEO['/c'] : ROUTE_SEO['/']);
    const appBaseUrl = config.appUrl.replace(/\/+$/, '') || `${req.protocol}://${req.get('host') || 'localhost'}`;
    const localizedUrl = `${appBaseUrl}/${lang}${normRoute === '/' ? '' : normRoute}`;

    let seoTitle = seo.title;
    let seoDescription = seo.description;
    let ogImageUrl = `${appBaseUrl}/logo.svg`;

    const user = await getValidatedCurrentUser(req, res);
    const accounts = user ? getLinkedAccounts(req) : [];
    const preferences = user ? await getUserPreferences(user.id).catch(() => null) : null;
    const preloadLinks: string[] = [];
    const inlineScripts: string[] = [];

    if (normRoute === '/') {
      try {
        const allCanvases = await listPublicCanvases(lang);
        const canvases = allCanvases.slice(0, 24);
        const hasMore = allCanvases.length > canvases.length;
        inlineScripts.push(
          `window.__INITIAL_CANVASES__ = ${serializeForInlineScript({ canvases, hasMore, lang })};`
        );
        for (const c of canvases.slice(0, 4)) {
          const previewHref = `/api/canvases/${encodeURIComponent(c.uuid)}/preview?v=${encodeURIComponent(String(c.updated_at || ''))}`;
          preloadLinks.push(`<link rel="preload" as="image" href="${escapeHtml(previewHref)}" fetchpriority="high">`);
        }
      } catch {}
    } else if (isCanvasRoutePath && canvasMatch) {
      if (!isValidCanvasUuid(canvasMatch[1])) {
        isNotFound = true;
      } else {
        try {
          const metaResult = await getCanvasMetaAndPlacementsByUuid(canvasMatch[1], lang);
          if (metaResult) {
            const canvasMeta = metaResult.canvas;
            seoTitle = `${canvasMeta.name} - BoardStack`;
            seoDescription = canvasMeta.description || ROUTE_SEO['/c'].description;
            const previewVersion = encodeURIComponent(String(canvasMeta.updated_at || ''));
            const previewPath = `/api/canvases/${encodeURIComponent(canvasMeta.uuid)}/preview${previewVersion ? `?v=${previewVersion}` : ''}`;
            ogImageUrl = `${appBaseUrl}${previewPath}`;
            preloadLinks.push(`<link rel="preload" as="image" href="${escapeHtml(previewPath)}" fetchpriority="high">`);

            let placements = metaResult.placements;
            if (user && placements.length > 0) {
              const votesMap = await getUserPlacementVotesMap(
                user.id,
                placements.map((pl) => pl.id)
              );
              placements = placements.map((pl) => ({
                ...pl,
                user_vote: votesMap.get(pl.id) || null,
              }));
            }

            inlineScripts.push(
              `window.__INITIAL_CANVAS_META__ = ${serializeForInlineScript({
                canvas: canvasMeta,
                lang,
                placements,
                uuid: canvasMeta.uuid,
              })};`
            );
          } else {
            isNotFound = true;
          }
        } catch {}
      }
    }

    if (isNotFound) {
      seoTitle = '404 - Página no encontrada - BoardStack';
      seoDescription = 'La página o el lienzo que buscas no existe o ya no está disponible en BoardStack.';
      inlineScripts.push('window.__INITIAL_NOT_FOUND__ = true;');
      html = html.replace(/<meta\s+name="robots"\s+content="[^"]*"/i, '<meta name="robots" content="noindex, nofollow"');
    }

    const isAuth = ['/login', '/register', '/forgot-password', '/reset-password'].includes(normRoute);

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
    const safeSeoTitle = escapeHtml(seoTitle);
    const safeSeoDesc = escapeHtml(seoDescription);
    const safeOgImageUrl = escapeHtml(ogImageUrl);

    html = html.replace(/<title>.*?<\/title>/i, `<title>${safeSeoTitle}</title>`);
    html = html.replace(/<meta\s+name="description"\s+content="[^"]*"/i, `<meta name="description" content="${safeSeoDesc}"`);
    html = html.replace(/<link\s+rel="canonical"\s+href="[^"]*"/i, `<link rel="canonical" href="${safeLocalizedUrl}"`);
    html = html.replace(/<link\s+rel="alternate"\s+hreflang="es"\s+href="[^"]*"/i, `<link rel="alternate" hreflang="es" href="${safeLocalizedUrl}"`);
    html = html.replace(/<link\s+rel="alternate"\s+hreflang="x-default"\s+href="[^"]*"/i, `<link rel="alternate" hreflang="x-default" href="${safeLocalizedUrl}"`);

    html = html.replace(/<meta\s+property="og:url"\s+content="[^"]*"/i, `<meta property="og:url" content="${safeLocalizedUrl}"`);
    html = html.replace(/<meta\s+property="og:title"\s+content="[^"]*"/i, `<meta property="og:title" content="${safeSeoTitle}"`);
    html = html.replace(/<meta\s+property="og:description"\s+content="[^"]*"/i, `<meta property="og:description" content="${safeSeoDesc}"`);
    html = html.replace(/<meta\s+property="og:image"\s+content="[^"]*"/i, `<meta property="og:image" content="${safeOgImageUrl}"`);
    html = html.replace(/<meta\s+property="og:locale"\s+content="[^"]*"/i, `<meta property="og:locale" content="${lang === 'es' ? 'es_ES' : `${lang}_${lang.toUpperCase()}`}"`);

    html = html.replace(/<meta\s+name="twitter:url"\s+content="[^"]*"/i, `<meta name="twitter:url" content="${safeLocalizedUrl}"`);
    html = html.replace(/<meta\s+name="twitter:title"\s+content="[^"]*"/i, `<meta name="twitter:title" content="${safeSeoTitle}"`);
    html = html.replace(/<meta\s+name="twitter:description"\s+content="[^"]*"/i, `<meta name="twitter:description" content="${safeSeoDesc}"`);
    html = html.replace(/<meta\s+name="twitter:image"\s+content="[^"]*"/i, `<meta name="twitter:image" content="${safeOgImageUrl}"`);

    const sessionPayload = user ? { accounts, preferences, user } : null;
    inlineScripts.unshift(`window.__INITIAL_SESSION__ = ${serializeForInlineScript(sessionPayload)};`);
    const headInjection = [
      ...preloadLinks,
      `<script>${inlineScripts.join('\n')}</script>`,
      '</head>',
    ].join('\n');
    html = html.replace('</head>', headInjection);

    if (isAuth) {
      html = html.replace('class="component-nav"', 'class="component-nav is-hidden"');
      html = html.replace('class="component-wrapper component-wrapper--full"', 'class="component-wrapper component-wrapper--full is-hidden"');
    }

    if (user) {
      html = html.replace('class="component-rail__item" data-ref="rail-item-login"', 'class="component-rail__item is-hidden" data-ref="rail-item-login"');
      html = html.replace('class="component-rail__item is-hidden" data-ref="rail-item-publications"', 'class="component-rail__item" data-ref="rail-item-publications"');
      html = html.replace('class="component-rail__user-box is-hidden" data-ref="avatar-container"', 'class="component-rail__user-box" data-ref="avatar-container"');

      const avatarSrc = (user.avatar_url && user.avatar_url.trim() !== '')
        ? escapeHtml(user.avatar_url)
        : `/api/avatar?name=${encodeURIComponent(user.username || user.email || 'User')}&size=80`;

      const placeholderDataUri = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'%3E%3C/svg%3E";
      html = html.replace(`data-ref="avatar-img" src="${placeholderDataUri}"`, `data-ref="avatar-img" src="${avatarSrc}"`);
      html = html.replace(`data-ref="active-account-avatar" src="${placeholderDataUri}"`, `data-ref="active-account-avatar" src="${avatarSrc}"`);

      const tier = user.subscription_tier === 'pro' ? 'pro' : 'free';
      html = html.replace('data-ref="btn-avatar"', `data-ref="btn-avatar" data-tier="${tier}"`);
      html = html.replace('data-ref="active-account-avatar-box"', `data-ref="active-account-avatar-box" data-tier="${tier}"`);

      const safeName = escapeHtml(user.username || '');
      const safeEmail = escapeHtml(user.email || '');
      html = html.replace('<span class="component-account-item__name" data-ref="active-account-name"></span>', `<span class="component-account-item__name" data-ref="active-account-name">${safeName}</span>`);
      html = html.replace('<span class="component-account-item__email" data-ref="active-account-email"></span>', `<span class="component-account-item__email" data-ref="active-account-email">${safeEmail}</span>`);
    } else {
      html = html.replace('class="component-rail__item" data-ref="rail-item-settings"', 'class="component-rail__item is-hidden" data-ref="rail-item-settings"');
    }

    res.setHeader('Cache-Control', 'no-store, private');
    res.status(isNotFound ? 404 : 200).type('html').send(html);
  } catch (err) {
    logger.system.error('Error serving index.html:', err);
    res.sendFile(indexData.path);
  }
});

app.use(errorHandlerMiddleware);

const server = http.createServer(app);

server.listen(PORT, HOST, async () => {
  logger.system.info(`[BoardStack] Server listening on http://${HOST}:${PORT}`);
  await Promise.allSettled([testDatabaseConnection(), testRedisConnection()]);
  void initCacheInvalidationSubscriber();
  void initS3Bucket();
  void runDatabaseHousekeeping();
  void warmPublicCanvasCaches();
});

const gracefulShutdown = async (signal: string, exitCode = 0): Promise<void> => {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  logger.system.info(`[BoardStack] Signal ${signal} received. Starting graceful shutdown...`);
  clearInterval(housekeepingInterval);

  const forceExitTimer = setTimeout(() => {
    logger.system.error('[BoardStack] Graceful shutdown timed out. Forcing exit.');
    process.exit(1);
  }, 10000);
  forceExitTimer.unref();

  try {
    await new Promise<void>((resolve) => {
      server.close(() => {
        logger.system.info('[BoardStack] HTTP server closed.');
        resolve();
      });
      if (typeof (server as any).closeIdleConnections === 'function') {
        (server as any).closeIdleConnections();
      }
    });
  } catch (err) {
    logger.system.error('[BoardStack] Error closing HTTP server:', err);
  }

  await Promise.allSettled([flushPendingCanvasPlacementEvents(), closeCacheInvalidationSubscriber()]);
  await Promise.allSettled([closeDatabasePools(), closeRedisConnection()]);
  clearTimeout(forceExitTimer);
  logger.system.info('[BoardStack] Database pools and Redis closed. Exiting.');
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