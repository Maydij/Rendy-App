'use server';

/**
 * @file actions.ts
 * @description [Business Logic]: Server Actions managing corporate financial report queries,
 * audit trail retrieval, filter option lookups, and delegating spreadsheet generation to
 * `reportExport.service.ts` for the Rendy accounting reports module (/dashboard/reportes).
 */

import { revalidatePath } from 'next/cache';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAuthenticatedSession } from '@/lib/auth/session-context';
import {
  executeAccountingReportExport,
  resolveTrueCurrency,
} from '@/lib/services/reportExport.service';
import type {
  ExportReportResult,
  FilterOptions,
  ReportExpenseItem,
  ReportExpenseTypeFilter,
  ReportExportScope,
  ReportFilters,
  ReportHistoryItem,
} from '@/lib/types/reportes';

export type {
  ExportReportResult,
  FilterOptions,
  ReportFilters,
  ReportExportScope,
  ReportExpenseTypeFilter,
  ReportExpenseItem,
  ReportHistoryItem,
};

/* ─────────────────────────────────────────────────────────────
 * Server Actions
 * ───────────────────────────────────────────────────────────── */

/**
 * @name exportAccountingReportAction
 * @description [Business Logic]: Executes server-side report generation delegating to
 * `executeAccountingReportExport` and revalidating `/dashboard/reportes`.
 */
export async function exportAccountingReportAction(
  rawFilters: ReportFilters
): Promise<ExportReportResult> {
  try {
    const session = await requireAuthenticatedSession();
    const result = await executeAccountingReportExport(session, rawFilters);

    if (!result.success || !result.buffer || !result.filename) {
      return {
        success: false,
        error: result.error || 'Error inesperado al generar el archivo Excel.',
        empty: result.empty,
        code: result.code,
      };
    }

    revalidatePath('/dashboard/reportes');

    return {
      success: true,
      base64: Buffer.from(result.buffer).toString('base64'),
      filename: result.filename,
      totalCount: result.totalCount,
      totalUsd: result.totalUsd,
      detectedCurrencies: result.detectedCurrencies,
      historyItem: result.historyItem,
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
