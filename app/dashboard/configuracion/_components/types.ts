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

export type Metodo = {
  id: string;
  nombre: string;
  creado_en: string;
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
