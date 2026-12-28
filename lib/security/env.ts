import { z } from 'zod';

/**
 * @name emptyStringToUndefined
 * @description [Helper]: Normalizes blank environment variable assignments (`KEY=`) to `undefined`
 * so optional and defaulted Zod schemas evaluate cleanly.
 */
const emptyStringToUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

/**
 * @name ServerEnvSchema
 * @description [Security Governance]: Strict runtime validation schema for server-side
 * cryptographic keys, payment gateway secrets, and database credentials.
 */
const ServerEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  NEXT_PUBLIC_APP_URL: z.preprocess((val) => {
    const raw = emptyStringToUndefined(val);
    if (typeof raw === 'string' && raw.trim().length > 0) {
      // When deployed on Vercel, auto-heal misconfigured localhost URLs to staging
      const isCloud = process.env.VERCEL === '1' || Boolean(process.env.VERCEL_ENV);
      if (isCloud && (raw.includes('localhost') || raw.includes('127.0.0.1'))) {
        if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
        return 'https://rendystaging.vercel.app';
      }
      return raw.replace(/\/+$/, '');
    }
    // Fallback hierarchy for Vercel preview/production or local development
    if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
      return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
    }
    if (process.env.VERCEL_URL) {
      return `https://${process.env.VERCEL_URL}`;
    }
    if (process.env.VERCEL_ENV === 'preview' || process.env.VERCEL_ENV === 'production') {
      return 'https://rendystaging.vercel.app';
    }
    return 'http://localhost:3000';
  }, z.string().url('NEXT_PUBLIC_APP_URL must be a valid URL (e.g. http://localhost:3000)')),
  NEXT_PUBLIC_SUPABASE_URL: z.preprocess(
    emptyStringToUndefined,
    z.string().url('NEXT_PUBLIC_SUPABASE_URL must be a valid URL')
  ),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.preprocess(
    emptyStringToUndefined,
    z.string().min(20, 'NEXT_PUBLIC_SUPABASE_ANON_KEY is required')
  ),
  SUPABASE_SERVICE_ROLE_KEY: z.preprocess(
    emptyStringToUndefined,
    z.string().min(20, 'SUPABASE_SERVICE_ROLE_KEY is required')
  ),

  // 32-byte (64 hex characters) AES-256-GCM Master Key for Envelope Encryption
  ENCRYPTION_MASTER_KEY: z.preprocess(
    emptyStringToUndefined,
    z
      .string()
      .regex(/^[0-9a-fA-F]{64}$/, 'ENCRYPTION_MASTER_KEY must be exactly 64 hex characters (256-bit)')
  ),

  // Secret pepper for deterministic HMAC-SHA256 Blind Indexes on encrypted PII
  BLIND_INDEX_PEPPER: z.preprocess(
    emptyStringToUndefined,
    z.string().min(32, 'BLIND_INDEX_PEPPER must be at least 32 characters long')
  ),

  // Asymmetric EdDSA session signing secret
  SESSION_SIGNING_SECRET: z.preprocess(
    emptyStringToUndefined,
    z.string().min(48, 'SESSION_SIGNING_SECRET must be at least 48 characters long')
  ),

  // Stripe PCI-DSS Level 1 PSP Credentials
  STRIPE_SECRET_KEY: z.preprocess(
    emptyStringToUndefined,
    z.string().startsWith('sk_', 'STRIPE_SECRET_KEY must start with sk_test_ or sk_live_')
  ),
  STRIPE_WEBHOOK_SECRET: z.preprocess(
    emptyStringToUndefined,
    z.string().startsWith('whsec_', 'STRIPE_WEBHOOK_SECRET must start with whsec_')
  ),

  // Optional Redis credentials for distributed rate-limiting and idempotency locks
  UPSTASH_REDIS_REST_URL: z.preprocess(emptyStringToUndefined, z.string().url().optional()),
  UPSTASH_REDIS_REST_TOKEN: z.preprocess(emptyStringToUndefined, z.string().min(10).optional()),

  // Official WhatsApp Business Bot number for employee activation and portal links
  NEXT_PUBLIC_WHATSAPP_BOT_NUMBER: z.preprocess(
    (val) => {
      const cleaned =
        emptyStringToUndefined(val) ??
        emptyStringToUndefined(process.env.NEXT_WHATSAPP_BOT_NUMBER);
      if (typeof cleaned === 'string') {
        const digitsOnly = cleaned.replace(/\D/g, '');
        if (digitsOnly.length >= 10 && digitsOnly.length <= 15) {
          return digitsOnly;
        }
      }
      return '15556524428';
    },
    z
      .string()
      .regex(/^\d{10,15}$/, 'NEXT_PUBLIC_WHATSAPP_BOT_NUMBER must be digits only (e.g. 15556524428)')
      .default('15556524428')
  ),

  // Gmail SMTP credentials for transactional invitation emails (Nodemailer)
  GMAIL_USER: z.preprocess(emptyStringToUndefined, z.string().email().optional()),
  GMAIL_APP_PASSWORD: z.preprocess(emptyStringToUndefined, z.string().min(8).optional()),
  SMTP_FROM_NAME: z.preprocess(emptyStringToUndefined, z.string().optional().default('Rendy')),

  // Legacy Resend configuration (optional: kept for backwards-compatibility)
  RESEND_API_KEY: z.preprocess(emptyStringToUndefined, z.string().optional()),
  RESEND_FROM_EMAIL: z.preprocess(emptyStringToUndefined, z.string().optional()),
});

export type ServerEnv = z.infer<typeof ServerEnvSchema>;

/**
 * @name validateServerEnvironment
 * @description [Business Logic]: Validates all critical security environment variables
 * before serving traffic. Terminates the process immediately if any secret is missing or weak.
 */
function validateServerEnvironment(): ServerEnv {
  const parsed = ServerEnvSchema.safeParse(process.env);

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join(' | ');

    console.error('❌ [CRITICAL SECURITY FAILURE] Invalid or missing environment variables:');
    for (const issue of parsed.error.issues) {
      console.error(`   - ${issue.path.join('.')}: ${issue.message}`);
    }

    if (process.env.NODE_ENV === 'production') {
      process.exit(1);
    }

    throw new Error(`Server startup aborted due to invalid security configuration -> ${details}`);
  }

  return parsed.data;
}

export const serverEnv: ServerEnv = validateServerEnvironment();