'use client';

/**
 * @file PaymentMethodIcon.tsx
 * @description [UI Atom]: Renders the representative Lucide icon and color styling
 * for a corporate payment method consistently across modals, admin cards, and employee views.
 */

import React from 'react';
import {
  ArrowLeftRight,
  Banknote,
  Coins,
  CreditCard,
  Landmark,
  Receipt,
  Smartphone,
  Wallet,
} from 'lucide-react';
import {
  PAYMENT_METHOD_ICON_OPTIONS,
  resolvePaymentMethodIconKey,
  type PaymentMethodIconKey,
} from './types';

const ICON_COMPONENTS: Record<
  PaymentMethodIconKey,
  React.ComponentType<{ className?: string }>
> = {
  'credit-card': CreditCard,
  wallet: Wallet,
  banknote: Banknote,
  landmark: Landmark,
  'arrow-left-right': ArrowLeftRight,
  coins: Coins,
  smartphone: Smartphone,
  receipt: Receipt,
};

const OPTION_MAP = new Map(PAYMENT_METHOD_ICON_OPTIONS.map((opt) => [opt.id, opt]));

/**
 * @name resolvePaymentMethodVisual
 * @description [UI Helper]: Resolves icon component, accent color, and badge label
 * for a payment method using its persisted icon key or legacy name inference.
 */
export function resolvePaymentMethodVisual(nombre: string, icono?: string | null) {
  const key = resolvePaymentMethodIconKey(nombre, icono);
  const meta = OPTION_MAP.get(key) ?? PAYMENT_METHOD_ICON_OPTIONS[0];
  return {
    key,
    Icon: ICON_COMPONENTS[key],
    colorClass: meta.accentClass,
    badge: meta.badge,
    label: meta.label,
  };
}

/**
 * @name PaymentMethodGlyph
 * @description [UI Component]: Lightweight icon glyph element keyed by `iconKey`.
 */
export function PaymentMethodGlyph({
  iconKey,
  className = 'w-5 h-5',
}: {
  iconKey: PaymentMethodIconKey;
  className?: string;
}) {
  const IconComp = ICON_COMPONENTS[iconKey] ?? CreditCard;
  return <IconComp className={className} />;
}
