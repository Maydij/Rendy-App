'use server';

/**
 * @file actions.ts
 * @description [Business Logic]: Server Actions managing corporate financial report generation,
 * multi-jurisdiction fiscal extraction, Excel workbook serialization, and audit trail persistence
 * for the Rendy accounting reports module (/dashboard/reportes).
 */

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAuthenticatedSession } from '@/lib/auth/session-context';
import { normalizeMoneda, getExchangeRates } from '@/lib/currency';
import { computeFiscalBreakdown } from '@/lib/services/taxRulesEngine';
import { generateAccountingExcelReport } from '@/lib/services/excelReportGenerator';
import {
  resolveNormalizedReportScope,
  type ReportExportScope,
  type ReportExpenseItem,
  type ReportExpenseTypeFilter,
  type ReportFilters,
} from '@/lib/types/reportes';

export type { ReportFilters, ReportExportScope, ReportExpenseTypeFilter, ReportExpenseItem };

const ReportFiltersSchema = z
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
 * @name queryReportExpenses
 * @description [Business Logic]: Fetches tenant-isolated expense and reimbursement rows with
 * strict role-based user scoping and graceful schema fallback if resolution columns are absent.
 */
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

/* ─────────────────────────────────────────────────────────────
 * Types
 * ───────────────────────────────────────────────────────────── */

export interface ExportReportResult {
  success: boolean;
  error?: string;
  base64?: string;
  filename?: string;
  totalCount?: number;
  totalUsd?: number;
  detectedCurrencies?: string[];
  historyItem?: ReportHistoryItem;
}

export interface ReportHistoryItem {
  id: string;
  reportName: string;
  format: string;
  filters: ReportFilters;
  totalExpenses: number;
  totalUsd: number;
  totalVes: number;
  createdAt: string;
  userName: string;
}

export interface FilterOptions {
  projects: { id: string; name: string }[];
  employees: { id: string; name: string }[];
  currencies: string[];
}

/**
 * @name resolveTrueCurrency
 * @description [Business Logic]: Resolves the authentic original currency of a receipt by
 * checking explicit transaction fields and raw OCR extractions, avoiding default fallback pollution.
 */
function resolveTrueCurrency(g: {
  moneda?: string | null;
  moneda_original?: string | null;
  datos_ocr?: Record<string, unknown> | null;
}): string {
  const ocrMoneda = g.datos_ocr?.moneda as string | undefined;

  // 1. If explicit moneda is set and is non-VES, it is definitive
  if (g.moneda && g.moneda !== 'VES') {
    return normalizeMoneda(g.moneda);
  }

  // 2. Check OCR extracted currency
  if (ocrMoneda && ocrMoneda !== 'VES' && ocrMoneda !== 'Bs' && ocrMoneda !== 'BS') {
    return normalizeMoneda(ocrMoneda);
  }

  // 3. Check explicit moneda_original if non-VES
  if (g.moneda_original && g.moneda_original !== 'VES') {
    return normalizeMoneda(g.moneda_original);
  }

  // 4. Fallback to whatever field is non-empty
  const candidate = g.moneda || ocrMoneda || g.moneda_original || 'USD';
  return normalizeMoneda(candidate);
}

/* ─────────────────────────────────────────────────────────────
 * Server Actions
 * ───────────────────────────────────────────────────────────── */

/**
 * @name exportAccountingReportAction
 * @description [Business Logic]: Executes server-side query across company expenses applying
 * user-selected fiscal filters (including multi-currency detection), computes country-specific
 * tax rules, constructs an international Excel spreadsheet, and returns Base64 for download.
 */
export async function exportAccountingReportAction(
  rawFilters: ReportFilters
): Promise<ExportReportResult> {
  try {
    const session = await requireAuthenticatedSession();

    const parsed = ReportFiltersSchema.safeParse(rawFilters ?? {});
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.issues[0]?.message || 'Parámetros de reporte inválidos.',
      };
    }

    const filters: ReportFilters = parsed.data;
    if (filters.dateFrom && filters.dateTo && filters.dateFrom > filters.dateTo) {
      return {
        success: false,
        error: 'La fecha inicial no puede ser posterior a la fecha final.',
      };
    }

    const rawTypeFilter: ReportExpenseTypeFilter = filters.expenseType || 'ALL';
    const exportScope = resolveNormalizedReportScope(rawTypeFilter);
    const isRestrictedEmployee = session.role !== 'ADMIN';

    // 1. Fetch Company Information
    const { data: companyData } = await supabaseServer
      .from('empresas')
      .select('id, nombre')
      .eq('id', session.empresaId)
      .maybeSingle();

    const companyName = companyData?.nombre || 'Rendy Technologies';

    // Enforce role-based employee isolation strictly: non-ADMIN users can ONLY export their own data
    const enforcedEmployeeId = isRestrictedEmployee
      ? session.userId
      : filters.employeeId && filters.employeeId !== 'ALL'
        ? filters.employeeId
        : undefined;

    // 2. Resolve Reference Lookups (Users, Projects, Payment Methods, and Exchange Rates) scoped by empresa_id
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

    // Verify cross-tenant employee ID cannot be queried by ADMIN either
    if (enforcedEmployeeId && !isRestrictedEmployee && !userMap.has(enforcedEmployeeId)) {
      return {
        success: false,
        error: 'El colaborador seleccionado no pertenece a tu organización.',
      };
    }

    const projectMap = new Map<string, string>();
    (projectsData || []).forEach((p) => projectMap.set(p.id, p.nombre));

    const paymentMethodMap = new Map<string, string>();
    if (!paymentMethodsRes.error && paymentMethodsRes.data) {
      paymentMethodsRes.data.forEach((pm) => paymentMethodMap.set(pm.id, pm.nombre));
    }

    // 3. Execute Tenant-Isolated & Role-Scoped Query
    const { data: expensesRaw, error: expensesError } = await queryReportExpenses({
      empresaId: session.empresaId,
      enforcedEmployeeId,
      filters,
      rawTypeFilter,
      exportScope,
    });

    if (expensesError) {
      console.error('❌ [exportAccountingReportAction] Database query error:', expensesError);
      return { success: false, error: 'Error al consultar los registros en la base de datos.' };
    }

    const effectiveProjectId = exportScope === 'REEMBOLSOS' ? 'ALL' : (filters.projectId || 'ALL');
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

    // 4. Transform, Filter by Currency, and Compute Localized Taxes & Reimbursement Resolutions
    const filterCurrency = filters.currency && filters.currency !== 'ALL' ? filters.currency : null;
    const detectedCurrenciesSet = new Set<string>();

    const normalizedExpenses: ReportExpenseItem[] = [];

    for (const g of expensesRaw || []) {
      const ocrData = g.datos_ocr;
      const resolvedCurrency = resolveTrueCurrency({
        moneda: g.moneda,
        moneda_original: g.moneda_original,
        datos_ocr: ocrData,
      });

      // Apply currency filter if active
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

      const amount = Number(g.monto || 0);

      // Resolve Exchange Rate against USD
      let rate = g.tasa_cambio ? Number(g.tasa_cambio) : null;
      if (!rate || rate <= 0) {
        rate = liveRates[resolvedCurrency] || 1;
      }

      // Compute Total USD
      let totalUsd = Number(g.monto_usd || 0);
      if (totalUsd === 0) {
        if (resolvedCurrency === 'USD') {
          totalUsd = amount;
        } else {
          totalUsd = rate > 0 ? Number((amount / rate).toFixed(2)) : amount;
        }
      }

      // Compute Fiscal Breakdown according to Jurisdiction Laws
      const fiscal = computeFiscalBreakdown(amount, resolvedCurrency, ocrData, {
        base_imponible_ves: g.base_imponible_ves != null ? Number(g.base_imponible_ves) : null,
        iva_ves: g.iva_ves != null ? Number(g.iva_ves) : null,
        exento_ves: g.exento_ves != null ? Number(g.exento_ves) : null,
        igtf_ves: g.igtf_ves != null ? Number(g.igtf_ves) : null,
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
          approvedAmountUsd = Number(Number(g.monto_aprobado_usd).toFixed(2));
          if (g.monto_aprobado_original != null) {
            approvedAmountLocal = Number(Number(g.monto_aprobado_original).toFixed(2));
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
              ? Number(Number(g.monto_aprobado_usd).toFixed(2))
              : Number(totalUsd.toFixed(2));
          approvedAmountLocal =
            g.monto_aprobado_original != null
              ? Number(Number(g.monto_aprobado_original).toFixed(2))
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
        taxBaseLocal: fiscal.taxBase,
        exemptLocal: fiscal.exemptAmount,
        vatLocal: fiscal.vatAmount,
        specialTaxLocal: fiscal.specialTaxAmount,
        totalLocal: fiscal.totalLocal,
        totalUsd,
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
        subtotalUsd: Number(
          g.subtotal_usd ??
            (ocrData?.subtotal_usd ??
              totalUsd - Number(g.sales_tax_usd || 0) - Number(g.propina_usd || 0))
        ),
        salesTaxUsd: Number(g.sales_tax_usd ?? (ocrData?.sales_tax_usd ?? 0)),
        tipUsd: Number(g.propina_usd ?? (ocrData?.propina_usd ?? 0)),
        tieneSalesTax: Boolean(
          g.tiene_sales_tax ??
            ocrData?.tiene_sales_tax ??
            Number(g.sales_tax_usd ?? (ocrData?.sales_tax_usd ?? 0)) > 0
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
    if (totalCount === 0) {
      const emptyTarget =
        exportScope === 'REEMBOLSOS'
          ? 'solicitudes de reembolso'
          : exportScope === 'GASTOS'
            ? 'gastos operativos'
            : 'gastos ni reembolsos';
      return {
        success: false,
        error: `No se encontraron ${emptyTarget} para los filtros seleccionados.`,
      };
    }

    const totalUsd = normalizedExpenses.reduce((sum, item) => sum + item.totalUsd, 0);
    const detectedCurrencies = Array.from(detectedCurrenciesSet);

    // Resolve generating user name accurately from authenticated session
    const generatingUser = (usersData || []).find((u) => u.id === session.userId);
    const generatingUserName =
      generatingUser?.nombre || (session.role === 'ADMIN' ? 'Administrador Rendy' : 'Colaborador Rendy');

    const scopeLabel = isRestrictedEmployee
      ? 'Alcance Personal (Solo tus gastos y reembolsos)'
      : 'Toda la Organización';

    // 5. Generate Excel Workbook Binary
    const uint8Array = await generateAccountingExcelReport({
      companyName,
      companyRif: 'J-50000000-0',
      generatedByName: generatingUserName,
      scopeLabel,
      filters: {
        ...filters,
        projectId: effectiveProjectId,
        employeeId: isRestrictedEmployee ? session.userId : (filters.employeeId || 'ALL'),
        expenseType: rawTypeFilter,
        projectName: selectedProjectName,
        employeeName: selectedEmployeeName,
      },
      expenses: normalizedExpenses,
    });

    const base64 = Buffer.from(uint8Array).toString('base64');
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

    // 6. Audit in `reportes_generados` Table (Strictly isolated by empresa_id & usuario_id)
    const totalVesAmount = normalizedExpenses
      .filter((e) => e.originalCurrency === 'VES')
      .reduce((sum, e) => sum + e.totalLocal, 0);

    const auditedFilters: ReportFilters = {
      dateFrom: filters.dateFrom || '',
      dateTo: filters.dateTo || '',
      currency: filters.currency || 'ALL',
      projectId: effectiveProjectId,
      employeeId: isRestrictedEmployee ? session.userId : (filters.employeeId || 'ALL'),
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
          employeeId: isRestrictedEmployee ? session.userId : (filters.employeeId || 'ALL'),
          expenseType: rawTypeFilter,
          detectedCurrencies,
        },
        total_gastos_incluidos: totalCount,
        monto_total_usd: Number(totalUsd.toFixed(2)),
        monto_total_ves: Number(totalVesAmount.toFixed(2)),
      });
    } catch (auditErr) {
      console.warn('⚠️ [exportAccountingReportAction] Audit log warning (non-fatal):', auditErr);
    }

    revalidatePath('/dashboard/reportes');

    return {
      success: true,
      base64,
      filename,
      totalCount,
      totalUsd: Number(totalUsd.toFixed(2)),
      detectedCurrencies,
      historyItem,
    };
  } catch (error) {
    console.error('❌ [exportAccountingReportAction] Fatal error during report generation:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Error inesperado al generar el archivo Excel.',
    };
  }
}

/**
 * @name getReportHistoryAction
 * @description [Business Logic]: Retrieves the audit history of previously exported reports
 * strictly filtered by organization (empresa_id) AND the current requesting user (usuario_id)
 * for ALL roles (both ADMIN and EMPLOYEE) to guarantee absolute data privacy between users.
 */
export async function getReportHistoryAction(): Promise<ReportHistoryItem[]> {
  try {
    const session = await requireAuthenticatedSession();

    // Enforce strict tenant AND user ownership isolation for all accounts
    const { data: reports, error } = await supabaseServer
      .from('reportes_generados')
      .select(`
        id,
        nombre_reporte,
        formato,
        filtros_aplicados,
        total_gastos_incluidos,
        monto_total_usd,
        monto_total_ves,
        creado_en,
        usuario_id
      `)
      .eq('empresa_id', session.empresaId)
      .eq('usuario_id', session.userId)
      .order('creado_en', { ascending: false })
      .limit(30);

    if (error || !reports) {
      return [];
    }

    const { data: users } = await supabaseServer
      .from('usuarios')
      .select('id, nombre')
      .eq('empresa_id', session.empresaId);

    const userMap = new Map<string, string>();
    (users || []).forEach((u) => userMap.set(u.id, u.nombre));

    return reports.map((r) => {
      const saved = (r.filtros_aplicados ?? {}) as Record<string, unknown>;
      const savedType =
        typeof saved.expenseType === 'string' &&
        ['ALL', 'GASTOS', 'REEMBOLSOS', 'VIATICOS', 'CORPORATIVO'].includes(saved.expenseType)
          ? (saved.expenseType as ReportExpenseTypeFilter)
          : 'ALL';

      return {
        id: r.id,
        reportName: r.nombre_reporte,
        format: r.formato,
        filters: {
          dateFrom: typeof saved.dateFrom === 'string' ? saved.dateFrom : '',
          dateTo: typeof saved.dateTo === 'string' ? saved.dateTo : '',
          currency: typeof saved.currency === 'string' ? saved.currency : 'ALL',
          projectId: typeof saved.projectId === 'string' ? saved.projectId : 'ALL',
          employeeId:
            session.role !== 'ADMIN'
              ? session.userId
              : typeof saved.employeeId === 'string'
                ? saved.employeeId
                : 'ALL',
          expenseType: savedType,
        },
        totalExpenses: r.total_gastos_incluidos || 0,
        totalUsd: Number(r.monto_total_usd || 0),
        totalVes: Number(r.monto_total_ves || 0),
        createdAt: r.creado_en,
        userName: r.usuario_id ? userMap.get(r.usuario_id) || 'Usuario' : 'Usuario',
      };
    });
  } catch (err) {
    console.warn('⚠️ [getReportHistoryAction] Failed to retrieve report history:', err);
    return [];
  }
}

/**
 * @name getFilterOptionsAction
 * @description [Business Logic]: Provides active project, employee, and distinct currency lists
 * used to populate the interactive filter selectors on the report generator panel,
 * scoped strictly to the current tenant and current collaborator.
 */
export async function getFilterOptionsAction(): Promise<FilterOptions> {
  const session = await requireAuthenticatedSession();

  let usuariosQuery = supabaseServer
    .from('usuarios')
    .select('id, nombre')
    .eq('empresa_id', session.empresaId)
    .order('nombre', { ascending: true });

  let gastosQuery = supabaseServer
    .from('gastos')
    .select('moneda, moneda_original, datos_ocr, proyecto_id')
    .eq('empresa_id', session.empresaId);

  let proyectosQuery = supabaseServer
    .from('proyectos')
    .select('id, nombre')
    .eq('empresa_id', session.empresaId)
    .order('nombre', { ascending: true });

  // If collaborator (any non-ADMIN role), restrict employee filter, expenses, and project scope strictly to self
  if (session.role !== 'ADMIN') {
    usuariosQuery = usuariosQuery.eq('id', session.userId);
    gastosQuery = gastosQuery.eq('usuario_id', session.userId);

    // Only query projects where this collaborator is assigned or has expenses/viáticos
    const [{ data: userGastos }, { data: userViaticos }, assignedProjectsRes] = await Promise.all([
      supabaseServer
        .from('gastos')
        .select('proyecto_id')
        .eq('empresa_id', session.empresaId)
        .eq('usuario_id', session.userId)
        .not('proyecto_id', 'is', null),
      supabaseServer
        .from('solicitudes_viaticos')
        .select('proyecto_id')
        .eq('empresa_id', session.empresaId)
        .eq('usuario_id', session.userId)
        .not('proyecto_id', 'is', null),
      supabaseServer
        .from('proyecto_usuarios')
        .select('proyecto_id')
        .eq('empresa_id', session.empresaId)
        .eq('usuario_id', session.userId),
    ]);

    const activeProjectIds = new Set<string>();
    (userGastos || []).forEach((g) => g.proyecto_id && activeProjectIds.add(g.proyecto_id));
    (userViaticos || []).forEach((v) => v.proyecto_id && activeProjectIds.add(v.proyecto_id));
    if (!assignedProjectsRes.error && assignedProjectsRes.data) {
      assignedProjectsRes.data.forEach((p) => p.proyecto_id && activeProjectIds.add(p.proyecto_id));
    }

    if (activeProjectIds.size > 0) {
      proyectosQuery = proyectosQuery.in('id', Array.from(activeProjectIds));
    } else {
      proyectosQuery = proyectosQuery.eq('id', '00000000-0000-0000-0000-000000000000');
    }
  }

  const [{ data: projects }, { data: users }, { data: gastos }] = await Promise.all([
    proyectosQuery,
    usuariosQuery,
    gastosQuery,
  ]);

  const currencySet = new Set<string>();
  (gastos || []).forEach((g) => {
    const cur = resolveTrueCurrency({
      moneda: g.moneda,
      moneda_original: g.moneda_original,
      datos_ocr: g.datos_ocr as Record<string, unknown> | null,
    });
    if (cur) currencySet.add(cur);
  });

  // Ensure primary supported currencies are present
  if (currencySet.size === 0) {
    currencySet.add('USD');
    currencySet.add('MXN');
    currencySet.add('VES');
  }

  return {
    projects: (projects || []).map((p) => ({ id: p.id, name: p.nombre })),
    employees: (users || []).map((u) => ({ id: u.id, name: u.nombre })),
    currencies: Array.from(currencySet),
  };
}
