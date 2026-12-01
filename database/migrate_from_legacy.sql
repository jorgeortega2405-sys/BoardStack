INSERT IGNORE INTO boardstack_central.users (
  id,
  uuid,
  username,
  email,
  password_hash,
  google_id,
  google_email,
  avatar_url,
  status,
  two_factor_enabled,
  two_factor_secret,
  two_factor_recovery_codes,
  registration_ip,
  last_login_ip,
  last_login_at,
  created_at,
  updated_at
)
SELECT
  id,
  uuid,
  username,
  email,
  password_hash,
  google_id,
  google_email,
  avatar_url,
  'active',
  two_factor_enabled,
  two_factor_secret,
  two_factor_recovery_codes,
  registration_ip,
  last_login_ip,
  last_login_at,
  created_at,
  updated_at
FROM boardstack_db.users;

INSERT IGNORE INTO boardstack_central.user_preferences (
  user_id,
  theme,
  language,
  reduce_motion,
  high_contrast,
  extended_alerts,
  created_at,
  updated_at
)
SELECT
  user_id,
  theme,
  language,
  reduce_motion,
  high_contrast,
  extended_alerts,
  created_at,
  updated_at
FROM boardstack_db.user_preferences;

INSERT IGNORE INTO boardstack_app_template.user_app_profiles (
  user_id,
  subscription_tier,
  subscription_status,
  subscription_period_end,
  stripe_customer_id,
  stripe_subscription_id,
  storage_used_bytes,
  storage_limit_bytes,
  ai_tokens_balance,
  cancel_at_period_end,
  created_at,
  updated_at
)
SELECT
  id,
  subscription_tier,
  subscription_status,
  subscription_period_end,
  stripe_customer_id,
  stripe_subscription_id,
  storage_used_bytes,
  storage_limit_bytes,
  ai_tokens_balance,
  cancel_at_period_end,
  created_at,
  updated_at
FROM boardstack_db.users;

INSERT IGNORE INTO boardstack_app_template.subscriptions (
  id,
  user_id,
  plan_id,
  billing_type,
  billing_period,
  amount,
  currency,
  status,
  stripe_customer_id,
  stripe_subscription_id,
  stripe_payment_intent_id,
  cancel_at_period_end,
  current_period_start,
  current_period_end,
  created_at,
  updated_at
)
SELECT
  id,
  user_id,
  plan_id,
  billing_type,
  billing_period,
  amount,
  currency,
  status,
  stripe_customer_id,
  stripe_subscription_id,
  stripe_payment_intent_id,
  cancel_at_period_end,
  current_period_start,
  current_period_end,
  created_at,
  updated_at
FROM boardstack_db.subscriptions;

INSERT IGNORE INTO boardstack_app_template.purchases (
  id,
  user_id,
  plan_id,
  billing_type,
  billing_period,
  amount_total,
  currency,
  status,
  stripe_session_id,
  stripe_payment_intent_id,
  stripe_subscription_id,
  stripe_customer_id,
  created_at,
  updated_at
)
SELECT
  id,
  user_id,
  plan_id,
  billing_type,
  billing_period,
  amount_total,
  currency,
  status,
  stripe_session_id,
  stripe_payment_intent_id,
  stripe_subscription_id,
  stripe_customer_id,
  created_at,
  updated_at
FROM boardstack_db.purchases;

INSERT IGNORE INTO boardstack_central.user_apps (user_id, app_id, status, enrolled_via, first_access_at)
SELECT u.id, a.id, 'active', 'seed', COALESCE(u.last_login_at, u.created_at)
FROM boardstack_db.users u
CROSS JOIN boardstack_central.apps a
WHERE a.code = 'board_app_template';

INSERT IGNORE INTO boardstack_central.user_apps (user_id, app_id, status, enrolled_via, first_access_at)
SELECT ur.user_id, a.id, 'active', 'seed', CURRENT_TIMESTAMP
FROM boardstack_db.user_roles ur
INNER JOIN boardstack_db.roles old_r ON old_r.id = ur.role_id
CROSS JOIN boardstack_central.apps a
WHERE old_r.name IN ('SUPER_ADMIN', 'PLATFORM_ADMIN', 'SECURITY_ADMIN', 'SUPPORT_AGENT', 'BILLING_ADMIN', 'OPERATIONS_AGENT')
  AND a.code = 'board_app_admin';

INSERT IGNORE INTO boardstack_central.user_roles (user_id, role_id, app_id, assigned_at)
SELECT
  ur.user_id,
  new_r.id,
  CASE WHEN new_r.default_scope = 'global' THEN NULL ELSE a.id END,
  ur.assigned_at
FROM boardstack_db.user_roles ur
INNER JOIN boardstack_db.roles old_r ON old_r.id = ur.role_id
INNER JOIN boardstack_central.roles new_r ON new_r.code = CASE old_r.name
  WHEN 'SUPPORT_AGENT' THEN 'SUPPORT_L1'
  WHEN 'BILLING_ADMIN' THEN 'BILLING_MANAGER'
  ELSE old_r.name
END
LEFT JOIN boardstack_central.apps a ON a.code = 'board_app_template';
