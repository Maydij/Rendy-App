/**
 * @file excelReportGenerator.ts
 * @description [Business Logic]: Multi-jurisdiction accounting spreadsheet generator for Rendy.
 * Generates dual-sheet Microsoft Excel (.xlsx) financial workbooks with dynamic international tax compliance:
 *   1. "Resumen Ejecutivo": Multi-currency KPI dashboard, country-specific fiscal disclosures
 *      (SENIAT for Venezuela, SAT for Mexico, DIAN for Colombia, IRS/State for US, EU VAT for Europe),
 *      and category distribution.
 *   2. "Detalle de Gastos": Multi-currency line-item analytical table with local tax breakdown
 *      (Base Imponible, IVA/Sales Tax, Special Taxes, Exempt, USD consolidation, Receipt Hyperlinks).
 */

import ExcelJS from 'exceljs';
import { US_STATE_NAMES_MAP } from './usaTaxEngine';
import { FISCAL_REPORT_DISCLAIMER } from '../constants/disclaimers';
import {
  formatNoDataToExportMessage,
  resolveNormalizedReportScope,
  type ReportExpenseItem,
  type ReportExpenseTypeFilter,
  type ReportExportScope,
  type ReportFilters,
} from '@/lib/types/reportes';

/**
 * @name NoDataToExportError
 * @description [Business Logic]: Controlled domain error raised when no records exist
 * for the requested export scope, ensuring empty `.xlsx` files are never produced.
 */
export class NoDataToExportError extends Error {
  readonly code = 'NO_DATA_TO_EXPORT' as const;
  readonly empty = true as const;

  constructor(message: string) {
    super(message);
    this.name = 'NoDataToExportError';
  }
}

export type {
  ReportExpenseItem,
  ReportExpenseTypeFilter,
  ReportExportScope,
  ReportFilters,
};

export interface GenerateExcelReportOptions {
  companyName: string;
  companyRif?: string | null;
  generatedByName: string;
  scopeLabel?: string;
  filters: ReportFilters;
  expenses: ReportExpenseItem[];
}

/* ─────────────────────────────────────────────────────────────
 * Style Constants
 * ───────────────────────────────────────────────────────────── */

const COLORS = {
  headerBg: 'FF10131C',        // Dark Rendy Navy
  headerText: 'FFFFFFFF',      // White
  accentGreen: 'FF00A86B',     // Rendy Emerald
  accentSoftGreen: 'FFE6F7F0', // Light emerald tint
  summaryHeaderBg: 'FF1E293B', // Slate 800
  zebraRow: 'FFF8FAFC',        // Slate 50
  white: 'FFFFFFFF',
  borderGray: 'FFE2E8F0',      // Slate 200
  textMuted: 'FF64748B',       // Slate 500
  textDark: 'FF0F172A',        // Slate 900
  amberLeakageBg: 'FFFEF3C7',   // Amber 100 soft fill
  amberLeakageText: 'FF92400E', // Amber 800 dark text
  amberLeakageBorder: 'FFF59E0B', // Amber 500 border
};

const BORDER_THIN: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: COLORS.borderGray } },
  left: { style: 'thin', color: { argb: COLORS.borderGray } },
  bottom: { style: 'thin', color: { argb: COLORS.borderGray } },
  right: { style: 'thin', color: { argb: COLORS.borderGray } },
};

const BORDER_HEADER: Partial<ExcelJS.Borders> = {
  top: { style: 'medium', color: { argb: COLORS.headerBg } },
  left: { style: 'thin', color: { argb: COLORS.borderGray } },
  bottom: { style: 'medium', color: { argb: COLORS.headerBg } },
  right: { style: 'thin', color: { argb: COLORS.borderGray } },
};

const BORDER_TOTAL: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: COLORS.headerBg } },
  bottom: { style: 'double', color: { argb: COLORS.headerBg } },
  left: { style: 'thin', color: { argb: COLORS.borderGray } },
  right: { style: 'thin', color: { argb: COLORS.borderGray } },
};

/**
 * @name sanitizeExcelText
 * @description [Compliance Helper]: Strips illegal XML 1.0 control characters and enforces
 * Excel's 32,767-character cell boundary so malformed OCR data cannot corrupt `.xlsx` output.
 */
function sanitizeExcelText(value: unknown, maxLength = 32000): string {
  if (value == null) return '—';
  const cleaned = String(value).replace(
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g,
    ' '
  );
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

/**
 * @name writeProofHyperlinkOrLabel
 * @description [Helper]: Safely writes HTTP(S) proof links inside Excel's URL length limit,
 * avoiding massive `data:` URIs or oversized strings in OOXML cells.
 */
function writeProofHyperlinkOrLabel(
  cell: ExcelJS.Cell,
  url: unknown,
  label: string,
  defaultColor = COLORS.textDark
): void {
  if (typeof url === 'string') {
    const trimmed = url.trim();
    if (/^https?:\/\//i.test(trimmed) && trimmed.length <= 2048) {
      cell.value = { text: label, hyperlink: trimmed };
      cell.font = {
        name: 'Calibri',
        size: 9,
        color: { argb: 'FF2563EB' },
        underline: true,
      };
      return;
    }
    if (trimmed.startsWith('data:')) {
      cell.value = 'Comprobante embebido';
      cell.font = { name: 'Calibri', size: 9, color: { argb: defaultColor } };
      return;
    }
  }
  cell.value = sanitizeExcelText(url);
  cell.font = { name: 'Calibri', size: 9, color: { argb: defaultColor } };
}

/* ─────────────────────────────────────────────────────────────
 * Main Generator
 * ───────────────────────────────────────────────────────────── */

/**
 * @name generateAccountingExcelReport
 * @description [Business Logic]: Constructs an internationalized, multi-currency Excel workbook
 * with conditional sheet generation matching the selected export scope:
 * - `'REEMBOLSOS'`: Generates ONLY the `"Reembolsos"` sheet (no expense sheets).
 * - `'GASTOS'`: Generates `"Resumen Ejecutivo"`, `"Detalle de Gastos"`, and optional `"Desglose Taxes USA"` (no `"Reembolsos"` sheet).
 * - `'ALL'`: Generates `"Resumen Ejecutivo"`, `"Detalle de Gastos"`, `"Reembolsos"`, and optional `"Desglose Taxes USA"`.
 */
export async function generateAccountingExcelReport(
  options: GenerateExcelReportOptions
): Promise<Uint8Array> {
  const { companyName, companyRif, generatedByName, scopeLabel, filters, expenses } = options;
  const exportScope = resolveNormalizedReportScope(filters.expenseType);
  const regularExpenses = expenses.filter((item) => !item.isReimbursement);
  const reimbursementItems = expenses.filter((item) => item.isReimbursement);

  const hasDataForScope =
    exportScope === 'REEMBOLSOS'
      ? reimbursementItems.length > 0
      : exportScope === 'GASTOS'
        ? regularExpenses.length > 0
        : regularExpenses.length > 0 || reimbursementItems.length > 0;

  if (!hasDataForScope) {
    throw new NoDataToExportError(formatNoDataToExportMessage(filters.expenseType));
  }

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Rendy Expense Intelligence';
  workbook.lastModifiedBy = generatedByName;
  workbook.created = new Date();
  workbook.modified = new Date();

  if (exportScope === 'REEMBOLSOS') {
    buildReimbursementsSheet(workbook, {
      companyName,
      companyRif,
      generatedByName,
      scopeLabel,
      filters,
      reimbursements: reimbursementItems,
    });
  } else if (exportScope === 'GASTOS') {
    buildSummarySheet(workbook, {
      companyName,
      companyRif,
      generatedByName,
      scopeLabel,
      filters,
      expenses: regularExpenses,
      exportScope,
    });
    buildExpenseDetailSheet(workbook, regularExpenses);
    buildUsaTaxBreakdownSheet(workbook, {
      companyName,
      companyRif,
      generatedByName,
      scopeLabel,
      filters,
      expenses: regularExpenses,
    });
  } else {
    buildSummarySheet(workbook, {
      companyName,
      companyRif,
      generatedByName,
      scopeLabel,
      filters,
      expenses,
      exportScope,
    });
    buildExpenseDetailSheet(workbook, regularExpenses);
    buildReimbursementsSheet(workbook, {
      companyName,
      companyRif,
      generatedByName,
      scopeLabel,
      filters,
      reimbursements: reimbursementItems,
    });
    buildUsaTaxBreakdownSheet(workbook, {
      companyName,
      companyRif,
      generatedByName,
      scopeLabel,
      filters,
      expenses,
    });
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer as ArrayBuffer);
}

/* ─────────────────────────────────────────────────────────────
 * Sheet 1: Resumen Ejecutivo
 * ───────────────────────────────────────────────────────────── */

function buildSummarySheet(
  workbook: ExcelJS.Workbook,
  data: GenerateExcelReportOptions & { exportScope: ReportExportScope }
): void {
  const { companyName, companyRif, generatedByName, scopeLabel, filters, expenses, exportScope } =
    data;
  const sheet = workbook.addWorksheet('Resumen Ejecutivo', {
    views: [{ showGridLines: true }],
  });

  // Analyze distinct currencies present in this report
  const currencySet = new Set<string>();
  expenses.forEach((e) => currencySet.add(e.originalCurrency));
  const detectedCurrencies = Array.from(currencySet);
  if (detectedCurrencies.length === 0) detectedCurrencies.push('USD');

  const totalCount = expenses.length;
  const regularExpenses = expenses.filter((e) => !e.isReimbursement);
  const reimbursementExpenses = expenses.filter((e) => e.isReimbursement);
  const totalUsd = expenses.reduce((acc, curr) => acc + (curr.totalUsd || 0), 0);

  // Currency totals map
  const currencyTotalsMap = new Map<string, { count: number; totalLocal: number; totalUsd: number }>();
  expenses.forEach((e) => {
    const cur = e.originalCurrency;
    const curr = currencyTotalsMap.get(cur) || { count: 0, totalLocal: 0, totalUsd: 0 };
    curr.count += 1;
    curr.totalLocal += e.totalLocal || 0;
    curr.totalUsd += e.totalUsd || 0;
    currencyTotalsMap.set(cur, curr);
  });

  // Title Block
  sheet.mergeCells('B2:H2');
  const titleCell = sheet.getCell('B2');
  titleCell.value =
    exportScope === 'ALL'
      ? 'RENDY • REPORTE CONSOLIDADO DE GASTOS Y REEMBOLSOS'
      : 'RENDY • REPORTE FINANCIERO Y RENDICIÓN DE GASTOS';
  titleCell.font = { name: 'Calibri', size: 16, bold: true, color: { argb: COLORS.headerBg } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left' };
  sheet.getRow(2).height = 28;

  sheet.mergeCells('B3:H3');
  const subtitleCell = sheet.getCell('B3');
  subtitleCell.value = `Consolidado Multidivisa (${detectedCurrencies.join(', ')}) con Desglose Tributario de Referencia`;
  subtitleCell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: COLORS.textMuted } };
  subtitleCell.alignment = { vertical: 'middle', horizontal: 'left' };
  sheet.getRow(3).height = 18;

  // Compliance Disclaimer Banner (Row 4)
  appendDisclaimerBannerRow(sheet, 'B', 'H', 4);
  sheet.getRow(5).height = 8;

  // Metadata Section (Rows 6-9)
  const metaRows: [string, string, string, string][] = [
    [
      'Empresa:',
      companyName || 'Rendy Demo',
      'Fecha de Emisión:',
      new Date().toLocaleDateString('es-VE', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }),
    ],
    [
      'Alcance / Rol:',
      scopeLabel || 'Organización',
      'Generado Por:',
      generatedByName || 'Administrador',
    ],
    [
      'Período Consultado:',
      filters.dateFrom && filters.dateTo ? `${filters.dateFrom} al ${filters.dateTo}` : 'Histórico Completo',
      'Monedas en Reporte:',
      detectedCurrencies.join(', '),
    ],
    [
      'Proyecto Filtrado:',
      filters.projectName || 'Todos los Proyectos',
      'Colaborador:',
      filters.employeeName || 'Todos los Colaboradores',
    ],
  ];

  metaRows.forEach((rowVals, idx) => {
    const rowNum = 6 + idx;
    const r = sheet.getRow(rowNum);
    r.height = 20;

    sheet.getCell(`B${rowNum}`).value = rowVals[0];
    sheet.getCell(`B${rowNum}`).font = { name: 'Calibri', size: 9, bold: true, color: { argb: COLORS.textMuted } };

    sheet.getCell(`C${rowNum}`).value = rowVals[1];
    sheet.getCell(`C${rowNum}`).font = { name: 'Calibri', size: 10, bold: true, color: { argb: COLORS.textDark } };

    sheet.getCell(`E${rowNum}`).value = rowVals[2];
    sheet.getCell(`E${rowNum}`).font = { name: 'Calibri', size: 9, bold: true, color: { argb: COLORS.textMuted } };

    sheet.getCell(`F${rowNum}`).value = rowVals[3];
    sheet.getCell(`F${rowNum}`).font = { name: 'Calibri', size: 10, bold: true, color: { argb: COLORS.textDark } };
  });

  // Section 1: KPI Dashboard Grid
  sheet.getCell('B11').value = '1. INDICADORES FINANCIEROS CONSOLIDADOS';
  sheet.getCell('B11').font = { name: 'Calibri', size: 11, bold: true, color: { argb: COLORS.headerBg } };
  sheet.getRow(11).height = 22;

  const kpiItems: { title: string; value: number; format: string }[] = [
    { title: 'Registros Totales', value: totalCount, format: '#,##0' },
    { title: 'Volumen Global (USD)', value: totalUsd, format: '$#,##0.00' },
  ];

  if (exportScope === 'ALL') {
    kpiItems.push(
      {
        title: 'Gastos Operativos (USD)',
        value: regularExpenses.reduce((acc, c) => acc + (c.totalUsd || 0), 0),
        format: '$#,##0.00',
      },
      {
        title: 'Reembolsos Solicitados (USD)',
        value: reimbursementExpenses.reduce((acc, c) => acc + (c.totalUsd || 0), 0),
        format: '$#,##0.00',
      }
    );
  }

  detectedCurrencies.forEach((cur) => {
    const dataCur = currencyTotalsMap.get(cur);
    const amount = dataCur ? dataCur.totalLocal : 0;
    if (kpiItems.length < 8) {
      kpiItems.push({
        title: `Total en ${cur}`,
        value: amount,
        format: cur === 'USD' ? '$#,##0.00' : '#,##0.00',
      });
    }
  });

  sheet.getRow(12).height = 18;
  sheet.getRow(13).height = 26;

  const colLetters = ['B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'];
  kpiItems.forEach((kpi, idx) => {
    const col = colLetters[idx] || 'B';
    const headCell = sheet.getCell(`${col}12`);
    headCell.value = kpi.title;
    headCell.font = { name: 'Calibri', size: 8, bold: true, color: { argb: COLORS.white } };
    headCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.headerBg } };
    headCell.alignment = { horizontal: 'center', vertical: 'middle' };
    headCell.border = BORDER_THIN;

    const valCell = sheet.getCell(`${col}13`);
    valCell.value = kpi.value;
    valCell.numFmt = kpi.format;
    valCell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: COLORS.accentGreen } };
    valCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.accentSoftGreen } };
    valCell.alignment = { horizontal: 'center', vertical: 'middle' };
    valCell.border = BORDER_THIN;
  });

  let currentRow = 15;

  // Section 2: Country-Specific Fiscal Breakdown Blocks
  // ONLY render Venezuela (SENIAT) if VES is present in the report!
  if (detectedCurrencies.includes('VES')) {
    const vesExpenses = expenses.filter((e) => e.originalCurrency === 'VES');
    const totalVes = vesExpenses.reduce((sum, e) => sum + e.totalLocal, 0);
    const totalTaxBaseVes = vesExpenses.reduce((sum, e) => sum + e.taxBaseLocal, 0);
    const totalIvaVes = vesExpenses.reduce((sum, e) => sum + e.vatLocal, 0);
    const totalIgtfVes = vesExpenses.reduce((sum, e) => sum + e.specialTaxLocal, 0);
    const totalExemptVes = vesExpenses.reduce((sum, e) => sum + e.exemptLocal, 0);

    const fiscalExpensesVes = vesExpenses.filter((e) => e.hasFiscalValidity !== false);
    const nonFiscalExpensesVes = vesExpenses.filter((e) => e.hasFiscalValidity === false);
    const totalFiscalVes = fiscalExpensesVes.reduce((sum, e) => sum + e.totalLocal, 0);
    const totalNonFiscalVes = nonFiscalExpensesVes.reduce((sum, e) => sum + e.totalLocal, 0);

    sheet.getCell(`B${currentRow}`).value = '2. RESUMEN FISCAL VENEZUELA (SENIAT)';
    sheet.getCell(`B${currentRow}`).font = { name: 'Calibri', size: 11, bold: true, color: { argb: COLORS.headerBg } };
    sheet.getRow(currentRow).height = 22;
    currentRow++;

    renderFiscalTable(sheet, currentRow, [
      ['Base Imponible Gravable (IVA 16%)', totalTaxBaseVes, '#,##0.00', 'Monto gravado sujeto a la alícuota general de IVA.'],
      ['Impuesto al Valor Agregado (IVA 16%)', totalIvaVes, '#,##0.00', 'Débito/crédito fiscal liquidado a favor del SENIAT.'],
      ['Impuesto a Grandes Transacciones Financieras (IGTF 3%)', totalIgtfVes, '#,##0.00', 'Tributo por operaciones en divisas o moneda extranjera.'],
      ['Monto Exento / Exonerado', totalExemptVes, '#,##0.00', 'Operaciones sin incidencia impositiva de IVA.'],
      ['Total Facturas Fiscales SENIAT (Deducible)', totalFiscalVes, '#,##0.00', 'Gastos con factura legal y crédito fiscal de IVA.'],
      ['Total Notas de Entrega / Recibos (No Deducible)', totalNonFiscalVes, '#,##0.00', 'Gastos sin factura legal SENIAT (sin derecho a crédito fiscal).'],
      ['Total Consolidado en Bolívares (VES)', totalVes, '#,##0.00', 'Suma total facturada en moneda legal venezolana.'],
    ]);

    currentRow += 9;
  }

  // Render Mexico (SAT) if MXN is present in the report
  if (detectedCurrencies.includes('MXN')) {
    const mxnExpenses = expenses.filter((e) => e.originalCurrency === 'MXN');
    const totalMxn = mxnExpenses.reduce((sum, e) => sum + e.totalLocal, 0);
    const totalTaxBaseMxn = mxnExpenses.reduce((sum, e) => sum + e.taxBaseLocal, 0);
    const totalIvaMxn = mxnExpenses.reduce((sum, e) => sum + e.vatLocal, 0);
    const totalIepsMxn = mxnExpenses.reduce((sum, e) => sum + e.specialTaxLocal, 0);
    const totalExemptMxn = mxnExpenses.reduce((sum, e) => sum + e.exemptLocal, 0);

    const sectionNum = detectedCurrencies.includes('VES') ? '3' : '2';
    sheet.getCell(`B${currentRow}`).value = `${sectionNum}. RESUMEN FISCAL MÉXICO (SAT)`;
    sheet.getCell(`B${currentRow}`).font = { name: 'Calibri', size: 11, bold: true, color: { argb: COLORS.headerBg } };
    sheet.getRow(currentRow).height = 22;
    currentRow++;

    renderFiscalTable(sheet, currentRow, [
      ['Base Gravable (IVA 16% / 8% Fronterizo)', totalTaxBaseMxn, '#,##0.00', 'Subtotal antes de impuestos de comprobantes fiscales digitales (CFDI).'],
      ['IVA Trasladado (16%)', totalIvaMxn, '#,##0.00', 'Impuesto al Valor Agregado acreditable conforme a la LIVA.'],
      ['IEPS (Impuesto Especial sobre Producción y Servicios)', totalIepsMxn, '#,##0.00', 'Impuesto especial aplicable a gasolinas, tabacos y alimentos calóricos.'],
      ['Actos a Tasa 0% / Exentos', totalExemptMxn, '#,##0.00', 'Actividades comerciales exentas o con tasa cero conforme al SAT.'],
      ['Total Consolidado en Pesos Mexicanos (MXN)', totalMxn, '#,##0.00', 'Total facturado amparado por CFDI en territorio mexicano.'],
    ]);

    currentRow += 7;
  }

  // Render Colombia (DIAN) if COP is present
  if (detectedCurrencies.includes('COP')) {
    const copExpenses = expenses.filter((e) => e.originalCurrency === 'COP');
    const totalCop = copExpenses.reduce((sum, e) => sum + e.totalLocal, 0);
    const totalTaxBaseCop = copExpenses.reduce((sum, e) => sum + e.taxBaseLocal, 0);
    const totalIvaCop = copExpenses.reduce((sum, e) => sum + e.vatLocal, 0);
    const totalIncCop = copExpenses.reduce((sum, e) => sum + e.specialTaxLocal, 0);
    const totalExemptCop = copExpenses.reduce((sum, e) => sum + e.exemptLocal, 0);

    sheet.getCell(`B${currentRow}`).value = `RESUMEN FISCAL COLOMBIA (DIAN)`;
    sheet.getCell(`B${currentRow}`).font = { name: 'Calibri', size: 11, bold: true, color: { argb: COLORS.headerBg } };
    sheet.getRow(currentRow).height = 22;
    currentRow++;

    renderFiscalTable(sheet, currentRow, [
      ['Base Gravable (IVA 19% / 5%)', totalTaxBaseCop, '#,##0.00', 'Monto gravable según Estatuto Tributario de la DIAN.'],
      ['Impuesto sobre las Ventas (IVA 19%)', totalIvaCop, '#,##0.00', 'IVA generado y descontable por compras y servicios.'],
      ['Impuesto Nacional al Consumo (INC 8%)', totalIncCop, '#,##0.00', 'Impuesto aplicable al servicio de comidas y bebidas.'],
      ['Excluido / Exento de IVA', totalExemptCop, '#,##0.00', 'Bienes de la canasta o servicios exentos de imposición.'],
      ['Total Consolidado en Pesos Colombianos (COP)', totalCop, '#,##0.00', 'Total facturado en territorio colombiano.'],
    ]);

    currentRow += 7;
  }

  // Section: Category Distribution
  sheet.getCell(`B${currentRow}`).value = 'DISTRIBUCIÓN DE GASTOS POR CATEGORÍA';
  sheet.getCell(`B${currentRow}`).font = { name: 'Calibri', size: 11, bold: true, color: { argb: COLORS.headerBg } };
  sheet.getRow(currentRow).height = 22;
  currentRow++;

  const catHeadRow = currentRow;
  sheet.getRow(catHeadRow).height = 20;

  const catCols = [
    { col: 'B', title: 'Categoría', align: 'left' },
    { col: 'C', title: 'N° Facturas', align: 'center' },
    { col: 'D', title: 'Total Consolidado (USD)', align: 'right' },
    { col: 'E', title: '% del Presupuesto', align: 'right' },
  ];

  catCols.forEach((c) => {
    const cell = sheet.getCell(`${c.col}${catHeadRow}`);
    cell.value = c.title;
    cell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: COLORS.white } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.headerBg } };
    cell.alignment = { horizontal: c.align as ExcelJS.Alignment['horizontal'], vertical: 'middle' };
    cell.border = BORDER_THIN;
  });

  const categoryMap = new Map<string, { count: number; totalUsd: number }>();
  expenses.forEach((item) => {
    const cat = item.category || 'Otros';
    const curr = categoryMap.get(cat) || { count: 0, totalUsd: 0 };
    curr.count += 1;
    curr.totalUsd += item.totalUsd || 0;
    categoryMap.set(cat, curr);
  });

  const sortedCategories = Array.from(categoryMap.entries()).sort((a, b) => b[1].totalUsd - a[1].totalUsd);
  let currentCatRow = catHeadRow + 1;

  sortedCategories.forEach(([cat, metrics], cIdx) => {
    sheet.getRow(currentCatRow).height = 19;
    const isZebra = cIdx % 2 === 1;
    const rowFill: ExcelJS.Fill = isZebra
      ? { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.zebraRow } }
      : { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.white } };

    const bCell = sheet.getCell(`B${currentCatRow}`);
    bCell.value = cat;
    bCell.font = { name: 'Calibri', size: 9 };
    bCell.fill = rowFill;
    bCell.border = BORDER_THIN;

    const cCell = sheet.getCell(`C${currentCatRow}`);
    cCell.value = metrics.count;
    cCell.numFmt = '#,##0';
    cCell.font = { name: 'Calibri', size: 9 };
    cCell.alignment = { horizontal: 'center' };
    cCell.fill = rowFill;
    cCell.border = BORDER_THIN;

    const dCell = sheet.getCell(`D${currentCatRow}`);
    dCell.value = metrics.totalUsd;
    dCell.numFmt = '$#,##0.00';
    dCell.font = { name: 'Calibri', size: 9 };
    dCell.alignment = { horizontal: 'right' };
    dCell.fill = rowFill;
    dCell.border = BORDER_THIN;

    const eCell = sheet.getCell(`E${currentCatRow}`);
    eCell.value = totalUsd > 0 ? metrics.totalUsd / totalUsd : 0;
    eCell.numFmt = '0.0%';
    eCell.font = { name: 'Calibri', size: 9 };
    eCell.alignment = { horizontal: 'right' };
    eCell.fill = rowFill;
    eCell.border = BORDER_THIN;

    currentCatRow++;
  });

  // Total summary row for categories
  if (sortedCategories.length > 0) {
    sheet.getRow(currentCatRow).height = 20;

    const bTotal = sheet.getCell(`B${currentCatRow}`);
    bTotal.value = 'TOTAL CONSOLIDADO';
    bTotal.font = { name: 'Calibri', size: 9, bold: true };
    bTotal.border = BORDER_TOTAL;

    const cTotal = sheet.getCell(`C${currentCatRow}`);
    cTotal.value = { formula: `SUM(C${catHeadRow + 1}:C${currentCatRow - 1})` };
    cTotal.numFmt = '#,##0';
    cTotal.font = { name: 'Calibri', size: 9, bold: true };
    cTotal.alignment = { horizontal: 'center' };
    cTotal.border = BORDER_TOTAL;

    const dTotal = sheet.getCell(`D${currentCatRow}`);
    dTotal.value = { formula: `SUM(D${catHeadRow + 1}:D${currentCatRow - 1})` };
    dTotal.numFmt = '$#,##0.00';
    dTotal.font = { name: 'Calibri', size: 9, bold: true, color: { argb: COLORS.accentGreen } };
    dTotal.alignment = { horizontal: 'right' };
    dTotal.border = BORDER_TOTAL;

    const eTotal = sheet.getCell(`E${currentCatRow}`);
    eTotal.value = 1.0;
    eTotal.numFmt = '0.0%';
    eTotal.font = { name: 'Calibri', size: 9, bold: true };
    eTotal.alignment = { horizontal: 'right' };
    eTotal.border = BORDER_TOTAL;
  }

  // Column widths
  sheet.getColumn('A').width = 4;
  sheet.getColumn('B').width = 38;
  sheet.getColumn('C').width = 24;
  sheet.getColumn('D').width = 24;
  sheet.getColumn('E').width = 24;
  sheet.getColumn('F').width = 24;
  sheet.getColumn('G').width = 24;
  sheet.getColumn('H').width = 24;
}

/**
 * @name appendDisclaimerBannerRow
 * @description [Compliance Helper]: Inserts a highlighted amber informational notice row
 * stating that the workbook has no official tax validity and requires review by a certified
 * accountant prior to tax filing.
 */
function appendDisclaimerBannerRow(
  sheet: ExcelJS.Worksheet,
  startCol: string,
  endCol: string,
  rowNumber: number
): void {
  sheet.mergeCells(`${startCol}${rowNumber}:${endCol}${rowNumber}`);
  const cell = sheet.getCell(`${startCol}${rowNumber}`);
  cell.value = `⚠️ ${FISCAL_REPORT_DISCLAIMER.title.toUpperCase()} — ${FISCAL_REPORT_DISCLAIMER.body}`;
  cell.font = {
    name: 'Calibri',
    size: 9,
    bold: true,
    color: { argb: COLORS.amberLeakageText },
  };
  cell.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: COLORS.amberLeakageBg },
  };
  cell.alignment = {
    horizontal: 'left',
    vertical: 'middle',
    wrapText: true,
  };
  cell.border = {
    top: { style: 'thin', color: { argb: COLORS.amberLeakageBorder } },
    bottom: { style: 'thin', color: { argb: COLORS.amberLeakageBorder } },
    left: { style: 'medium', color: { argb: COLORS.amberLeakageBorder } },
    right: { style: 'thin', color: { argb: COLORS.amberLeakageBorder } },
  };
  sheet.getRow(rowNumber).height = 42;
}

/**
 * @name renderFiscalTable
 * @description [Helper]: Renders a structured 5-row fiscal accounting table on the Summary worksheet.
 */
function renderFiscalTable(
  sheet: ExcelJS.Worksheet,
  startRow: number,
  rows: [string, number, string, string][]
): void {
  sheet.getRow(startRow).height = 20;

  sheet.getCell(`B${startRow}`).value = 'Concepto Tributario';
  sheet.getCell(`B${startRow}`).font = { name: 'Calibri', size: 9, bold: true, color: { argb: COLORS.white } };
  sheet.getCell(`B${startRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.summaryHeaderBg } };
  sheet.getCell(`B${startRow}`).border = BORDER_THIN;

  sheet.getCell(`C${startRow}`).value = 'Monto Fiscal';
  sheet.getCell(`C${startRow}`).font = { name: 'Calibri', size: 9, bold: true, color: { argb: COLORS.white } };
  sheet.getCell(`C${startRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.summaryHeaderBg } };
  sheet.getCell(`C${startRow}`).alignment = { horizontal: 'right' };
  sheet.getCell(`C${startRow}`).border = BORDER_THIN;

  sheet.mergeCells(`D${startRow}:G${startRow}`);
  sheet.getCell(`D${startRow}`).value = 'Fundamento Legal y Alcance';
  sheet.getCell(`D${startRow}`).font = { name: 'Calibri', size: 9, bold: true, color: { argb: COLORS.white } };
  sheet.getCell(`D${startRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.summaryHeaderBg } };
  sheet.getCell(`D${startRow}`).border = BORDER_THIN;

  rows.forEach(([concept, amt, fmt, notes], idx) => {
    const rNum = startRow + 1 + idx;
    sheet.getRow(rNum).height = 19;

    const isTotal = idx === rows.length - 1;
    const fontStyle = { name: 'Calibri', size: 9, bold: isTotal, color: { argb: COLORS.textDark } };
    const borderStyle = isTotal ? BORDER_TOTAL : BORDER_THIN;

    sheet.getCell(`B${rNum}`).value = concept;
    sheet.getCell(`B${rNum}`).font = fontStyle;
    sheet.getCell(`B${rNum}`).border = borderStyle;

    const amtCell = sheet.getCell(`C${rNum}`);
    amtCell.value = amt;
    amtCell.numFmt = fmt;
    amtCell.font = {
      name: 'Calibri',
      size: 9,
      bold: isTotal,
      color: isTotal ? { argb: COLORS.accentGreen } : { argb: COLORS.textDark },
    };
    amtCell.alignment = { horizontal: 'right' };
    amtCell.border = borderStyle;

    sheet.mergeCells(`D${rNum}:G${rNum}`);
    sheet.getCell(`D${rNum}`).value = notes;
    sheet.getCell(`D${rNum}`).font = { name: 'Calibri', size: 8, italic: true, color: { argb: COLORS.textMuted } };
    sheet.getCell(`D${rNum}`).border = borderStyle;
  });
}

/* ─────────────────────────────────────────────────────────────
 * Sheet 2: Detalle de Gastos (Multi-Currency Analytical Table)
 * ───────────────────────────────────────────────────────────── */

function buildExpenseDetailSheet(
  workbook: ExcelJS.Workbook,
  expenses: ReportExpenseItem[]
): void {
  const sheet = workbook.addWorksheet('Detalle de Gastos', {
    views: [{ state: 'frozen', ySplit: 1, showGridLines: true }],
  });

  const columns: {
    header: string;
    key: string;
    width: number;
    align: ExcelJS.Alignment['horizontal'];
    format?: string;
  }[] = [
    { header: '#', key: 'index', width: 6, align: 'center' },
    { header: 'Fecha', key: 'expenseDate', width: 13, align: 'center' },
    { header: 'Tipo', key: 'expenseType', width: 18, align: 'center' },
    { header: 'Empleado', key: 'employeeName', width: 22, align: 'left' },
    { header: 'Proyecto', key: 'projectName', width: 22, align: 'left' },
    { header: 'Método de Pago', key: 'paymentMethodName', width: 22, align: 'left' },
    { header: 'Categoría', key: 'category', width: 18, align: 'left' },
    { header: 'Comercio / Proveedor', key: 'merchantName', width: 28, align: 'left' },
    { header: 'ID Fiscal (RIF/RFC/NIT)', key: 'merchantTaxId', width: 18, align: 'center' },
    { header: 'N° Factura / Control', key: 'invoiceNumber', width: 18, align: 'center' },
    { header: 'Concepto', key: 'concept', width: 30, align: 'left' },
    { header: 'Jurisdicción Fiscal', key: 'jurisdictionName', width: 22, align: 'left' },
    { header: 'Validez Fiscal', key: 'hasFiscalValidityLabel', width: 22, align: 'center' },
    { header: 'Tipo Documento', key: 'documentTypeLabel', width: 22, align: 'center' },
    { header: 'Estado (USA)', key: 'stateRegion', width: 14, align: 'center' },
    { header: 'Subtotal USD', key: 'subtotalUsd', width: 16, align: 'right', format: '$#,##0.00' },
    { header: 'Sales Tax USD', key: 'salesTaxUsd', width: 16, align: 'right', format: '$#,##0.00' },
    { header: 'Propina USD', key: 'tipUsd', width: 14, align: 'right', format: '$#,##0.00' },
    { header: 'Estado Tax USA', key: 'usaTaxStatusLabel', width: 24, align: 'center' },
    { header: 'Moneda Orig.', key: 'originalCurrency', width: 13, align: 'center' },
    { header: 'Monto Nominal', key: 'nominalAmount', width: 16, align: 'right', format: '#,##0.00' },
    { header: 'Tasa vs USD', key: 'exchangeRate', width: 14, align: 'right', format: '#,##0.0000' },
    { header: 'Base Imponible Local', key: 'taxBaseLocal', width: 20, align: 'right', format: '#,##0.00' },
    { header: 'Exento Local', key: 'exemptLocal', width: 16, align: 'right', format: '#,##0.00' },
    { header: 'Impuesto IVA / Sales Tax', key: 'vatLocal', width: 22, align: 'right', format: '#,##0.00' },
    { header: 'Impuestos Esp. (IGTF/IEPS)', key: 'specialTaxLocal', width: 22, align: 'right', format: '#,##0.00' },
    { header: 'Total Moneda Local', key: 'totalLocal', width: 20, align: 'right', format: '#,##0.00' },
    { header: 'Total Consolidado (USD)', key: 'totalUsd', width: 20, align: 'right', format: '$#,##0.00' },
    { header: 'Estado', key: 'status', width: 15, align: 'center' },
    { header: 'Comprobante', key: 'receiptUrl', width: 18, align: 'center' },
  ];

  sheet.columns = columns.map((c) => ({
    header: c.header,
    key: c.key,
    width: c.width,
  }));

  // Style Header Row (Row 1)
  const headerRow = sheet.getRow(1);
  headerRow.height = 26;

  headerRow.eachCell((cell, colNumber) => {
    cell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: COLORS.white } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.headerBg } };
    cell.alignment = {
      horizontal: columns[colNumber - 1]?.align || 'left',
      vertical: 'middle',
      wrapText: false,
    };
    cell.border = BORDER_HEADER;
  });

  // Enable AutoFilter covering headers and data rows (ECMA-376 OpenXML standard)
  if (expenses.length > 0) {
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: expenses.length + 1, column: columns.length },
    };
  }

  // Populate Data Rows
  expenses.forEach((item, index) => {
    const rowNumber = index + 2;
    const isZebra = index % 2 === 1;
    const isLeakage = item.usaTaxStatus === 'FUGA_FISCAL_RECUPERABLE';
    const isNonFiscalVe = item.hasFiscalValidity === false && (item.countryCode === 'VE' || item.originalCurrency === 'VES');
    const rowFill: ExcelJS.Fill = (isLeakage || isNonFiscalVe)
      ? { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.amberLeakageBg } }
      : isZebra
      ? { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.zebraRow } }
      : { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.white } };

    const row = sheet.getRow(rowNumber);
    row.height = 20;

    const hasFiscal = item.hasFiscalValidity !== false;
    const isVeOrVes = item.countryCode === 'VE' || item.originalCurrency === 'VES';
    const hasFiscalValidityLabel = isVeOrVes
      ? (hasFiscal ? 'Factura Fiscal SENIAT' : 'Sin Validez Fiscal')
      : 'Válido';
    const documentTypeLabel = item.documentType === 'VOUCHER_POS'
      ? 'Voucher Punto de Venta'
      : item.documentType === 'NOTA_ENTREGA'
      ? 'Nota de Entrega'
      : item.documentType === 'RECIBO_NO_FISCAL'
      ? 'Recibo sin validez fiscal'
      : item.documentType === 'FACTURA_FISCAL'
      ? 'Factura Fiscal'
      : (item.documentType || 'Factura');

    const rowData: Record<string, unknown> = {
      index: index + 1,
      expenseDate: item.expenseDate,
      expenseType: item.expenseType,
      employeeName: item.employeeName,
      projectName: item.projectName,
      paymentMethodName: item.paymentMethodName || '—',
      category: item.category,
      merchantName: item.merchantName,
      merchantTaxId: item.merchantTaxId || '—',
      invoiceNumber: item.invoiceNumber || '—',
      concept: item.concept || '—',
      jurisdictionName: item.jurisdictionName,
      hasFiscalValidityLabel,
      documentTypeLabel,
      stateRegion: item.stateRegion || '—',
      subtotalUsd: item.subtotalUsd ?? item.totalUsd,
      salesTaxUsd: item.salesTaxUsd ?? 0,
      tipUsd: item.tipUsd ?? 0,
      usaTaxStatusLabel: formatUsaTaxStatus(item.usaTaxStatus),
      originalCurrency: item.originalCurrency,
      nominalAmount: item.nominalAmount,
      exchangeRate: item.exchangeRate,
      taxBaseLocal: item.taxBaseLocal,
      exemptLocal: item.exemptLocal,
      vatLocal: item.vatLocal,
      specialTaxLocal: item.specialTaxLocal,
      totalLocal: item.totalLocal,
      totalUsd: item.totalUsd,
      status: item.status,
      receiptUrl: item.receiptUrl,
    };

    columns.forEach((col, colIdx) => {
      const cell = row.getCell(colIdx + 1);
      const val = rowData[col.key];

      if (col.key === 'receiptUrl') {
        writeProofHyperlinkOrLabel(cell, val, 'Ver Comprobante');
      } else if (typeof val === 'number') {
        cell.value = Number.isFinite(val) ? val : 0;
        cell.font = { name: 'Calibri', size: 9, color: { argb: COLORS.textDark } };
      } else {
        cell.value = sanitizeExcelText(val);
        cell.font = { name: 'Calibri', size: 9, color: { argb: COLORS.textDark } };
      }

      if (col.format) {
        cell.numFmt = col.format;
      }

      cell.alignment = {
        horizontal: col.align,
        vertical: 'middle',
      };
      cell.fill = rowFill;
      cell.border = BORDER_THIN;
    });
  });

  if (expenses.length === 0) {
    const emptyRow = sheet.getRow(2);
    emptyRow.height = 24;
    sheet.mergeCells('A2:J2');
    const emptyCell = sheet.getCell('A2');
    emptyCell.value = 'No se registraron gastos operativos para los filtros seleccionados.';
    emptyCell.font = { name: 'Calibri', size: 9, italic: true, color: { argb: COLORS.textMuted } };
    emptyCell.alignment = { horizontal: 'left', vertical: 'middle' };
    appendDisclaimerBannerRow(sheet, 'A', 'K', 4);
    return;
  }

  // Footer Totals Row
  const totalRowNum = expenses.length + 2;
  const footerRow = sheet.getRow(totalRowNum);
  footerRow.height = 24;

  columns.forEach((_, idx) => {
    const cell = footerRow.getCell(idx + 1);
    cell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: COLORS.textDark } };
    cell.border = BORDER_TOTAL;
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.accentSoftGreen } };
  });

  const labelCell = footerRow.getCell(1);
  labelCell.value = 'TOTALES';
  labelCell.alignment = { horizontal: 'center', vertical: 'middle' };

  const startRow = 2;
  const endRow = totalRowNum - 1;

  // Dynamically calculate column letter for Total USD
  const totalUsdColIdx = columns.findIndex((c) => c.key === 'totalUsd') + 1;
  const toColLetter = (n: number) => {
    let s = '';
    while (n > 0) {
      const m = (n - 1) % 26;
      s = String.fromCharCode(65 + m) + s;
      n = Math.floor((n - m) / 26);
    }
    return s;
  };
  const usdColLetter = toColLetter(totalUsdColIdx);
  const usdCell = footerRow.getCell(totalUsdColIdx);
  usdCell.value = { formula: `SUM(${usdColLetter}${startRow}:${usdColLetter}${endRow})` };
  usdCell.numFmt = '$#,##0.00';
  usdCell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: COLORS.accentGreen } };
  usdCell.alignment = { horizontal: 'right', vertical: 'middle' };

  // Informational compliance notice below the AutoFilter data table
  appendDisclaimerBannerRow(sheet, 'A', 'K', totalRowNum + 2);
}

/* ─────────────────────────────────────────────────────────────
 * Sheet 2b / Dedicated Tab: Reembolsos
 * ───────────────────────────────────────────────────────────── */

function formatReimbursementStatusLabel(
  status: string,
  resolutionStatus?: string | null
): string {
  const isParcial = resolutionStatus === 'APROBADO_PARCIAL';
  switch (status) {
    case 'PENDIENTE':
    case 'REQUIERE_APROBACION_ESPECIAL':
    case 'REVISION_DUPLICADO':
      return 'Pendiente';
    case 'PROCESADO':
    case 'APROBADO':
      return isParcial ? 'Aprobado Parcial (Procesado)' : 'Aprobado Total (Procesado)';
    case 'TRANSFERIDO':
      return isParcial ? 'Transferido (Parcial)' : 'Transferido';
    case 'RECHAZADO':
      return 'Rechazado';
    default:
      return status || 'Pendiente';
  }
}

function formatReimbursementResolutionLabel(
  status: string,
  resolutionStatus?: string | null
): string {
  if (resolutionStatus === 'APROBADO_PARCIAL') return 'Aprobación Parcial';
  if (resolutionStatus === 'APROBADO_TOTAL') return 'Aprobación Total';
  if (resolutionStatus === 'RECHAZADO' || status === 'RECHAZADO') return 'Rechazado';
  if (status === 'PROCESADO' || status === 'APROBADO' || status === 'TRANSFERIDO') {
    return 'Aprobación Total';
  }
  return 'Pendiente de Revisión';
}

function resolveReimbursementApprovedUsd(item: ReportExpenseItem): number {
  if (item.status === 'RECHAZADO' || item.resolutionStatus === 'RECHAZADO') {
    return 0;
  }
  if (
    item.status === 'PENDIENTE' ||
    item.status === 'REQUIERE_APROBACION_ESPECIAL' ||
    item.status === 'REVISION_DUPLICADO'
  ) {
    return 0;
  }
  if (
    item.resolutionStatus === 'APROBADO_PARCIAL' &&
    item.approvedAmountUsd != null &&
    item.approvedAmountUsd > 0
  ) {
    return Number(item.approvedAmountUsd.toFixed(2));
  }
  return Number((item.totalUsd || 0).toFixed(2));
}

function resolveReimbursementApprovedLocal(item: ReportExpenseItem): number {
  if (item.status === 'RECHAZADO' || item.resolutionStatus === 'RECHAZADO') {
    return 0;
  }
  if (
    item.status === 'PENDIENTE' ||
    item.status === 'REQUIERE_APROBACION_ESPECIAL' ||
    item.status === 'REVISION_DUPLICADO'
  ) {
    return 0;
  }
  if (
    item.resolutionStatus === 'APROBADO_PARCIAL' &&
    item.approvedAmountLocal != null &&
    item.approvedAmountLocal > 0
  ) {
    return Number(item.approvedAmountLocal.toFixed(2));
  }
  return Number((item.nominalAmount || 0).toFixed(2));
}

/**
 * @name buildReimbursementsSheet
 * @description [Business Logic]: Builds the dedicated "Reembolsos" Excel worksheet containing
 * executive KPI summary (requested vs. approved payout USD, pending/settled/rejected counts),
 * fiscal disclaimer banner, and an AutoFiltered line-item table preserving full audit history.
 */
function buildReimbursementsSheet(
  workbook: ExcelJS.Workbook,
  options: {
    companyName: string;
    companyRif?: string | null;
    generatedByName: string;
    scopeLabel?: string;
    filters: ReportFilters;
    reimbursements: ReportExpenseItem[];
  }
): void {
  const { companyName, generatedByName, scopeLabel, filters, reimbursements } = options;
  const sheet = workbook.addWorksheet('Reembolsos', {
    views: [{ state: 'frozen', ySplit: 12, showGridLines: true }],
  });

  const currencySet = new Set<string>();
  reimbursements.forEach((r) => currencySet.add(r.originalCurrency));
  const detectedCurrencies =
    currencySet.size > 0 ? Array.from(currencySet) : ['USD'];

  // Title & Subtitle
  sheet.mergeCells('A2:L2');
  const titleCell = sheet.getCell('A2');
  titleCell.value = 'RENDY • REPORTE DETALLADO DE SOLICITUDES DE REEMBOLSO';
  titleCell.font = {
    name: 'Calibri',
    size: 15,
    bold: true,
    color: { argb: COLORS.headerBg },
  };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left' };
  sheet.getRow(2).height = 26;

  sheet.mergeCells('A3:L3');
  const subCell = sheet.getCell('A3');
  subCell.value = `Trazabilidad de Gastos Personales, Resoluciones Totales/Parciales y Liquidaciones (${detectedCurrencies.join(', ')})`;
  subCell.font = {
    name: 'Calibri',
    size: 10,
    italic: true,
    color: { argb: COLORS.textMuted },
  };
  sheet.getRow(3).height = 18;

  // Compliance Disclaimer Row
  appendDisclaimerBannerRow(sheet, 'A', 'L', 4);
  sheet.getRow(5).height = 8;

  // Metadata rows
  const metaPairs: [string, string, string, string][] = [
    ['Empresa:', companyName || 'Rendy Demo', 'Generado Por:', generatedByName],
    [
      'Alcance / Rol:',
      scopeLabel || 'Organización',
      'Período:',
      filters.dateFrom && filters.dateTo
        ? `${filters.dateFrom} al ${filters.dateTo}`
        : 'Histórico Completo',
    ],
  ];

  metaPairs.forEach((pair, idx) => {
    const rNum = 6 + idx;
    sheet.getRow(rNum).height = 19;
    sheet.getCell(`A${rNum}`).value = pair[0];
    sheet.getCell(`A${rNum}`).font = {
      name: 'Calibri',
      size: 9,
      bold: true,
      color: { argb: COLORS.textMuted },
    };
    sheet.getCell(`B${rNum}`).value = pair[1];
    sheet.getCell(`B${rNum}`).font = {
      name: 'Calibri',
      size: 10,
      bold: true,
      color: { argb: COLORS.textDark },
    };
    sheet.getCell(`D${rNum}`).value = pair[2];
    sheet.getCell(`D${rNum}`).font = {
      name: 'Calibri',
      size: 9,
      bold: true,
      color: { argb: COLORS.textMuted },
    };
    sheet.getCell(`E${rNum}`).value = pair[3];
    sheet.getCell(`E${rNum}`).font = {
      name: 'Calibri',
      size: 10,
      bold: true,
      color: { argb: COLORS.textDark },
    };
  });

  // KPI Bar (Rows 9-10)
  const totalSolicitadoUsd = reimbursements.reduce((acc, r) => acc + (r.totalUsd || 0), 0);
  const totalAprobadoUsd = reimbursements.reduce(
    (acc, r) => acc + resolveReimbursementApprovedUsd(r),
    0
  );
  const pendingCount = reimbursements.filter((r) =>
    ['PENDIENTE', 'REQUIERE_APROBACION_ESPECIAL', 'REVISION_DUPLICADO'].includes(r.status)
  ).length;
  const approvedOrSettledCount = reimbursements.filter((r) =>
    ['PROCESADO', 'APROBADO', 'TRANSFERIDO'].includes(r.status)
  ).length;
  const partialCount = reimbursements.filter(
    (r) => r.resolutionStatus === 'APROBADO_PARCIAL'
  ).length;
  const rejectedCount = reimbursements.filter((r) => r.status === 'RECHAZADO').length;

  const kpis = [
    { col: 'A', label: 'Solicitudes', val: reimbursements.length, fmt: '#,##0' },
    { col: 'B', label: 'Total Solicitado (USD)', val: totalSolicitadoUsd, fmt: '$#,##0.00' },
    { col: 'C', label: 'Total Aprobado (USD)', val: totalAprobadoUsd, fmt: '$#,##0.00' },
    { col: 'D', label: 'Pendientes', val: pendingCount, fmt: '#,##0' },
    { col: 'E', label: 'Aprobados / Pagados', val: approvedOrSettledCount, fmt: '#,##0' },
    { col: 'F', label: 'Aprobaciones Parciales', val: partialCount, fmt: '#,##0' },
    { col: 'G', label: 'Rechazados', val: rejectedCount, fmt: '#,##0' },
  ];

  sheet.getRow(9).height = 18;
  sheet.getRow(10).height = 24;
  kpis.forEach((k) => {
    const h = sheet.getCell(`${k.col}9`);
    h.value = k.label;
    h.font = { name: 'Calibri', size: 8, bold: true, color: { argb: COLORS.white } };
    h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.summaryHeaderBg } };
    h.alignment = { horizontal: 'center', vertical: 'middle' };
    h.border = BORDER_THIN;

    const v = sheet.getCell(`${k.col}10`);
    v.value = k.val;
    v.numFmt = k.fmt;
    v.font = { name: 'Calibri', size: 10, bold: true, color: { argb: COLORS.accentGreen } };
    v.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.accentSoftGreen } };
    v.alignment = { horizontal: 'center', vertical: 'middle' };
    v.border = BORDER_THIN;
  });

  // Table Headers at Row 12
  const headerRowNum = 12;
  const columns: {
    header: string;
    key: string;
    width: number;
    align: ExcelJS.Alignment['horizontal'];
    format?: string;
  }[] = [
    { header: '#', key: 'index', width: 8, align: 'center' },
    { header: 'Fecha Gasto', key: 'expenseDate', width: 14, align: 'center' },
    { header: 'Solicitante', key: 'employeeName', width: 24, align: 'left' },
    { header: 'Categoría', key: 'category', width: 18, align: 'left' },
    { header: 'Comercio / Proveedor', key: 'merchantName', width: 26, align: 'left' },
    { header: 'ID Fiscal (RIF/RFC/NIT)', key: 'merchantTaxId', width: 18, align: 'center' },
    { header: 'N° Factura', key: 'invoiceNumber', width: 16, align: 'center' },
    { header: 'Concepto', key: 'concept', width: 26, align: 'left' },
    { header: 'Moneda Orig.', key: 'originalCurrency', width: 13, align: 'center' },
    { header: 'Monto Solicitado Nominal', key: 'nominalAmount', width: 22, align: 'right', format: '#,##0.00' },
    { header: 'Tasa vs USD', key: 'exchangeRate', width: 14, align: 'right', format: '#,##0.0000' },
    { header: 'Monto Solicitado (USD)', key: 'totalUsd', width: 20, align: 'right', format: '$#,##0.00' },
    { header: 'Estado', key: 'statusLabel', width: 24, align: 'center' },
    { header: 'Tipo Resolución', key: 'resolutionLabel', width: 22, align: 'center' },
    { header: 'Monto Aprobado (USD)', key: 'approvedAmountUsd', width: 20, align: 'right', format: '$#,##0.00' },
    { header: 'Monto Aprobado Nominal', key: 'approvedAmountLocal', width: 22, align: 'right', format: '#,##0.00' },
    { header: 'Motivo (Parcial / Rechazo)', key: 'resolutionReason', width: 38, align: 'left' },
    { header: 'Fecha Resolución', key: 'resolvedAt', width: 16, align: 'center' },
    { header: 'Fecha Transferencia', key: 'transferDate', width: 18, align: 'center' },
    { header: 'Comprobante Gasto', key: 'receiptUrl', width: 18, align: 'center' },
    { header: 'Comprobante Pago', key: 'paymentProofUrl', width: 18, align: 'center' },
  ];

  columns.forEach((col, idx) => {
    sheet.getColumn(idx + 1).width = col.width;
  });

  const headerRow = sheet.getRow(headerRowNum);
  headerRow.height = 26;
  columns.forEach((col, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = col.header;
    cell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: COLORS.white } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.headerBg } };
    cell.alignment = { horizontal: col.align, vertical: 'middle', wrapText: false };
    cell.border = BORDER_HEADER;
  });

  if (reimbursements.length === 0) {
    const emptyRow = sheet.getRow(headerRowNum + 1);
    emptyRow.height = 24;
    sheet.mergeCells(`A${headerRowNum + 1}:I${headerRowNum + 1}`);
    const emptyCell = sheet.getCell(`A${headerRowNum + 1}`);
    emptyCell.value = 'No se registraron solicitudes de reembolso para los filtros seleccionados.';
    emptyCell.font = { name: 'Calibri', size: 9, italic: true, color: { argb: COLORS.textMuted } };
    emptyCell.alignment = { horizontal: 'left', vertical: 'middle' };
    return;
  }

  sheet.autoFilter = {
    from: { row: headerRowNum, column: 1 },
    to: { row: headerRowNum + reimbursements.length, column: columns.length },
  };

  reimbursements.forEach((item, index) => {
    const rowNumber = headerRowNum + 1 + index;
    const isZebra = index % 2 === 1;
    const isPartial = item.resolutionStatus === 'APROBADO_PARCIAL';
    const isRejected = item.status === 'RECHAZADO';

    const rowFill: ExcelJS.Fill = isPartial
      ? { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.amberLeakageBg } }
      : isZebra
      ? { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.zebraRow } }
      : { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.white } };

    const row = sheet.getRow(rowNumber);
    row.height = 21;

    const approvedUsd = resolveReimbursementApprovedUsd(item);
    const approvedLocal = resolveReimbursementApprovedLocal(item);

    const rowData: Record<string, unknown> = {
      index: index + 1,
      expenseDate: item.expenseDate,
      employeeName: item.employeeName,
      category: item.category,
      merchantName: item.merchantName,
      merchantTaxId: item.merchantTaxId || '—',
      invoiceNumber: item.invoiceNumber || '—',
      concept: item.concept || '—',
      originalCurrency: item.originalCurrency,
      nominalAmount: item.nominalAmount,
      exchangeRate: item.exchangeRate,
      totalUsd: item.totalUsd,
      statusLabel: formatReimbursementStatusLabel(item.status, item.resolutionStatus),
      resolutionLabel: formatReimbursementResolutionLabel(item.status, item.resolutionStatus),
      approvedAmountUsd: approvedUsd,
      approvedAmountLocal: approvedLocal,
      resolutionReason: item.resolutionReason || '—',
      resolvedAt: item.resolvedAt ? item.resolvedAt.split('T')[0] : '—',
      transferDate: item.transferDate ? item.transferDate.split('T')[0] : '—',
      receiptUrl: item.receiptUrl,
      paymentProofUrl: item.paymentProofUrl,
    };

    columns.forEach((col, colIdx) => {
      const cell = row.getCell(colIdx + 1);
      const val = rowData[col.key];

      if (col.key === 'receiptUrl' || col.key === 'paymentProofUrl') {
        writeProofHyperlinkOrLabel(
          cell,
          val,
          col.key === 'paymentProofUrl' ? 'Ver Pago' : 'Ver Comprobante'
        );
      } else {
        if (typeof val === 'number') {
          cell.value = Number.isFinite(val) ? val : 0;
        } else {
          cell.value = sanitizeExcelText(val);
        }
        cell.font = {
          name: 'Calibri',
          size: 9,
          bold:
            (col.key === 'approvedAmountUsd' && (isPartial || approvedUsd > 0)) ||
            (col.key === 'statusLabel' && isRejected),
          color:
            col.key === 'statusLabel' && isRejected
              ? { argb: 'FFB91C1C' }
              : isPartial && col.key === 'approvedAmountUsd'
              ? { argb: COLORS.amberLeakageText }
              : { argb: COLORS.textDark },
        };
      }

      if (col.format) {
        cell.numFmt = col.format;
      }

      cell.alignment = {
        horizontal: col.align,
        vertical: 'middle',
        wrapText: col.key === 'resolutionReason',
      };
      cell.fill = rowFill;
      cell.border = BORDER_THIN;
    });
  });

  // Totals Footer Row
  const startDataRow = headerRowNum + 1;
  const endDataRow = headerRowNum + reimbursements.length;
  const totalRowNum = endDataRow + 1;
  const footerRow = sheet.getRow(totalRowNum);
  footerRow.height = 24;

  columns.forEach((_, idx) => {
    const cell = footerRow.getCell(idx + 1);
    cell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: COLORS.textDark } };
    cell.border = BORDER_TOTAL;
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.accentSoftGreen } };
  });

  footerRow.getCell(1).value = 'TOTALES';
  footerRow.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };

  const requestedUsdColIdx = columns.findIndex((c) => c.key === 'totalUsd') + 1;
  const approvedUsdColIdx = columns.findIndex((c) => c.key === 'approvedAmountUsd') + 1;

  const toColLetter = (n: number) => {
    let s = '';
    while (n > 0) {
      const m = (n - 1) % 26;
      s = String.fromCharCode(65 + m) + s;
      n = Math.floor((n - m) / 26);
    }
    return s;
  };

  if (requestedUsdColIdx > 0) {
    const letter = toColLetter(requestedUsdColIdx);
    const cell = footerRow.getCell(requestedUsdColIdx);
    cell.value = { formula: `SUM(${letter}${startDataRow}:${letter}${endDataRow})` };
    cell.numFmt = '$#,##0.00';
    cell.alignment = { horizontal: 'right', vertical: 'middle' };
  }

  if (approvedUsdColIdx > 0) {
    const letter = toColLetter(approvedUsdColIdx);
    const cell = footerRow.getCell(approvedUsdColIdx);
    cell.value = { formula: `SUM(${letter}${startDataRow}:${letter}${endDataRow})` };
    cell.numFmt = '$#,##0.00';
    cell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: COLORS.accentGreen } };
    cell.alignment = { horizontal: 'right', vertical: 'middle' };
  }
}

/**
 * @name formatUsaTaxStatus
 * @description Translates the internal US tax audit state into an accounting-friendly Spanish label.
 */
function formatUsaTaxStatus(status?: string): string {
  switch (status) {
    case 'FUGA_FISCAL_RECUPERABLE':
      return 'Fuga Recuperable (Tax Cobrado)';
    case 'EXENTO_APLICADO':
      return 'Exento Aplicado (Sin Tax)';
    case 'ESTADO_SIN_SALES_TAX':
      return 'Estado Sin Sales Tax';
    case 'NO_APLICA':
    default:
      return 'No Aplica';
  }
}

/**
 * @name buildUsaTaxBreakdownSheet
 * @description [Business Logic]: Constructs the dedicated "Desglose Taxes USA" sheet
 * for objective sales tax auditing, state jurisdiction breakdown, and tax filing preparation.
 * Activates automatically ONLY when the report contains at least one US transaction.
 */
function buildUsaTaxBreakdownSheet(
  workbook: ExcelJS.Workbook,
  options: GenerateExcelReportOptions
): void {
  const { companyName, filters, expenses } = options;

  const usExpenses = expenses.filter(
    (e) =>
      e.countryCode === 'US' ||
      e.originalCurrency === 'USD' ||
      (e.salesTaxUsd != null && e.salesTaxUsd > 0)
  );

  // 1. Activación Condicional Automática: si no hay gastos en EE. UU., no se crea la pestaña
  if (usExpenses.length === 0) {
    return;
  }

  const sheet = workbook.addWorksheet('Desglose Taxes USA', {
    views: [{ showGridLines: true }],
  });

  // ── Bloque 1: Resumen Ejecutivo USA (Filas 1 a 9) ──
  sheet.mergeCells('B2:N2');
  const titleCell = sheet.getCell('B2');
  titleCell.value = 'RENDY • DESGLOSE Y CONTROL CONTABLE DE SALES TAX (EE. UU.)';
  titleCell.font = { name: 'Calibri', size: 14, bold: true, color: { argb: COLORS.headerBg } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left' };
  sheet.getRow(2).height = 26;

  sheet.mergeCells('B3:N3');
  const subCell = sheet.getCell('B3');
  subCell.value = 'Papel de Trabajo Informativo para Revisión de Impuestos Estatales en EE. UU.';
  subCell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: COLORS.textMuted } };
  sheet.getRow(3).height = 18;

  // Compliance Disclaimer Banner (Row 4)
  appendDisclaimerBannerRow(sheet, 'B', 'N', 4);
  sheet.getRow(5).height = 8;

  const totalGastadoUsd = usExpenses.reduce((sum, e) => sum + e.totalUsd, 0);
  const totalSalesTaxUsd = usExpenses.reduce((sum, e) => sum + (e.salesTaxUsd || 0), 0);

  const conTaxExpenses = usExpenses.filter((e) => Boolean(e.tieneSalesTax) || (e.salesTaxUsd != null && e.salesTaxUsd > 0));
  const conTaxCount = conTaxExpenses.length;
  const conTaxSubtotal = conTaxExpenses.reduce((sum, e) => sum + (e.subtotalUsd ?? e.totalUsd), 0);

  const sinTaxExpenses = usExpenses.filter((e) => !e.tieneSalesTax && (!e.salesTaxUsd || e.salesTaxUsd === 0));
  const sinTaxCount = sinTaxExpenses.length;
  const sinTaxTotal = sinTaxExpenses.reduce((sum, e) => sum + e.totalUsd, 0);

  // Metadatos y KPIs Resumen Ejecutivo
  sheet.getCell('B6').value = 'Empresa:';
  sheet.getCell('B6').font = { name: 'Calibri', size: 9, bold: true };
  sheet.getCell('C6').value = companyName;

  sheet.getCell('E6').value = 'Total Gastado en USA (USD):';
  sheet.getCell('E6').font = { name: 'Calibri', size: 9, bold: true };
  sheet.getCell('F6').value = totalGastadoUsd;
  sheet.getCell('F6').numFmt = '$#,##0.00';
  sheet.getCell('F6').font = { name: 'Calibri', size: 10, bold: true, color: { argb: COLORS.textDark } };

  sheet.getCell('H6').value = 'Comprobantes CON Tax:';
  sheet.getCell('H6').font = { name: 'Calibri', size: 9, bold: true, color: { argb: COLORS.amberLeakageText } };
  sheet.getCell('I6').value = `${conTaxCount} recibo(s)`;
  sheet.getCell('I6').font = { name: 'Calibri', size: 9 };
  sheet.getCell('J6').value = conTaxSubtotal;
  sheet.getCell('J6').numFmt = '$#,##0.00';
  sheet.getCell('J6').font = { name: 'Calibri', size: 10, bold: true, color: { argb: COLORS.amberLeakageText } };

  sheet.getCell('B7').value = 'Período:';
  sheet.getCell('B7').font = { name: 'Calibri', size: 9, bold: true };
  sheet.getCell('C7').value = filters.dateFrom && filters.dateTo ? `${filters.dateFrom} al ${filters.dateTo}` : 'Histórico Completo';

  sheet.getCell('E7').value = 'Total Sales Tax Pagado (USD):';
  sheet.getCell('E7').font = { name: 'Calibri', size: 9, bold: true, color: { argb: COLORS.amberLeakageText } };
  sheet.getCell('F7').value = totalSalesTaxUsd;
  sheet.getCell('F7').numFmt = '$#,##0.00';
  sheet.getCell('F7').font = { name: 'Calibri', size: 10, bold: true, color: { argb: COLORS.amberLeakageText } };

  sheet.getCell('H7').value = 'Comprobantes SIN Tax:';
  sheet.getCell('H7').font = { name: 'Calibri', size: 9, bold: true, color: { argb: COLORS.accentGreen } };
  sheet.getCell('I7').value = `${sinTaxCount} recibo(s)`;
  sheet.getCell('I7').font = { name: 'Calibri', size: 9 };
  sheet.getCell('J7').value = sinTaxTotal;
  sheet.getCell('J7').numFmt = '$#,##0.00';
  sheet.getCell('J7').font = { name: 'Calibri', size: 9, bold: true, color: { argb: COLORS.accentGreen } };

  let currentRow = 9;

  // ── Bloque 2: Resumen Agrupado por Estado ──
  sheet.mergeCells(`B${currentRow}:I${currentRow}`);
  const t1Title = sheet.getCell(`B${currentRow}`);
  t1Title.value = 'TABLA 1 — RESUMEN POR JURISDICCIÓN ESTATAL (EE. UU.)';
  t1Title.font = { name: 'Calibri', size: 11, bold: true, color: { argb: COLORS.headerBg } };
  sheet.getRow(currentRow).height = 22;
  currentRow++;

  const t1Headers = [
    { label: 'Estado (USA)', width: 22, align: 'left' },
    { label: 'Total Recibos', width: 14, align: 'center' },
    { label: 'Recibos CON Tax', width: 16, align: 'center' },
    { label: 'Recibos SIN Tax', width: 16, align: 'center' },
    { label: 'Subtotal (USD)', width: 18, align: 'right' },
    { label: 'Sales Tax Pagado (USD)', width: 22, align: 'right' },
    { label: 'Propina (USD)', width: 16, align: 'right' },
    { label: 'Total Pagado (USD)', width: 18, align: 'right' },
  ];

  sheet.getRow(currentRow).height = 22;
  ['B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'].forEach((colLetter, idx) => {
    const c = sheet.getCell(`${colLetter}${currentRow}`);
    c.value = t1Headers[idx].label;
    c.font = { name: 'Calibri', size: 9, bold: true, color: { argb: COLORS.white } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.summaryHeaderBg } };
    c.border = BORDER_HEADER;
    c.alignment = {
      horizontal: t1Headers[idx].align as ExcelJS.Alignment['horizontal'],
      vertical: 'middle',
    };
  });

  const t1StartDataRow = currentRow + 1;
  currentRow++;

  // Group by State
  const stateMap = new Map<string, {
    totalCount: number;
    taxCount: number;
    noTaxCount: number;
    subtotal: number;
    salesTax: number;
    tip: number;
    total: number;
  }>();

  usExpenses.forEach((e) => {
    const st = (e.stateRegion || 'Sin Estado').trim().toUpperCase();
    const curr = stateMap.get(st) || {
      totalCount: 0,
      taxCount: 0,
      noTaxCount: 0,
      subtotal: 0,
      salesTax: 0,
      tip: 0,
      total: 0,
    };

    curr.totalCount += 1;
    const tax = e.salesTaxUsd || 0;
    const sub = e.subtotalUsd ?? Math.max(0, e.totalUsd - tax - (e.tipUsd || 0));
    const tip = e.tipUsd || 0;

    if (tax > 0 || e.tieneSalesTax) {
      curr.taxCount += 1;
    } else {
      curr.noTaxCount += 1;
    }

    curr.subtotal += sub;
    curr.salesTax += tax;
    curr.tip += tip;
    curr.total += e.totalUsd;

    stateMap.set(st, curr);
  });

  const sortedStates = Array.from(stateMap.entries()).sort((a, b) => b[1].salesTax - a[1].salesTax);

  sortedStates.forEach(([stateCode, data], idx) => {
    sheet.getRow(currentRow).height = 19;
    const isZebra = idx % 2 === 1;
    const fill: ExcelJS.Fill = isZebra
      ? { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.zebraRow } }
      : { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.white } };

    const stateDisplay = US_STATE_NAMES_MAP[stateCode]
      ? `${stateCode} - ${US_STATE_NAMES_MAP[stateCode]}`
      : stateCode;

    const b = sheet.getCell(`B${currentRow}`);
    b.value = stateDisplay;
    b.font = { name: 'Calibri', size: 9, bold: true };
    b.fill = fill;
    b.border = BORDER_THIN;

    const c = sheet.getCell(`C${currentRow}`);
    c.value = data.totalCount;
    c.numFmt = '#,##0';
    c.alignment = { horizontal: 'center' };
    c.fill = fill;
    c.border = BORDER_THIN;

    const d = sheet.getCell(`D${currentRow}`);
    d.value = data.taxCount;
    d.numFmt = '#,##0';
    d.alignment = { horizontal: 'center' };
    d.fill = fill;
    d.border = BORDER_THIN;

    const e = sheet.getCell(`E${currentRow}`);
    e.value = data.noTaxCount;
    e.numFmt = '#,##0';
    e.alignment = { horizontal: 'center' };
    e.fill = fill;
    e.border = BORDER_THIN;

    const f = sheet.getCell(`F${currentRow}`);
    f.value = data.subtotal;
    f.numFmt = '$#,##0.00';
    f.alignment = { horizontal: 'right' };
    f.fill = fill;
    f.border = BORDER_THIN;

    const g = sheet.getCell(`G${currentRow}`);
    g.value = data.salesTax;
    g.numFmt = '$#,##0.00';
    g.alignment = { horizontal: 'right' };
    g.font = {
      name: 'Calibri',
      size: 9,
      bold: data.salesTax > 0,
      color: data.salesTax > 0 ? { argb: COLORS.amberLeakageText } : { argb: COLORS.textDark },
    };
    g.fill = data.salesTax > 0
      ? { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.amberLeakageBg } }
      : fill;
    g.border = BORDER_THIN;

    const h = sheet.getCell(`H${currentRow}`);
    h.value = data.tip;
    h.numFmt = '$#,##0.00';
    h.alignment = { horizontal: 'right' };
    h.fill = fill;
    h.border = BORDER_THIN;

    const i = sheet.getCell(`I${currentRow}`);
    i.value = data.total;
    i.numFmt = '$#,##0.00';
    i.alignment = { horizontal: 'right' };
    i.font = { name: 'Calibri', size: 9, bold: true };
    i.fill = fill;
    i.border = BORDER_THIN;

    currentRow++;
  });

  // Totales de la Tabla 1 por Estado
  const t1EndDataRow = currentRow - 1;
  sheet.getRow(currentRow).height = 22;
  sheet.getCell(`B${currentRow}`).value = 'TOTALES POR ESTADO';
  sheet.getCell(`B${currentRow}`).font = { name: 'Calibri', size: 9, bold: true };
  sheet.getCell(`B${currentRow}`).border = BORDER_TOTAL;
  sheet.getCell(`B${currentRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.accentSoftGreen } };

  ['C', 'D', 'E', 'F', 'G', 'H', 'I'].forEach((colLetter) => {
    const c = sheet.getCell(`${colLetter}${currentRow}`);
    c.value = { formula: `SUM(${colLetter}${t1StartDataRow}:${colLetter}${t1EndDataRow})` };
    c.numFmt = ['C', 'D', 'E'].includes(colLetter) ? '#,##0' : '$#,##0.00';
    c.font = { name: 'Calibri', size: 9, bold: true, color: { argb: COLORS.textDark } };
    c.alignment = { horizontal: ['C', 'D', 'E'].includes(colLetter) ? 'center' : 'right', vertical: 'middle' };
    c.border = BORDER_TOTAL;
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.accentSoftGreen } };
  });

  currentRow += 3;

  // ── Bloque 3: Sábana Detallada con Filtros Nativos y Totales Dinámicos ──
  sheet.mergeCells(`B${currentRow}:N${currentRow}`);
  const t3Title = sheet.getCell(`B${currentRow}`);
  t3Title.value = 'TABLA 2 — SÁBANA DETALLADA DE GASTOS EN EE. UU. (FILTROS Y TOTALES DINÁMICOS)';
  t3Title.font = { name: 'Calibri', size: 11, bold: true, color: { argb: COLORS.headerBg } };
  sheet.getRow(currentRow).height = 22;
  currentRow++;

  const t3Headers = [
    { label: 'Fecha', col: 'B', width: 13, align: 'center' },
    { label: 'Estado (USA)', col: 'C', width: 14, align: 'center' },
    { label: 'Ciudad / ZIP', col: 'D', width: 20, align: 'left' },
    { label: 'Empleado', col: 'E', width: 22, align: 'left' },
    { label: 'Proyecto', col: 'F', width: 22, align: 'left' },
    { label: 'Comercio', col: 'G', width: 26, align: 'left' },
    { label: 'Categoría', col: 'H', width: 18, align: 'left' },
    { label: '¿Incluye Tax?', col: 'I', width: 16, align: 'center' },
    { label: 'Subtotal (USD)', col: 'J', width: 16, align: 'right', format: '$#,##0.00' },
    { label: 'Sales Tax (USD)', col: 'K', width: 16, align: 'right', format: '$#,##0.00' },
    { label: 'Propina / Tip (USD)', col: 'L', width: 16, align: 'right', format: '$#,##0.00' },
    { label: 'Total (USD)', col: 'M', width: 16, align: 'right', format: '$#,##0.00' },
    { label: 'Comprobante', col: 'N', width: 18, align: 'center' },
  ];

  const t3HeaderRow = currentRow;
  sheet.getRow(currentRow).height = 24;
  t3Headers.forEach((h) => {
    const c = sheet.getCell(`${h.col}${currentRow}`);
    c.value = h.label;
    c.font = { name: 'Calibri', size: 9, bold: true, color: { argb: COLORS.white } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.headerBg } };
    c.border = BORDER_HEADER;
    c.alignment = { horizontal: h.align as ExcelJS.Alignment['horizontal'], vertical: 'middle' };
  });

  const t3StartDataRow = currentRow + 1;
  currentRow++;

  usExpenses.forEach((item, idx) => {
    sheet.getRow(currentRow).height = 20;
    const isZebra = idx % 2 === 1;
    const hasTax = (item.salesTaxUsd != null && item.salesTaxUsd > 0) || Boolean(item.tieneSalesTax);
    const taxValue = item.salesTaxUsd || 0;
    const tipValue = item.tipUsd || 0;
    const subtotalValue = item.subtotalUsd ?? Math.max(0, item.totalUsd - taxValue - tipValue);

    const fill: ExcelJS.Fill = isZebra
      ? { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.zebraRow } }
      : { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.white } };

    const ciudadZip = [item.city, item.zipCode ? `ZIP ${item.zipCode}` : null]
      .filter(Boolean)
      .join(' / ') || '—';

    const cellVals: [string, string | number | null | undefined, string?, boolean?, boolean?][] = [
      ['B', item.expenseDate],
      ['C', item.stateRegion || '—'],
      ['D', ciudadZip],
      ['E', item.employeeName],
      ['F', item.projectName || '—'],
      ['G', item.merchantName],
      ['H', item.category],
      ['I', hasTax ? 'CON TAX' : 'SIN TAX'],
      ['J', subtotalValue, '$#,##0.00'],
      ['K', taxValue, '$#,##0.00', false, taxValue > 0],
      ['L', tipValue, '$#,##0.00'],
      ['M', item.totalUsd, '$#,##0.00'],
      ['N', item.receiptUrl, undefined, true],
    ];

    cellVals.forEach(([colLetter, val, fmt, isLink, isTaxHighlight]) => {
      const c = sheet.getCell(`${colLetter}${currentRow}`);
      if (isLink) {
        writeProofHyperlinkOrLabel(c, val, 'Ver Comprobante');
      } else {
        c.value =
          typeof val === 'number'
            ? Number.isFinite(val)
              ? val
              : 0
            : sanitizeExcelText(val);
        c.font = {
          name: 'Calibri',
          size: 9,
          bold: isTaxHighlight || (colLetter === 'I' && hasTax),
          color: isTaxHighlight
            ? { argb: COLORS.amberLeakageText }
            : colLetter === 'I' && hasTax
            ? { argb: COLORS.amberLeakageText }
            : { argb: COLORS.textDark },
        };
      }
      if (fmt) c.numFmt = fmt;
      const colDef = t3Headers.find((h) => h.col === colLetter);
      c.alignment = { horizontal: colDef?.align as ExcelJS.Alignment['horizontal'], vertical: 'middle' };
      c.fill = isTaxHighlight
        ? { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.amberLeakageBg } }
        : fill;
      c.border = BORDER_THIN;
    });

    currentRow++;
  });

  const t3EndDataRow = currentRow - 1;

  // AutoFilter nativo sobre la sábana detallada (rango válido cabecera + filas de datos)
  sheet.autoFilter = {
    from: { row: t3HeaderRow, column: 2 },
    to: { row: t3EndDataRow, column: 14 },
  };

  // Totales Dinámicos con SUBTOTAL(9, ...) para responder al filtro activo del usuario
  sheet.getRow(currentRow).height = 24;

  t3Headers.forEach((h) => {
    const c = sheet.getCell(`${h.col}${currentRow}`);
    c.font = { name: 'Calibri', size: 9, bold: true, color: { argb: COLORS.textDark } };
    c.border = BORDER_TOTAL;
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.accentSoftGreen } };
  });

  sheet.getCell(`B${currentRow}`).value = 'TOTALES DINÁMICOS';
  sheet.getCell(`B${currentRow}`).alignment = { horizontal: 'center', vertical: 'middle' };

  sheet.getCell(`C${currentRow}`).value = 'SUBTOTAL (Filtro)';
  sheet.getCell(`C${currentRow}`).alignment = { horizontal: 'center', vertical: 'middle' };
  sheet.getCell(`C${currentRow}`).font = { name: 'Calibri', size: 8, italic: true, color: { argb: COLORS.textMuted } };

  // Subtotal USD
  const totSub = sheet.getCell(`J${currentRow}`);
  totSub.value = { formula: `SUBTOTAL(9,J${t3StartDataRow}:J${t3EndDataRow})` };
  totSub.numFmt = '$#,##0.00';
  totSub.alignment = { horizontal: 'right', vertical: 'middle' };

  // Sales Tax USD
  const totTax = sheet.getCell(`K${currentRow}`);
  totTax.value = { formula: `SUBTOTAL(9,K${t3StartDataRow}:K${t3EndDataRow})` };
  totTax.numFmt = '$#,##0.00';
  totTax.font = { name: 'Calibri', size: 9, bold: true, color: { argb: COLORS.amberLeakageText } };
  totTax.alignment = { horizontal: 'right', vertical: 'middle' };

  // Tip USD
  const totTip = sheet.getCell(`L${currentRow}`);
  totTip.value = { formula: `SUBTOTAL(9,L${t3StartDataRow}:L${t3EndDataRow})` };
  totTip.numFmt = '$#,##0.00';
  totTip.alignment = { horizontal: 'right', vertical: 'middle' };

  // Total USD
  const totUsd = sheet.getCell(`M${currentRow}`);
  totUsd.value = { formula: `SUBTOTAL(9,M${t3StartDataRow}:M${t3EndDataRow})` };
  totUsd.numFmt = '$#,##0.00';
  totUsd.font = { name: 'Calibri', size: 9, bold: true, color: { argb: COLORS.accentGreen } };
  totUsd.alignment = { horizontal: 'right', vertical: 'middle' };

  // Adjust column widths for Sheet "Desglose Taxes USA"
  sheet.getColumn('A').width = 4;
  sheet.getColumn('B').width = 14;
  sheet.getColumn('C').width = 15;
  sheet.getColumn('D').width = 22;
  sheet.getColumn('E').width = 22;
  sheet.getColumn('F').width = 22;
  sheet.getColumn('G').width = 26;
  sheet.getColumn('H').width = 18;
  sheet.getColumn('I').width = 16;
  sheet.getColumn('J').width = 18;
  sheet.getColumn('K').width = 18;
  sheet.getColumn('L').width = 18;
  sheet.getColumn('M').width = 18;
  sheet.getColumn('N').width = 18;
}
