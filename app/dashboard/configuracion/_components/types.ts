/**
 * @file types.ts
 * @description [Domain Model]: Shared TypeScript interfaces and formatting helpers
 * for the Organization & Configuration dashboard (/dashboard/configuracion).
 */

export type Empresa = {
  id: string;
  nombre: string;
  moneda: string;
  creado_en: string;
  us_tax_exempt?: boolean;
  url_certificado_tax_exempt?: string | null;
  nombre_certificado_usa?: string | null;
  url_certificado_usa?: string | null;
};

export type Usuario = {
  id: string;
  nombre: string;
  email: string | null;
  telefono_whatsapp: string | null;
  rol?: string;
  role?: string;
  department?: string | null;
  creado_en: string;
  activo?: boolean;
};

export type ProyectoParticipant = {
  id: string;
  nombre: string;
  email?: string | null;
};

export type Proyecto = {
  id: string;
  nombre: string;
  activo: boolean;
  creado_en: string;
  pais?: string | null;
  ciudad?: string | null;
  monedas?: string[];
  presupuesto?: number | null;
  moneda_presupuesto?: string | null;
  participantes?: ProyectoParticipant[];
};

export const PROJECT_SUPPORTED_CURRENCIES = ['USD', 'VES', 'EUR', 'COP', 'MXN'] as const;
export type ProjectCurrencyCode = (typeof PROJECT_SUPPORTED_CURRENCIES)[number];

export const PROJECT_COUNTRY_SUGGESTIONS = [
  'Venezuela',
  'Estados Unidos',
  'México',
  'Colombia',
  'España',
  'Panamá',
  'Chile',
  'Perú',
  'Argentina',
  'Ecuador',
  'República Dominicana',
] as const;

/**
 * @name formatProjectCurrencies
 * @description [Business Logic]: Formats project currencies for display.
 * Single currency renders directly (e.g., "USD"), while multiple currencies render as
 * "Multimoneda (VES, USD)".
 */
export function formatProjectCurrencies(monedas?: string[] | null): string {
  const normalized = (monedas ?? []).filter((c) => typeof c === 'string' && c.trim().length > 0);
  if (normalized.length === 0) return 'USD';
  if (normalized.length === 1) return normalized[0];
  return `Multimoneda (${normalized.join(', ')})`;
}

/**
 * @name formatProjectBudget
 * @description [Business Logic]: Formats an optional project budget with its designated currency
 * or returns `"Sin límite"` when no budget cap is configured.
 */
export function formatProjectBudget(
  presupuesto?: number | null,
  moneda?: string | null
): string {
  if (presupuesto == null || !Number.isFinite(presupuesto) || presupuesto <= 0) {
    return 'Sin límite';
  }
  const currency = (moneda || 'USD').trim().toUpperCase();
  const formattedNumber = presupuesto.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (currency === 'VES') {
    return `Bs. ${formattedNumber} VES`;
  }
  if (currency === 'EUR') {
    return `€${formattedNumber} EUR`;
  }
  return `$${formattedNumber} ${currency}`;
}

/**
 * @name formatPhoneDisplay
 * @description [UI Helper]: Ensures WhatsApp phone numbers render with exactly one leading '+'
 * regardless of whether the stored value already includes an E.164 prefix.
 */
export function formatPhoneDisplay(phone?: string | null): string {
  const trimmed = (phone ?? '').trim();
  if (!trimmed) return '—';
  const digits = trimmed.replace(/[^\d]/g, '');
  if (!digits) return trimmed;
  return `+${digits}`;
}

export const PAYMENT_METHOD_ICON_KEYS = [
  'credit-card',
  'wallet',
  'banknote',
  'landmark',
  'arrow-left-right',
  'coins',
  'smartphone',
  'receipt',
] as const;

export type PaymentMethodIconKey = (typeof PAYMENT_METHOD_ICON_KEYS)[number];

export interface PaymentMethodIconOption {
  id: PaymentMethodIconKey;
  label: string;
  shortLabel: string;
  badge: string;
  accentClass: string;
}

export const PAYMENT_METHOD_ICON_OPTIONS: ReadonlyArray<PaymentMethodIconOption> = [
  {
    id: 'credit-card',
    label: 'Tarjeta Crédito / Débito',
    shortLabel: 'Tarjeta',
    badge: 'TARJETA',
    accentClass: 'text-secondary',
  },
  {
    id: 'wallet',
    label: 'Tarjeta Corporativa / Billetera',
    shortLabel: 'Corporativa',
    badge: 'CORPORATIVO',
    accentClass: 'text-primary',
  },
  {
    id: 'banknote',
    label: 'Efectivo / Caja Chica',
    shortLabel: 'Efectivo',
    badge: 'EFECTIVO',
    accentClass: 'text-tertiary-fixed',
  },
  {
    id: 'landmark',
    label: 'Cuenta Bancaria',
    shortLabel: 'Banco',
    badge: 'BANCO',
    accentClass: 'text-secondary',
  },
  {
    id: 'arrow-left-right',
    label: 'Transferencia / Zelle',
    shortLabel: 'Transferencia',
    badge: 'TRANSFERENCIA',
    accentClass: 'text-primary',
  },
  {
    id: 'coins',
    label: 'Divisas / Multimoneda',
    shortLabel: 'Divisas',
    badge: 'DIVISAS',
    accentClass: 'text-tertiary-fixed',
  },
  {
    id: 'smartphone',
    label: 'Pago Móvil / App Digital',
    shortLabel: 'Digital',
    badge: 'DIGITAL',
    accentClass: 'text-secondary',
  },
  {
    id: 'receipt',
    label: 'Vale / Recibo Corporativo',
    shortLabel: 'Vale',
    badge: 'CORPORATIVO',
    accentClass: 'text-primary',
  },
];

/**
 * @name resolvePaymentMethodIconKey
 * @description [UI Helper]: Returns a validated PaymentMethodIconKey from stored DB metadata
 * or infers an appropriate default from the payment method display name for legacy rows.
 */
export function resolvePaymentMethodIconKey(
  nombre: string,
  icono?: string | null
): PaymentMethodIconKey {
  if (icono && (PAYMENT_METHOD_ICON_KEYS as readonly string[]).includes(icono)) {
    return icono as PaymentMethodIconKey;
  }
  const lower = (nombre || '').toLowerCase();
  if (lower.includes('efectivo') || lower.includes('caja')) return 'banknote';
  if (lower.includes('zelle') || lower.includes('transfer')) return 'arrow-left-right';
  if (lower.includes('billetera') || lower.includes('wallet')) return 'wallet';
  if (lower.includes('banco') || lower.includes('cuenta')) return 'landmark';
  if (lower.includes('movil') || lower.includes('móvil') || lower.includes('app')) return 'smartphone';
  if (lower.includes('divisa') || lower.includes('usd') || lower.includes('crypto')) return 'coins';
  return 'credit-card';
}

export type Metodo = {
  id: string;
  nombre: string;
  icono?: string | null;
  activo?: boolean;
  creado_en: string;
  participantes?: ProyectoParticipant[];
};

export type SubscriptionInfo = {
  id: string;
  plan_id: string;
  billing_cycle: string;
  status: string;
  trial_end: string;
  cancel_at_period_end: boolean;
  card_brand: string | null;
  card_last4: string | null;
};

export type PendingInvitation = {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  department: string;
  status: string;
  expires_at: string;
};

export type ConfigTabId =
  | 'usuarios'
  | 'categorias'
  | 'proyectos'
  | 'metodos'
  | 'suscripcion'
  | 'fiscal';

export function getCompanyMonogram(name: string): string {
  const parts = (name || 'RD').trim().split(/\s+/);
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return (parts[0] ? parts[0].substring(0, 2) : 'RD').toUpperCase();
}
