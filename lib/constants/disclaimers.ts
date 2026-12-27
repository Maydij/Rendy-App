/**
 * @file disclaimers.ts
 * @description [Compliance Copy]: Centralized regulatory and accounting disclaimers
 * reminding users that exported reports are informational tools requiring review by
 * a certified accountant before tax filing.
 */

export const FISCAL_REPORT_DISCLAIMER = {
  title: 'Aviso Importante: Reporte sin Validez Fiscal (Uso Informativo)',
  body: 'Este reporte no posee validez fiscal por sí mismo y no sustituye declaraciones oficiales ni libros contables legales. La información y cálculos exportados son exclusivamente para uso informativo y de revisión interna, por lo que deben ser revisados y analizados por un contador público autorizado antes de utilizarse para fines de declaración de impuestos.',
  shortSummary:
    'Uso informativo y de revisión sin validez fiscal: este reporte debe ser revisado y analizado por un contador antes de utilizarse en declaraciones de impuestos.',
} as const;
