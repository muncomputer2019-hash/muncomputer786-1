export type Fast2SmsTemplatePurpose =
  | 'SERVICE_REQUEST'
  | 'LOGIN_OTP'
  | 'ACCOUNT_REGISTRATION'
  | 'PASSWORD_CHANGED'
  | 'TASK_COMPLETED'
  | 'PAYMENT_RECEIVED'
  | 'PORTAL_LOGIN_OTP';

export const FAST2SMS_TEMPLATE_PURPOSES: ReadonlyArray<{
  key: Fast2SmsTemplatePurpose;
  label: string;
}> = [
  { key: 'SERVICE_REQUEST', label: 'Service Request Registration' },
  { key: 'LOGIN_OTP', label: 'Login OTP Verification' },
  { key: 'ACCOUNT_REGISTRATION', label: 'Account Registration / User ID' },
  { key: 'PASSWORD_CHANGED', label: 'Password Change Notification' },
  { key: 'TASK_COMPLETED', label: 'Task Completion Notice' },
  { key: 'PAYMENT_RECEIVED', label: 'Payment Received Confirmation' },
  { key: 'PORTAL_LOGIN_OTP', label: 'Portal Login OTP' },
];

export const FAST2SMS_TEMPLATE_ENV_KEYS: Record<
  Fast2SmsTemplatePurpose,
  readonly string[]
> = {
  LOGIN_OTP: ['FAST2SMS_TPL_LOGIN_OTP', 'FAST2SMS_TEMPLATE_ID_LOGIN_OTP'],
  PORTAL_LOGIN_OTP: [
    'FAST2SMS_TPL_PORTAL_LOGIN_OTP',
    'FAST2SMS_TEMPLATE_ID_PORTAL_LOGIN_OTP',
    'FAST2SMS_TPL_LOGIN_OTP',
    'FAST2SMS_TEMPLATE_ID_LOGIN_OTP',
  ],
  PAYMENT_RECEIVED: ['FAST2SMS_TPL_PAYMENT_REC', 'FAST2SMS_TEMPLATE_ID_PAYMENT_RECEIVED'],
  TASK_COMPLETED: ['FAST2SMS_TPL_TASK_DONE', 'FAST2SMS_TEMPLATE_ID_TASK_COMPLETED'],
  SERVICE_REQUEST: ['FAST2SMS_TPL_SERVICE_REG', 'FAST2SMS_TEMPLATE_ID_SERVICE_REQUEST'],
  ACCOUNT_REGISTRATION: ['FAST2SMS_TPL_ACCOUNT_REG', 'FAST2SMS_TEMPLATE_ID_ACCOUNT_REGISTRATION'],
  PASSWORD_CHANGED: ['FAST2SMS_TPL_PASSWORD_CHANGED', 'FAST2SMS_TEMPLATE_ID_PASSWORD_CHANGED'],
};

export function readFast2SmsTemplateEnv(purpose: Fast2SmsTemplatePurpose): string {
  for (const envKey of FAST2SMS_TEMPLATE_ENV_KEYS[purpose]) {
    const val = (process.env[envKey] || '').trim();
    if (val) {
      return val;
    }
  }
  return '';
}

export function resolveLoginOtpEnvTemplateId(): string {
  return (
    process.env.FAST2SMS_TPL_LOGIN_OTP ||
    process.env.FAST2SMS_TEMPLATE_ID_LOGIN_OTP ||
    process.env.FAST2SMS_TEMPLATE_ID ||
    ''
  ).trim();
}

export interface DefaultFast2SmsGatewayConfig {
  apiKey: string;
  route: 'dlt' | 'dlt_manual' | 'otp' | 'q';
  senderId: string;
  templateId: string;
  templates: Record<Fast2SmsTemplatePurpose, string>;
}

/**
 * Legacy sealed credential fallback has been intentionally removed.
 * Fast2SMS credentials must be configured via server environment variables
 * (FAST2SMS_API_KEY, FAST2SMS_SENDER_ID, FAST2SMS_TPL_LOGIN_OTP / FAST2SMS_TEMPLATE_ID)
 * or encrypted Master Settings -> API Integrations in Firestore.
 */
export function getDefaultFast2SmsGatewayConfig(): DefaultFast2SmsGatewayConfig | null {
  return null;
}
