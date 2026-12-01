import { config } from '../config/env.config.js';
import { escapeHtml } from '../utils/html.util.js';
import { transporter } from '../config/mail.config.js';

async function sendVerificationCodeEmail(
  toEmail: string,
  username: string,
  code: string
): Promise<void> {
  const safeUsername = escapeHtml(username);
  const safeCode = escapeHtml(code);
  const subject = `${code} is your BoardStack verification code`;
  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #f4f4f5; margin: 0; padding: 24px; color: #111827; }
    .card { background: #ffffff; max-width: 480px; margin: 0 auto; border-radius: 16px; border: 1px solid #e2e8f0; padding: 32px; box-sizing: border-box; }
    .title { font-size: 22px; font-weight: 700; margin: 0 0 12px; color: #111827; }
    .subtitle { font-size: 14px; color: #4b5563; line-height: 1.5; margin: 0 0 24px; }
    .code-box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; text-align: center; font-size: 32px; font-weight: 700; letter-spacing: 6px; color: #111827; font-family: monospace; margin: 24px 0; }
    .footer { font-size: 12px; color: #9ca3af; line-height: 1.4; margin-top: 24px; text-align: center; }
  </style>
</head>
<body>
  <div class="card">
    <h1 class="title">Hello, ${safeUsername}</h1>
    <p class="subtitle">Use the following verification code to complete your BoardStack account setup. This code will expire in 10 minutes.</p>
    <div class="code-box">${safeCode}</div>
    <p class="subtitle">If you did not request this verification code, you can safely ignore this message.</p>
    <div class="footer">BoardStack &copy; ${new Date().getFullYear()}</div>
  </div>
</body>
</html>
  `.trim();

  await transporter.sendMail({
    from: config.smtp.from,
    html,
    subject,
    text: `Hello ${username}, your verification code is: ${code}. It expires in 10 minutes.`,
    to: toEmail,
  });
}

async function sendPasswordResetEmail(
  toEmail: string,
  resetUrl: string
): Promise<void> {
  const safeResetUrl = escapeHtml(resetUrl);
  const subject = 'Reset your BoardStack password';
  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #f4f4f5; margin: 0; padding: 24px; color: #111827; }
    .card { background: #ffffff; max-width: 480px; margin: 0 auto; border-radius: 16px; border: 1px solid #e2e8f0; padding: 32px; box-sizing: border-box; }
    .title { font-size: 22px; font-weight: 700; margin: 0 0 12px; color: #111827; }
    .subtitle { font-size: 14px; color: #4b5563; line-height: 1.5; margin: 0 0 24px; }
    .btn { display: inline-block; background-color: #000000; color: #ffffff !important; text-decoration: none; padding: 14px 28px; border-radius: 12px; font-weight: 600; font-size: 14px; text-align: center; }
    .footer { font-size: 12px; color: #9ca3af; line-height: 1.4; margin-top: 24px; text-align: center; }
  </style>
</head>
<body>
  <div class="card">
    <h1 class="title">Password Reset Request</h1>
    <p class="subtitle">We received a request to reset your password. Click the button below to choose a new password:</p>
    <div style="text-align: center; margin: 28px 0;">
      <a href="${safeResetUrl}" class="btn">Reset Password</a>
    </div>
    <p class="subtitle">This link will expire in 1 hour. If you did not request this, you can safely ignore this email.</p>
    <div class="footer">BoardStack &copy; ${new Date().getFullYear()}</div>
  </div>
</body>
</html>
  `.trim();

  await transporter.sendMail({
    from: config.smtp.from,
    html,
    subject,
    text: `We received a request to reset your password. Use the following link: ${resetUrl}. It expires in 1 hour.`,
    to: toEmail,
  });
}

async function sendEmailChangeCodeEmail(
  toEmail: string,
  code: string
): Promise<void> {
  const safeCode = escapeHtml(code);
  const subject = `${code} is your email change code for BoardStack`;
  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #f4f4f5; margin: 0; padding: 24px; color: #111827; }
    .card { background: #ffffff; max-width: 480px; margin: 0 auto; border-radius: 16px; border: 1px solid #e2e8f0; padding: 32px; box-sizing: border-box; }
    .title { font-size: 22px; font-weight: 700; margin: 0 0 12px; color: #111827; }
    .subtitle { font-size: 14px; color: #4b5563; line-height: 1.5; margin: 0 0 24px; }
    .code-box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; text-align: center; font-size: 32px; font-weight: 700; letter-spacing: 6px; color: #111827; font-family: monospace; margin: 24px 0; }
    .footer { font-size: 12px; color: #9ca3af; line-height: 1.4; margin-top: 24px; text-align: center; }
  </style>
</head>
<body>
  <div class="card">
    <h1 class="title">Email Change Request</h1>
    <p class="subtitle">Use the following verification code to authorize changing your email address. This code expires in 10 minutes.</p>
    <div class="code-box">${safeCode}</div>
    <p class="subtitle">If you did not request this change, please secure your account immediately.</p>
    <div class="footer">BoardStack &copy; ${new Date().getFullYear()}</div>
  </div>
</body>
</html>
  `.trim();

  await transporter.sendMail({
    from: config.smtp.from,
    html,
    subject,
    text: `Your email change code for BoardStack is: ${code}. It expires in 10 minutes.`,
    to: toEmail,
  });
}

interface CanvasPurchaseReceiptEmailParams {
  amountFormatted: string;
  canvasName: string;
  canvasUrl: string;
  currency: string;
  designsUrl: string;
  height: number;
  paymentReference: string;
  pixelCount: number;
  placementTitle: string | null;
  toEmail: string;
  username: string;
  width: number;
  x: number;
  y: number;
}

interface SubscriptionPaymentFailedEmailParams {
  billingUrl: string;
  toEmail: string;
  username: string;
}

function sanitizeMailHttpUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : '';
}

async function sendCanvasPurchaseReceiptEmail(
  params: CanvasPurchaseReceiptEmailParams
): Promise<void> {
  if (!config.smtp.host || !config.smtp.user || !params.toEmail) {
    return;
  }

  const safeUsername = escapeHtml(params.username || 'Customer');
  const safeCanvasName = escapeHtml(params.canvasName || 'Canvas');
  const displayTitle = params.placementTitle ? params.placementTitle : 'Untitled design';
  const safeTitle = escapeHtml(displayTitle);
  const safeCurrency = escapeHtml((params.currency || 'USD').toUpperCase());
  const safeAmount = escapeHtml(params.amountFormatted || '0.00');
  const safeReference = escapeHtml(params.paymentReference || '');
  const safeCanvasUrl = escapeHtml(sanitizeMailHttpUrl(params.canvasUrl));
  const safeDesignsUrl = escapeHtml(sanitizeMailHttpUrl(params.designsUrl));
  const dimensionsText = `${params.width} x ${params.height} px`;
  const positionText = `(${params.x}, ${params.y})`;
  const pixelsText = Number(params.pixelCount || 0).toLocaleString('en-US');

  const subject = `Payment Receipt: ${displayTitle} on ${params.canvasName}`;
  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #f4f4f5; margin: 0; padding: 24px; color: #111827; }
    .card { background: #ffffff; max-width: 520px; margin: 0 auto; border-radius: 16px; border: 1px solid #e2e8f0; padding: 32px; box-sizing: border-box; }
    .title { font-size: 22px; font-weight: 700; margin: 0 0 10px; color: #111827; }
    .subtitle { font-size: 14px; color: #4b5563; line-height: 1.5; margin: 0 0 20px; }
    .summary { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin: 20px 0; }
    .row { display: flex; justify-content: space-between; gap: 12px; padding: 6px 0; font-size: 13px; border-bottom: 1px solid #e5e7eb; }
    .row:last-child { border-bottom: none; }
    .label { color: #6b7280; }
    .value { color: #111827; font-weight: 600; text-align: right; }
    .actions { text-align: center; margin: 24px 0 8px; }
    .btn { display: inline-block; background-color: #000000; color: #ffffff !important; text-decoration: none; padding: 12px 24px; border-radius: 10px; font-weight: 600; font-size: 14px; margin: 4px; }
    .btn-secondary { display: inline-block; background-color: #ffffff; color: #111827 !important; border: 1px solid #d1d5db; text-decoration: none; padding: 11px 22px; border-radius: 10px; font-weight: 600; font-size: 14px; margin: 4px; }
    .footer { font-size: 12px; color: #9ca3af; line-height: 1.4; margin-top: 24px; text-align: center; }
  </style>
</head>
<body>
  <div class="card">
    <h1 class="title">Thank you for your purchase, ${safeUsername}</h1>
    <p class="subtitle">Your pixel placement on <strong>${safeCanvasName}</strong> is now live and confirmed.</p>
    <div class="summary">
      <div class="row"><span class="label">Canvas</span><span class="value">${safeCanvasName}</span></div>
      <div class="row"><span class="label">Design</span><span class="value">${safeTitle}</span></div>
      <div class="row"><span class="label">Position</span><span class="value">${escapeHtml(positionText)}</span></div>
      <div class="row"><span class="label">Dimensions</span><span class="value">${escapeHtml(dimensionsText)}</span></div>
      <div class="row"><span class="label">Pixels</span><span class="value">${escapeHtml(pixelsText)}</span></div>
      <div class="row"><span class="label">Total Paid</span><span class="value">$${safeAmount} ${safeCurrency}</span></div>
      <div class="row"><span class="label">Reference</span><span class="value">${safeReference}</span></div>
    </div>
    ${safeCanvasUrl || safeDesignsUrl ? `
    <div class="actions">
      ${safeCanvasUrl ? `<a href="${safeCanvasUrl}" class="btn">View Canvas</a>` : ''}
      ${safeDesignsUrl ? `<a href="${safeDesignsUrl}" class="btn-secondary">Manage My Designs</a>` : ''}
    </div>` : ''}
    <div class="footer">BoardStack &copy; ${new Date().getFullYear()}</div>
  </div>
</body>
</html>
  `.trim();

  await transporter.sendMail({
    from: config.smtp.from,
    html,
    subject,
    text: `Thank you ${params.username}, your placement "${displayTitle}" on ${params.canvasName} is confirmed. Position: ${positionText}, Size: ${dimensionsText}, Pixels: ${pixelsText}, Paid: $${params.amountFormatted} ${params.currency}, Ref: ${params.paymentReference}.`,
    to: params.toEmail,
  });
}

async function sendSubscriptionPaymentFailedEmail(
  params: SubscriptionPaymentFailedEmailParams
): Promise<void> {
  if (!config.smtp.host || !config.smtp.user || !params.toEmail) {
    return;
  }

  const safeUsername = escapeHtml(params.username || 'Customer');
  const safeBillingUrl = escapeHtml(sanitizeMailHttpUrl(params.billingUrl));
  const subject = 'Action Required: Your BoardStack Pro renewal payment failed';
  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #f4f4f5; margin: 0; padding: 24px; color: #111827; }
    .card { background: #ffffff; max-width: 480px; margin: 0 auto; border-radius: 16px; border: 1px solid #e2e8f0; padding: 32px; box-sizing: border-box; }
    .title { font-size: 22px; font-weight: 700; margin: 0 0 12px; color: #111827; }
    .subtitle { font-size: 14px; color: #4b5563; line-height: 1.5; margin: 0 0 24px; }
    .btn { display: inline-block; background-color: #000000; color: #ffffff !important; text-decoration: none; padding: 14px 28px; border-radius: 12px; font-weight: 600; font-size: 14px; text-align: center; }
    .footer { font-size: 12px; color: #9ca3af; line-height: 1.4; margin-top: 24px; text-align: center; }
  </style>
</head>
<body>
  <div class="card">
    <h1 class="title">Subscription Payment Failed</h1>
    <p class="subtitle">Hello ${safeUsername}, we could not process your latest BoardStack Pro renewal payment. Please update your payment method to keep your Pro benefits active.</p>
    ${safeBillingUrl ? `
    <div style="text-align: center; margin: 28px 0;">
      <a href="${safeBillingUrl}" class="btn">Review Billing</a>
    </div>` : ''}
    <div class="footer">BoardStack &copy; ${new Date().getFullYear()}</div>
  </div>
</body>
</html>
  `.trim();

  await transporter.sendMail({
    from: config.smtp.from,
    html,
    subject,
    text: `Hello ${params.username}, we could not process your BoardStack Pro renewal payment. Please review your billing settings${params.billingUrl ? `: ${params.billingUrl}` : '.'}`,
    to: params.toEmail,
  });
}

export {
  sendCanvasPurchaseReceiptEmail,
  sendEmailChangeCodeEmail,
  sendPasswordResetEmail,
  sendSubscriptionPaymentFailedEmail,
  sendVerificationCodeEmail
};

export type {
  CanvasPurchaseReceiptEmailParams,
  SubscriptionPaymentFailedEmailParams
};
