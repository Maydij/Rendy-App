/**
 * @file reportExport.service.ts
 * @description [Business Logic]: Shared tenant-isolated accounting report orchestration service
 * used by both binary Route Handlers (`POST /api/reportes/export`) and Server Actions.
 * Validates input filters strictly, enforces role-based isolation (`ADMIN` vs `EMPLOYEE`),
 * queries PostgreSQL with schema fallback, computes multi-jurisdiction fiscal breakdowns,
 * generates the `.xlsx` binary workbook, and logs the export audit entry.
 */

import { z } from 'zod';
import { supabaseServer } from '@/lib/supabase-server';
import { normalizeMoneda, getExchangeRates } from '@/lib/currency';
import { computeFiscalBreakdown } from '@/lib/services/taxRulesEngine';
import {
  generateAccountingExcelReport,
  NoDataToExportError,
} from '@/lib/services/excelReportGenerator';
import type { AuthenticatedSessionPayload } from '@/lib/security/session';
import {
  formatNoDataToExportMessage,
  resolveNormalizedReportScope,
  type ReportExpenseItem,
  type ReportExpenseTypeFilter,
  type ReportExportErrorCode,
  type ReportExportScope,
  type ReportFilters,
  type ReportHistoryItem,
} from '@/lib/types/reportes';

export const ReportFiltersSchema = z
  .object({
    dateFrom: z
      .string()
      .trim()
      .refine((v) => v === '' || /^\d{4}-\d{2}-\d{2}$/.test(v), 'Fecha inicial inválida')
      .optional(),
    dateTo: z
      .string()
      .trim()
      .refine((v) => v === '' || /^\d{4}-\d{2}-\d{2}$/.test(v), 'Fecha final inválida')
      .optional(),
    currency: z.string().trim().max(16).optional(),
    projectId: z.string().trim().max(64).optional(),
    employeeId: z.string().trim().max(64).optional(),
    expenseType: z
      .enum(['ALL', 'GASTOS', 'REEMBOLSOS', 'VIATICOS', 'CORPORATIVO'])
      .optional(),
    projectName: z.string().trim().max(200).optional(),
    employeeName: z.string().trim().max(200).optional(),
  })
  .strict();

export interface GeneratedReportBinaryResult {
  success: boolean;
  statusCode: number;
  error?: string;
  empty?: boolean;
  code?: ReportExportErrorCode;
  buffer?: Uint8Array;
  filename?: string;
  totalCount?: number;
  totalUsd?: number;
  detectedCurrencies?: string[];
  historyItem?: ReportHistoryItem;
}

interface RawReportExpenseRow {
  id: string;
  fecha_gasto: string | null;
  creado_en: string | null;
  es_reembolso: boolean | null;
  metodo_pago_id: string | null;
  viatico_id: string | null;
  solicitud_id: string | null;
  usuario_id: string | null;
  proyecto_id: string | null;
  categoria: string | null;
  comercio: string | null;
  rif_comercio: string | null;
  numero_factura: string | null;
  concepto: string | null;
  moneda: string | null;
  moneda_original: string | null;
  monto: number | string | null;
  tasa_cambio: number | string | null;
  base_imponible_ves: number | string | null;
  exento_ves: number | string | null;
  iva_ves: number | string | null;
  igtf_ves: number | string | null;
  monto_ves: number | string | null;
  monto_usd: number | string | null;
  estado: string | null;
  comentario_rechazo: string | null;
  url_comprobante: string | null;
  url_comprobante_pago: string | null;
  fecha_transferencia: string | null;
  datos_ocr: Record<string, unknown> | null;
  pais_gasto: string | null;
  estado_region: string | null;
  ciudad: string | null;
  codigo_postal: string | null;
  estado_tax_usa: string | null;
  subtotal_usd: number | string | null;
  sales_tax_usd: number | string | null;
  propina_usd: number | string | null;
  estado_resolucion?: string | null;
  monto_aprobado_usd?: number | string | null;
  monto_aprobado_original?: number | string | null;
  motivo_resolucion?: string | null;
  resuelto_en?: string | null;
  tiene_validez_fiscal?: boolean | null;
  tiene_sales_tax?: boolean | null;
  tipo_documento?: string | null;
}

const BASE_GASTOS_REPORT_SELECT = `
  id,
  fecha_gasto,
  creado_en,
  es_reembolso,
  metodo_pago_id,
  viatico_id,
  solicitud_id,
  usuario_id,
  proyecto_id,
  categoria,
  comercio,
  rif_comercio,
  numero_factura,
  concepto,
  moneda,
  moneda_original,
  monto,
  tasa_cambio,
  base_imponible_ves,
  exento_ves,
  iva_ves,
  igtf_ves,
  monto_ves,
  monto_usd,
  estado,
  comentario_rechazo,
  url_comprobante,
  url_comprobante_pago,
  fecha_transferencia,
  datos_ocr,
  pais_gasto,
  estado_region,
  ciudad,
  codigo_postal,
  estado_tax_usa,
  subtotal_usd,
  sales_tax_usd,
  propina_usd
`;

const RESOLUTION_GASTOS_SELECT = `
  ${BASE_GASTOS_REPORT_SELECT},
  estado_resolucion,
  monto_aprobado_usd,
  monto_aprobado_original,
  motivo_resolucion,
  resuelto_en
`;

function toFiniteNumber(val: unknown, fallback = 0): number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : fallback;
  if (typeof val === 'string') {
    const parsed = Number(val.trim());
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

function toNullableFiniteNumber(val: unknown): number | null {
  if (val == null || val === '') return null;
  const parsed = Number(val);
  return Number.isFinite(parsed) ? parsed : null;
}

function isMissingResolutionColumnsError(
  err: { code?: string | null; message?: string | null } | null
): boolean {
  if (!err) return false;
  const code = err.code ?? '';
  const msg = err.message ?? '';
  return (
    code === 'PGRST204' ||
    code === '42703' ||
    msg.includes('estado_resolucion') ||
    msg.includes('monto_aprobado_usd') ||
    msg.includes('monto_aprobado_original') ||
    msg.includes('motivo_resolucion') ||
    msg.includes('resuelto_en') ||
    msg.includes('schema cache')
  );
}

/**
 * @name resolveTrueCurrency
 * @description [Business Logic]: Resolves the authentic original currency of a receipt by
 * checking explicit transaction fields and raw OCR extractions, avoiding default fallback pollution.
 */
export function resolveTrueCurrency(g: {
  moneda?: string | null;
  moneda_original?: string | null;
  datos_ocr?: Record<string, unknown> | null;
}): string {
  const ocrMoneda = g.datos_ocr?.moneda as string | undefined;

  if (g.moneda && g.moneda !== 'VES') {
    return normalizeMoneda(g.moneda);
  }

  if (ocrMoneda && ocrMoneda !== 'VES' && ocrMoneda !== 'Bs' && ocrMoneda !== 'BS') {
    return normalizeMoneda(ocrMoneda);
  }

  if (g.moneda_original && g.moneda_original !== 'VES') {
    return normalizeMoneda(g.moneda_original);
  }

  const candidate = g.moneda || ocrMoneda || g.moneda_original || 'USD';
  return normalizeMoneda(candidate);
}

async function queryReportExpenses(params: {
  empresaId: string;
  enforcedEmployeeId?: string;
  filters: ReportFilters;
  rawTypeFilter: ReportExpenseTypeFilter;
  exportScope: ReportExportScope;
}) {
  const buildQuery = (selectClause: string) => {
    let query = supabaseServer
      .from('gastos')
      .select(selectClause)
      .eq('empresa_id', params.empresaId);

    if (params.enforcedEmployeeId) {
      query = query.eq('usuario_id', params.enforcedEmployeeId);
    }

    if (params.filters.dateFrom) {
      query = query.gte('fecha_gasto', params.filters.dateFrom);
    }
    if (params.filters.dateTo) {
      query = query.lte('fecha_gasto', params.filters.dateTo);
    }

    // Reimbursements have proyecto_id = null, so skip project filter when exporting reimbursements only
    if (
      params.exportScope !== 'REEMBOLSOS' &&
      params.filters.projectId &&
      params.filters.projectId !== 'ALL'
    ) {
      query = query.eq('proyecto_id', params.filters.projectId);
    }

    if (params.rawTypeFilter === 'REEMBOLSOS') {
      query = query.eq('es_reembolso', true);
    } else if (params.rawTypeFilter === 'GASTOS') {
      query = query.eq('es_reembolso', false);
    } else if (params.rawTypeFilter === 'VIATICOS') {
      query = query
        .eq('es_reembolso', false)
        .or('viatico_id.not.is.null,solicitud_id.not.is.null');
    } else if (params.rawTypeFilter === 'CORPORATIVO') {
      query = query
        .eq('es_reembolso', false)
        .not('metodo_pago_id', 'is', null)
        .is('viatico_id', null)
        .is('solicitud_id', null);
    }

    return query.order('fecha_gasto', { ascending: false });
  };

  const primaryRes = await buildQuery(RESOLUTION_GASTOS_SELECT);
  if (!primaryRes.error) {
    return {
      data: (primaryRes.data ?? []) as unknown as RawReportExpenseRow[],
      error: null,
    };
  }

  if (isMissingResolutionColumnsError(primaryRes.error)) {
    const fallbackRes = await buildQuery(BASE_GASTOS_REPORT_SELECT);
    return {
      data: (fallbackRes.data ?? []) as unknown as RawReportExpenseRow[],
      error: fallbackRes.error,
    };
  }

  return { data: [] as RawReportExpenseRow[], error: primaryRes.error };
}

/**
 * @name executeAccountingReportExport
 * @description [Business Logic]: Validates request filters, enforces multi-tenant and role
 * isolation, normalizes financial rows across currencies and jurisdictions, constructs the
 * `.xlsx` workbook buffer, and records the audit entry in `reportes_generados`.
 */
export async function executeAccountingReportExport(
  session: AuthenticatedSessionPayload,
  rawFilters: unknown
): Promise<GeneratedReportBinaryResult> {
  try {
    const parsed = ReportFiltersSchema.safeParse(rawFilters ?? {});
    if (!parsed.success) {
      return {
        success: false,
        statusCode: 400,
        error: parsed.error.issues[0]?.message || 'Parámetros de reporte inválidos.',
      };
    }

    const filters: ReportFilters = parsed.data;
    if (filters.dateFrom && filters.dateTo && filters.dateFrom > filters.dateTo) {
      return {
        success: false,
        statusCode: 400,
        error: 'La fecha inicial no puede ser posterior a la fecha final.',
      };
    }

    const rawTypeFilter: ReportExpenseTypeFilter = filters.expenseType || 'ALL';
    const exportScope = resolveNormalizedReportScope(rawTypeFilter);
    const isRestrictedEmployee = session.role !== 'ADMIN';

    const { data: companyData } = await supabaseServer
      .from('empresas')
      .select('id, nombre')
      .eq('id', session.empresaId)
      .maybeSingle();

    const companyName = companyData?.nombre || 'Rendy Technologies';

    const enforcedEmployeeId = isRestrictedEmployee
      ? session.userId
      : filters.employeeId && filters.employeeId !== 'ALL'
        ? filters.employeeId
        : undefined;

    const [
      { data: usersData },
      { data: projectsData },
      paymentMethodsRes,
      liveRates,
    ] = await Promise.all([
      supabaseServer.from('usuarios').select('id, nombre').eq('empresa_id', session.empresaId),
      supabaseServer.from('proyectos').select('id, nombre').eq('empresa_id', session.empresaId),
      supabaseServer.from('metodos_pago').select('id, nombre').eq('empresa_id', session.empresaId),
      getExchangeRates(),
    ]);

    const userMap = new Map<string, string>();
    (usersData || []).forEach((u) => userMap.set(u.id, u.nombre));

    if (enforcedEmployeeId && !isRestrictedEmployee && !userMap.has(enforcedEmployeeId)) {
      return {
        success: false,
        statusCode: 403,
        error: 'El colaborador seleccionado no pertenece a tu organización.',
      };
    }

    const projectMap = new Map<string, string>();
    (projectsData || []).forEach((p) => projectMap.set(p.id, p.nombre));

    const paymentMethodMap = new Map<string, string>();
    if (!paymentMethodsRes.error && paymentMethodsRes.data) {
      paymentMethodsRes.data.forEach((pm) => paymentMethodMap.set(pm.id, pm.nombre));
    }

    const { data: expensesRaw, error: expensesError } = await queryReportExpenses({
      empresaId: session.empresaId,
      enforcedEmployeeId,
      filters,
      rawTypeFilter,
      exportScope,
    });

    if (expensesError) {
      console.error('❌ [executeAccountingReportExport] Database query error:', expensesError);
      return {
        success: false,
        statusCode: 500,
        error: 'Error al consultar los registros en la base de datos.',
      };
    }

    const effectiveProjectId =
      exportScope === 'REEMBOLSOS' ? 'ALL' : filters.projectId || 'ALL';
    const selectedProjectName =
      exportScope === 'REEMBOLSOS'
        ? 'No aplica (Reembolsos personales)'
        : effectiveProjectId !== 'ALL'
          ? projectMap.get(effectiveProjectId) || 'Proyecto Especificado'
          : 'Todos los Proyectos';

    const selectedEmployeeName = isRestrictedEmployee
      ? userMap.get(session.userId) || 'Mis Registros'
      : filters.employeeId && filters.employeeId !== 'ALL'
        ? userMap.get(filters.employeeId) || 'Colaborador Especificado'
        : 'Todos los Colaboradores';

    const filterCurrency =
      filters.currency && filters.currency !== 'ALL' ? filters.currency : null;
    const detectedCurrenciesSet = new Set<string>();
    const normalizedExpenses: ReportExpenseItem[] = [];

    for (const g of expensesRaw || []) {
      const ocrData = g.datos_ocr;
      const resolvedCurrency = resolveTrueCurrency({
        moneda: g.moneda,
        moneda_original: g.moneda_original,
        datos_ocr: ocrData,
      });

      if (filterCurrency && resolvedCurrency !== filterCurrency) {
        continue;
      }

      detectedCurrenciesSet.add(resolvedCurrency);

      const isReimbursement = Boolean(g.es_reembolso);
      let expenseType: 'Viático' | 'Reembolso' | 'Tarjeta Corporativa' = 'Viático';
      if (isReimbursement) {
        expenseType = 'Reembolso';
      } else if (g.metodo_pago_id && !g.viatico_id && !g.solicitud_id) {
        expenseType = 'Tarjeta Corporativa';
      }

      const amount = toFiniteNumber(g.monto, 0);

      let rate = toFiniteNumber(g.tasa_cambio, 0);
      if (rate <= 0) {
        rate = toFiniteNumber(liveRates[resolvedCurrency], 1) || 1;
      }

      let totalUsd = toFiniteNumber(g.monto_usd, 0);
      if (totalUsd === 0) {
        if (resolvedCurrency === 'USD') {
          totalUsd = amount;
        } else {
          totalUsd = rate > 0 ? Number((amount / rate).toFixed(2)) : amount;
        }
      }

      const fiscal = computeFiscalBreakdown(amount, resolvedCurrency, ocrData, {
        base_imponible_ves: toNullableFiniteNumber(g.base_imponible_ves),
        iva_ves: toNullableFiniteNumber(g.iva_ves),
        exento_ves: toNullableFiniteNumber(g.exento_ves),
        igtf_ves: toNullableFiniteNumber(g.igtf_ves),
        rif_comercio: g.rif_comercio,
        tiene_validez_fiscal:
          g.tiene_validez_fiscal != null
            ? Boolean(g.tiene_validez_fiscal)
            : ocrData?.tiene_validez_fiscal != null
              ? Boolean(ocrData.tiene_validez_fiscal)
              : true,
      });

      const rawStatus = (g.estado || 'PENDIENTE').toUpperCase();
      const rawResolutionStatus = g.estado_resolucion
        ? g.estado_resolucion.toUpperCase()
        : isReimbursement
          ? rawStatus === 'RECHAZADO'
            ? 'RECHAZADO'
            : rawStatus === 'PROCESADO' || rawStatus === 'TRANSFERIDO'
              ? 'APROBADO_TOTAL'
              : 'PENDIENTE'
          : null;

      let approvedAmountUsd: number | null = null;
      let approvedAmountLocal: number | null = null;

      if (isReimbursement) {
        if (rawStatus === 'RECHAZADO' || rawResolutionStatus === 'RECHAZADO') {
          approvedAmountUsd = 0;
          approvedAmountLocal = 0;
        } else if (rawResolutionStatus === 'APROBADO_PARCIAL' && g.monto_aprobado_usd != null) {
          approvedAmountUsd = Number(toFiniteNumber(g.monto_aprobado_usd, 0).toFixed(2));
          if (g.monto_aprobado_original != null) {
            approvedAmountLocal = Number(
              toFiniteNumber(g.monto_aprobado_original, 0).toFixed(2)
            );
          } else if (resolvedCurrency === 'USD') {
            approvedAmountLocal = approvedAmountUsd;
          } else {
            approvedAmountLocal = rate > 0 ? Number((approvedAmountUsd * rate).toFixed(2)) : null;
          }
        } else if (
          rawStatus === 'PROCESADO' ||
          rawStatus === 'TRANSFERIDO' ||
          rawResolutionStatus === 'APROBADO_TOTAL'
        ) {
          approvedAmountUsd =
            g.monto_aprobado_usd != null
              ? Number(toFiniteNumber(g.monto_aprobado_usd, totalUsd).toFixed(2))
              : Number(totalUsd.toFixed(2));
          approvedAmountLocal =
            g.monto_aprobado_original != null
              ? Number(toFiniteNumber(g.monto_aprobado_original, fiscal.totalLocal).toFixed(2))
              : fiscal.totalLocal;
        }
      }

      const resolvedCountryCode =
        (g.pais_gasto && g.pais_gasto !== 'VE') || resolvedCurrency === 'VES'
          ? g.pais_gasto || 'VE'
          : resolvedCurrency === 'MXN'
            ? 'MX'
            : resolvedCurrency === 'USD'
              ? 'US'
              : resolvedCurrency === 'VES'
                ? 'VE'
                : g.pais_gasto || 'OTRO';

      const salesTaxUsd = toFiniteNumber(g.sales_tax_usd ?? ocrData?.sales_tax_usd, 0);
      const tipUsd = toFiniteNumber(g.propina_usd ?? ocrData?.propina_usd, 0);
      const fallbackSubtotal = Math.max(0, totalUsd - salesTaxUsd - tipUsd);
      const subtotalUsd = toFiniteNumber(
        g.subtotal_usd ?? ocrData?.subtotal_usd,
        fallbackSubtotal
      );

      normalizedExpenses.push({
        id: g.id,
        expenseDate: g.fecha_gasto || (g.creado_en ? g.creado_en.split('T')[0] : '—'),
        createdAt: g.creado_en || '',
        isReimbursement,
        expenseType,
        paymentMethodName: g.metodo_pago_id
          ? paymentMethodMap.get(g.metodo_pago_id) || 'Método Registrado'
          : isReimbursement
            ? 'Fondos Propios'
            : 'Viático Asignado',
        employeeName: g.usuario_id ? userMap.get(g.usuario_id) || 'Usuario' : 'Sin Asignar',
        projectName: isReimbursement
          ? 'No aplica (Reembolso)'
          : g.proyecto_id
            ? projectMap.get(g.proyecto_id) || 'General'
            : 'General',
        category: g.categoria || 'Otros Gastos',
        merchantName: g.comercio || (ocrData?.comercio as string) || 'Proveedor No Identificado',
        merchantTaxId: fiscal.taxIdFormatted,
        taxIdType: fiscal.jurisdiction.taxIdLabel,
        invoiceNumber: g.numero_factura || (ocrData?.numero_factura as string) || null,
        concept: g.concepto || (ocrData?.concepto as string) || null,
        jurisdictionName: `${fiscal.jurisdiction.countryName} (${fiscal.jurisdiction.taxAuthority})`,
        originalCurrency: resolvedCurrency,
        nominalAmount: amount,
        exchangeRate: rate,
        taxBaseLocal: toFiniteNumber(fiscal.taxBase, 0),
        exemptLocal: toFiniteNumber(fiscal.exemptAmount, 0),
        vatLocal: toFiniteNumber(fiscal.vatAmount, 0),
        specialTaxLocal: toFiniteNumber(fiscal.specialTaxAmount, 0),
        totalLocal: toFiniteNumber(fiscal.totalLocal, amount),
        totalUsd: toFiniteNumber(totalUsd, 0),
        status: rawStatus,
        resolutionStatus: rawResolutionStatus,
        approvedAmountUsd,
        approvedAmountLocal,
        resolutionReason: g.motivo_resolucion || g.comentario_rechazo || null,
        resolvedAt: g.resuelto_en || null,
        transferDate: g.fecha_transferencia || null,
        paymentProofUrl: g.url_comprobante_pago || null,
        receiptUrl: g.url_comprobante || null,
        countryCode: resolvedCountryCode,
        stateRegion: g.estado_region || (ocrData?.estado_region as string) || null,
        city: g.ciudad || (ocrData?.ciudad as string) || null,
        zipCode: g.codigo_postal || (ocrData?.codigo_postal as string) || null,
        usaTaxStatus: g.estado_tax_usa || (ocrData?.estado_tax_usa as string) || 'NO_APLICA',
        subtotalUsd,
        salesTaxUsd,
        tipUsd,
        tieneSalesTax: Boolean(
          g.tiene_sales_tax ?? ocrData?.tiene_sales_tax ?? salesTaxUsd > 0
        ),
        hasFiscalValidity:
          g.tiene_validez_fiscal != null
            ? Boolean(g.tiene_validez_fiscal)
            : ocrData?.tiene_validez_fiscal != null
              ? Boolean(ocrData.tiene_validez_fiscal)
              : true,
        documentType:
          (g.tipo_documento as string) || (ocrData?.tipo_documento as string) || 'FACTURA_FISCAL',
      });
    }

    const totalCount = normalizedExpenses.length;
    const regularCount = normalizedExpenses.filter((item) => !item.isReimbursement).length;
    const reimbursementsCount = normalizedExpenses.filter((item) => item.isReimbursement).length;
    const hasApplicableRecords =
      exportScope === 'REEMBOLSOS'
        ? reimbursementsCount > 0
        : exportScope === 'GASTOS'
          ? regularCount > 0
          : totalCount > 0 && (regularCount > 0 || reimbursementsCount > 0);

    if (!hasApplicableRecords) {
      return {
        success: false,
        statusCode: 404,
        empty: true,
        code: 'NO_DATA_TO_EXPORT',
        error: formatNoDataToExportMessage(rawTypeFilter),
      };
    }

    const totalUsd = normalizedExpenses.reduce((sum, item) => sum + item.totalUsd, 0);
    const detectedCurrencies = Array.from(detectedCurrenciesSet);

    const generatingUser = (usersData || []).find((u) => u.id === session.userId);
    const generatingUserName =
      generatingUser?.nombre ||
      (session.role === 'ADMIN' ? 'Administrador Rendy' : 'Colaborador Rendy');

    const scopeLabel = isRestrictedEmployee
      ? 'Alcance Personal (Solo tus gastos y reembolsos)'
      : 'Toda la Organización';

    const buffer = await generateAccountingExcelReport({
      companyName,
      companyRif: 'J-50000000-0',
      generatedByName: generatingUserName,
      scopeLabel,
      filters: {
        ...filters,
        projectId: effectiveProjectId,
        employeeId: isRestrictedEmployee ? session.userId : filters.employeeId || 'ALL',
        expenseType: rawTypeFilter,
        projectName: selectedProjectName,
        employeeName: selectedEmployeeName,
      },
      expenses: normalizedExpenses,
    });

    const dateStamp = new Date().toISOString().slice(0, 10);
    const uniqueSuffix = Date.now().toString().slice(-4);
    const filenamePrefix =
      rawTypeFilter === 'REEMBOLSOS'
        ? 'Reporte_Reembolsos_Rendy'
        : rawTypeFilter === 'GASTOS'
          ? 'Reporte_Gastos_Rendy'
          : rawTypeFilter === 'VIATICOS'
            ? 'Reporte_Viaticos_Rendy'
            : rawTypeFilter === 'CORPORATIVO'
              ? 'Reporte_Corporativo_Rendy'
              : 'Reporte_Completo_Rendy';
    const filename = `${filenamePrefix}_${dateStamp}_${uniqueSuffix}.xlsx`;

    const totalVesAmount = normalizedExpenses
      .filter((e) => e.originalCurrency === 'VES')
      .reduce((sum, e) => sum + e.totalLocal, 0);

    const auditedFilters: ReportFilters = {
      dateFrom: filters.dateFrom || '',
      dateTo: filters.dateTo || '',
      currency: filters.currency || 'ALL',
      projectId: effectiveProjectId,
      employeeId: isRestrictedEmployee ? session.userId : filters.employeeId || 'ALL',
      expenseType: rawTypeFilter,
    };

    const historyItem: ReportHistoryItem = {
      id: `rep_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      reportName: filename.replace('.xlsx', ''),
      format: 'XLSX',
      filters: auditedFilters,
      totalExpenses: totalCount,
      totalUsd: Number(totalUsd.toFixed(2)),
      totalVes: Number(totalVesAmount.toFixed(2)),
      createdAt: new Date().toISOString(),
      userName: generatingUserName,
    };

    try {
      await supabaseServer.from('reportes_generados').insert({
        empresa_id: session.empresaId,
        usuario_id: session.userId,
        nombre_reporte: historyItem.reportName,
        formato: 'XLSX',
        filtros_aplicados: {
          dateFrom: filters.dateFrom || null,
          dateTo: filters.dateTo || null,
          currency: filters.currency || 'ALL',
          projectId: effectiveProjectId,
          employeeId: isRestrictedEmployee ? session.userId : filters.employeeId || 'ALL',
          expenseType: rawTypeFilter,
          detectedCurrencies,
        },
        total_gastos_incluidos: totalCount,
        monto_total_usd: Number(totalUsd.toFixed(2)),
        monto_total_ves: Number(totalVesAmount.toFixed(2)),
      });
    } catch (auditErr) {
      console.warn('⚠️ [executeAccountingReportExport] Audit log warning (non-fatal):', auditErr);
    }

    return {
      success: true,
      statusCode: 200,
      buffer,
      filename,
      totalCount,
      totalUsd: Number(totalUsd.toFixed(2)),
      detectedCurrencies,
      historyItem,
    };
  } catch (error) {
    if (error instanceof NoDataToExportError) {
      return {
        success: false,
        statusCode: 404,
        empty: true,
        code: 'NO_DATA_TO_EXPORT',
        error: error.message,
      };
    }
    console.error('❌ [executeAccountingReportExport] Fatal error during report generation:', error);
    return {
      success: false,
      statusCode: 500,
      code: 'INTERNAL_ERROR',
      error:
        error instanceof Error
          ? error.message
          : 'Error inesperado al generar el archivo Excel.',
    };
  }
}
