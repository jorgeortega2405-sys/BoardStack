import {
  assignUserRoleHandler,
  enrollUserAppHandler,
  getAdminContextHandler,
  getAppsHandler,
  getAuditLogsHandler,
  getBillingHandler,
  getOverviewHandler,
  getRolesHandler,
  getUsersHandler,
  revokeUserRoleHandler,
  toggleAppPageHandler,
  updateUserStatusHandler,
} from '../controllers/admin.controller.js';
import {
  createAdminCanvasHandler,
  listAdminCanvasesHandler,
  toggleAdminCanvasClosedHandler,
  toggleAdminCanvasStatusHandler,
  translateAdminCanvasHandler,
  updateAdminCanvasHandler,
} from '../controllers/admin-canvases.controller.js';
import { asyncHandler } from '../middlewares/async.middleware.js';
import { createRateLimiter } from '../middlewares/rate-limit.middleware.js';
import { requireAdminAuth, requireScopedPermission } from '../middlewares/auth.middleware.js';
import { Router } from 'express';

const router = Router();

const adminActionLimiter = createRateLimiter({
  keyPrefix: 'rl:admin:actions',
  maxRequests: 120,
  windowSeconds: 60,
});

router.use('/admin', requireAdminAuth);

router.get('/admin/context', asyncHandler(getAdminContextHandler));
router.get('/admin/overview', requireScopedPermission('admin:overview:view'), asyncHandler(getOverviewHandler));

router.get('/admin/users', requireScopedPermission('admin:users:view'), asyncHandler(getUsersHandler));
router.patch('/admin/users/:id/status', adminActionLimiter, requireScopedPermission('admin:users:manage'), asyncHandler(updateUserStatusHandler));
router.post('/admin/users/:id/apps', adminActionLimiter, requireScopedPermission('admin:users:manage'), asyncHandler(enrollUserAppHandler));
router.post('/admin/users/:id/roles', adminActionLimiter, requireScopedPermission('admin:roles:assign'), asyncHandler(assignUserRoleHandler));
router.delete('/admin/users/:id/roles', adminActionLimiter, requireScopedPermission('admin:roles:assign'), asyncHandler(revokeUserRoleHandler));

router.get('/admin/roles', requireScopedPermission('admin:roles:view'), asyncHandler(getRolesHandler));

router.get('/admin/apps', requireScopedPermission('admin:apps:view', 'global'), asyncHandler(getAppsHandler));
router.patch('/admin/apps/pages/:pageId', adminActionLimiter, requireScopedPermission('admin:apps:manage', 'global'), asyncHandler(toggleAppPageHandler));

router.get('/admin/billing', requireScopedPermission('billing:view'), asyncHandler(getBillingHandler));
router.get('/admin/audit', requireScopedPermission('audit:read'), asyncHandler(getAuditLogsHandler));

router.get('/admin/canvases', requireScopedPermission('admin:overview:view'), asyncHandler(listAdminCanvasesHandler));
router.post('/admin/canvases', adminActionLimiter, requireScopedPermission('operations:manage'), asyncHandler(createAdminCanvasHandler));
router.post('/admin/canvases/translate', adminActionLimiter, requireScopedPermission('operations:manage'), asyncHandler(translateAdminCanvasHandler));
router.patch('/admin/canvases/:uuid', adminActionLimiter, requireScopedPermission('operations:manage'), asyncHandler(updateAdminCanvasHandler));
router.patch('/admin/canvases/:uuid/closed', adminActionLimiter, requireScopedPermission('operations:manage'), asyncHandler(toggleAdminCanvasClosedHandler));
router.patch('/admin/canvases/:uuid/status', adminActionLimiter, requireScopedPermission('operations:manage'), asyncHandler(toggleAdminCanvasStatusHandler));

export default router;
