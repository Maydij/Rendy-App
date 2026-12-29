/**
 * @file page.tsx
 * @description [Server Component]: Server-rendered entry point for the accounting reports module (/dashboard/reportes).
 * Fetches available filter entities (projects, employees), historical generated report audit records,
 * and company aggregate metrics directly from Supabase via server role client, passing initial state to ReportesClient.
 */

import React from 'react';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAuthenticatedSession } from '@/lib/auth/session-context';
import { getFilterOptionsAction, getReportHistoryAction } from './actions';
import { ReportesClient } from './_components/ReportesClient';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Reportes Contables y Exportación • Rendy',
  description: 'Exportación bimonetaria de gastos con desglose fiscal legal venezolano a Microsoft Excel (.xlsx).',
};

export default async function ReportesPage() {
  const session = await requireAuthenticatedSession();
  const isEmployee = session.role !== 'ADMIN';

  let expensesQuery = supabaseServer
    .from('gastos')
    .select('monto, moneda, monto_usd, monto_ves, tasa_cambio, es_reembolso')
    .eq('empresa_id', session.empresaId);

  if (isEmployee) {
    expensesQuery = expensesQuery.eq('usuario_id', session.userId);
  }

  // Parallel server-side fetch of lookup entities, past reports, and summary aggregates
  const [filterOptions, history, expensesStats] = await Promise.all([
    getFilterOptionsAction(),
    getReportHistoryAction(),
    expensesQuery,
  ]);

  const rawExpenses = expensesStats.data || [];
  const totalExpensesInDb = rawExpenses.length;
  const totalReembolsosCount = rawExpenses.filter((g) => Boolean(g.es_reembolso)).length;
  const totalGastosOnlyCount = totalExpensesInDb - totalReembolsosCount;

  let totalUsdInDb = 0;
  let totalVesInDb = 0;

  rawExpenses.forEach((g) => {
    const amount = Number(g.monto || 0);
    const currency = g.moneda || 'VES';
    const rate = g.tasa_cambio ? Number(g.tasa_cambio) : null;

    let usd = Number(g.monto_usd || 0);
    let ves = Number(g.monto_ves || 0);

    if (usd === 0 && ves === 0) {
      if (currency === 'USD') {
        usd = amount;
        ves = rate ? amount * rate : amount;
      } else {
        ves = amount;
        usd = rate && rate > 0 ? amount / rate : 0;
      }
    }

    totalUsdInDb += usd;
    totalVesInDb += ves;
  });

  return (
    <ReportesClient
      projects={filterOptions.projects}
      employees={filterOptions.employees}
      currencies={filterOptions.currencies}
      initialHistory={history}
      totalExpensesInDb={totalExpensesInDb}
      totalGastosOnlyCount={totalGastosOnlyCount}
      totalReembolsosCount={totalReembolsosCount}
      totalUsdInDb={Number(totalUsdInDb.toFixed(2))}
      totalVesInDb={Number(totalVesInDb.toFixed(2))}
      userRole={isEmployee ? 'EMPLOYEE' : 'ADMIN'}
    />
  );
}

