'use client';

/**
 * @file FiscalDisclaimerBanner.tsx
 * @description [UI Atom]: Renders a non-intrusive Stitch-themed compliance notice
 * clarifying that exported accounting data is for informational/review purposes only
 * and must be audited by a certified accountant before tax filing.
 */

import React from 'react';
import { AlertTriangle, Info } from 'lucide-react';
import { FISCAL_REPORT_DISCLAIMER } from '@/lib/constants/disclaimers';

interface FiscalDisclaimerBannerProps {
  variant?: 'default' | 'compact';
  className?: string;
}

/**
 * @name FiscalDisclaimerBanner
 * @description [Business Logic]: Displays clear accounting review guidance across
 * financial export screens to prevent direct reliance on automated OCR/report exports
 * as official tax filings.
 */
export function FiscalDisclaimerBanner({
  variant = 'default',
  className = '',
}: FiscalDisclaimerBannerProps) {
  if (variant === 'compact') {
    return (
      <div
        role="note"
        aria-label="Aviso sobre validez fiscal del reporte"
        className={`flex items-start sm:items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-tertiary-container/10 text-xs text-on-surface-variant ${className}`}
      >
        <Info className="w-4 h-4 text-tertiary-fixed-dim shrink-0 mt-0.5 sm:mt-0" />
        <p className="leading-relaxed">
          <strong className="text-tertiary-fixed-dim font-semibold">Nota contable:</strong>{' '}
          {FISCAL_REPORT_DISCLAIMER.shortSummary}
        </p>
      </div>
    );
  }

  return (
    <div
      role="note"
      aria-label="Aviso legal e informativo del reporte exportado"
      className={`rounded-xl bg-tertiary-container/10 p-4 flex items-start gap-3.5 ${className}`}
    >
      <div className="w-9 h-9 rounded-xl bg-tertiary-container/20 text-tertiary-fixed-dim flex items-center justify-center shrink-0 mt-0.5">
        <AlertTriangle className="w-4 h-4" />
      </div>
      <div className="flex flex-col gap-1 min-w-0">
        <span className="text-xs sm:text-sm font-bold text-tertiary-fixed-dim">
          {FISCAL_REPORT_DISCLAIMER.title}
        </span>
        <p className="text-xs text-on-surface-variant leading-relaxed">
          {FISCAL_REPORT_DISCLAIMER.body}
        </p>
      </div>
    </div>
  );
}
