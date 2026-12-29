/**
 * @file reportes.ts
 * @description [Domain Model]: Client-safe accounting report filters, export scope helpers,
 * and normalized line-item contracts shared across server actions and client UI components.
 */

import type { EstadoTaxUSA } from '@/lib/services/usaTaxEngine';

export type ReportExportScope = 'ALL' | 'GASTOS' | 'REEMBOLSOS';

export type ReportExpenseTypeFilter =
  | 'ALL'
  | 'GASTOS'
  | 'REEMBOLSOS'
  | 'VIATICOS'
  | 'CORPORATIVO';

export interface ReportFilters {
  dateFrom?: string;
  dateTo?: string;
  currency?: string;
  projectId?: string;
  projectName?: string;
  employeeId?: string;
  employeeName?: string;
  expenseType?: ReportExpenseTypeFilter;
  status?: string;
}

export interface ReportExpenseItem {
  id: string;
  expenseDate: string;
  createdAt: string;
  isReimbursement: boolean;
  expenseType: 'Viático' | 'Reembolso' | 'Tarjeta Corporativa';
  employeeName: string;
  projectName: string;
  paymentMethodName?: string | null;
  category: string;
  merchantName: string;
  merchantTaxId: string | null;
  taxIdType: string;
  invoiceNumber: string | null;
  concept: string | null;
  jurisdictionName: string;
  originalCurrency: string;
  nominalAmount: number;
  exchangeRate: number;
  taxBaseLocal: number;
  exemptLocal: number;
  vatLocal: number;
  specialTaxLocal: number;
  totalLocal: number;
  totalUsd: number;
  status: string;
  receiptUrl: string | null;

  // ── Reimbursement Resolution Audit Fields ──
  resolutionStatus?: 'APROBADO_TOTAL' | 'APROBADO_PARCIAL' | 'RECHAZADO' | string | null;
  approvedAmountUsd?: number | null;
  approvedAmountLocal?: number | null;
  resolutionReason?: string | null;
  resolvedAt?: string | null;
  transferDate?: string | null;
  paymentProofUrl?: string | null;

  // ── USA Tax Audit & Geography ──
  countryCode?: 'US' | 'VE' | 'MX' | 'OTRO' | string;
  stateRegion?: string | null;
  city?: string | null;
  zipCode?: string | null;
  tieneSalesTax?: boolean;
  usaTaxStatus?: EstadoTaxUSA | string;
  subtotalUsd?: number;
  salesTaxUsd?: number;
  tipUsd?: number;

  // ── Fiscal Validity & Document Classification ──
  hasFiscalValidity?: boolean;
  documentType?: string;
}

/**
 * @name resolveNormalizedReportScope
 * @description [Business Logic]: Maps UI and legacy history filter values into one of
 * the three canonical Excel workbook sheet configurations: `'REEMBOLSOS'`, `'GASTOS'`, or `'ALL'`.
 */
export function resolveNormalizedReportScope(
  expenseType?: ReportExpenseTypeFilter
): ReportExportScope {
  if (expenseType === 'REEMBOLSOS') return 'REEMBOLSOS';
  if (
    expenseType === 'GASTOS' ||
    expenseType === 'VIATICOS' ||
    expenseType === 'CORPORATIVO'
  ) {
    return 'GASTOS';
  }
  return 'ALL';
}
