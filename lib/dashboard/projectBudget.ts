/**
 * @file projectBudget.ts
 * @description [Business Logic]: Pure calculation helpers for project expense aggregation
 * and ADMIN-only budget execution metrics on the Dashboard KPI card ("Gasto por Proyecto").
 * Guarantees that budget figures and budget-based percentages are strictly excluded for
 * non-ADMIN roles (`EMPLOYEE`) and omitted (`pct: null`) when a project has no budget limit.
 */

import { convertAmount, normalizeMoneda } from '@/lib/currency';

export interface ProjectBudgetRecord {
  id: string;
  nombre: string;
  presupuesto?: number | string | null;
  moneda_presupuesto?: string | null;
}

export interface ProjectExpenseAggregateInput {
  proyecto_id: string | null;
  es_reembolso?: boolean | null;
  monto?: number | null;
  moneda?: string | null;
  datos_ocr?: Record<string, unknown> | null;
}

export interface ProjectSpendSummaryItem {
  id: string;
  nombre: string;
  totalInBase: number;
  budgetAmount: number | null;
  budgetCurrency: string | null;
  spentInBudgetCurrency: number | null;
  pct: number | null;
  isOverBudget: boolean;
}

/**
 * @name formatExecutionPercentage
 * @description [UI Helper]: Formats execution percentage cleanly (e.g., `65` for whole
 * numbers and `65.4` for fractional percentages).
 */
export function formatExecutionPercentage(pct: number): string {
  const rounded = Math.round(pct * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * @name resolveExpenseCurrency
 * @description [Business Logic]: Resolves a normalized ISO currency code from raw expense fields.
 */
function resolveExpenseCurrency(g: ProjectExpenseAggregateInput): string {
  const ocrRecord = g.datos_ocr;
  const rawCurrency =
    typeof ocrRecord?.moneda === 'string' ? ocrRecord.moneda : g.moneda ?? 'USD';
  return normalizeMoneda(rawCurrency);
}

/**
 * @name buildProjectSpendBreakdown
 * @description [Business Logic]: Aggregates corporate project spending in the company's base
 * currency and—exclusively when `role === 'ADMIN'` and the project defines a positive budget—
 * computes the execution percentage against the configured project budget.
 * Projects without a budget (`presupuesto == null`) return `pct: null` (no percentage displayed).
 */
export function buildProjectSpendBreakdown(params: {
  gastos: ProjectExpenseAggregateInput[];
  projects: ProjectBudgetRecord[];
  baseCurrency: string;
  rates: Record<string, number>;
  role?: string;
  limit?: number;
}): {
  items: ProjectSpendSummaryItem[];
  totalProjectSpending: number;
} {
  const { gastos, projects, baseCurrency, rates, role, limit = 5 } = params;
  const isAdmin = role === 'ADMIN';
  const safeBaseCurrency = normalizeMoneda(baseCurrency);

  const projectMap = new Map<string, ProjectBudgetRecord>();
  for (const p of projects) {
    projectMap.set(p.id, p);
  }

  const byProject = new Map<
    string,
    {
      id: string;
      nombre: string;
      totalInBase: number;
      budgetAmount: number | null;
      budgetCurrency: string | null;
      spentInBudgetCurrency: number;
    }
  >();

  for (const g of gastos) {
    if (g.es_reembolso || !g.proyecto_id) continue;

    const pid = g.proyecto_id;
    const projectMeta = projectMap.get(pid);
    const expenseCurrency = resolveExpenseCurrency(g);
    const rawAmount = Number(g.monto ?? 0);
    const amountInBase = convertAmount(
      rawAmount,
      expenseCurrency,
      safeBaseCurrency,
      rates
    );

    let entry = byProject.get(pid);
    if (!entry) {
      const numericBudget =
        isAdmin && projectMeta?.presupuesto != null
          ? Number(projectMeta.presupuesto)
          : null;
      const hasValidBudget =
        numericBudget !== null &&
        Number.isFinite(numericBudget) &&
        numericBudget > 0;

      const resolvedBudgetCurrency = hasValidBudget
        ? normalizeMoneda(projectMeta?.moneda_presupuesto || 'USD')
        : null;

      entry = {
        id: pid,
        nombre: projectMeta?.nombre ?? 'Proyecto desconocido',
        totalInBase: 0,
        budgetAmount: hasValidBudget ? numericBudget : null,
        budgetCurrency: resolvedBudgetCurrency,
        spentInBudgetCurrency: 0,
      };
      byProject.set(pid, entry);
    }

    entry.totalInBase += amountInBase;

    if (entry.budgetAmount !== null && entry.budgetCurrency !== null) {
      entry.spentInBudgetCurrency += convertAmount(
        rawAmount,
        expenseCurrency,
        entry.budgetCurrency,
        rates
      );
    }
  }

  const topProjects = Array.from(byProject.values())
    .sort((a, b) => b.totalInBase - a.totalInBase)
    .slice(0, limit);

  const totalProjectSpending = topProjects.reduce(
    (acc, item) => acc + item.totalInBase,
    0
  );

  const items: ProjectSpendSummaryItem[] = topProjects.map((item) => {
    if (
      !isAdmin ||
      item.budgetAmount === null ||
      item.budgetAmount <= 0 ||
      item.budgetCurrency === null
    ) {
      return {
        id: item.id,
        nombre: item.nombre,
        totalInBase: item.totalInBase,
        budgetAmount: null,
        budgetCurrency: null,
        spentInBudgetCurrency: null,
        pct: null,
        isOverBudget: false,
      };
    }

    const rawPct = (item.spentInBudgetCurrency / item.budgetAmount) * 100;
    const roundedPct = Math.round(rawPct * 10) / 10;

    return {
      id: item.id,
      nombre: item.nombre,
      totalInBase: item.totalInBase,
      budgetAmount: item.budgetAmount,
      budgetCurrency: item.budgetCurrency,
      spentInBudgetCurrency: item.spentInBudgetCurrency,
      pct: roundedPct,
      isOverBudget: rawPct > 100,
    };
  });

  return {
    items,
    totalProjectSpending,
  };
}
