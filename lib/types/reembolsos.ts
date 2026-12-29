/**
 * @name ReembolsosDomainTypes
 * @description [Domain Model & Pure Helpers]: Client-safe TypeScript contracts and pure
 * payout calculation helpers shared across server services and browser components.
 */

export type EstadoReembolso = 'PENDIENTE' | 'PROCESADO' | 'TRANSFERIDO' | 'RECHAZADO';
export type EstadoResolucionReembolso = 'APROBADO_TOTAL' | 'APROBADO_PARCIAL' | 'RECHAZADO';

export interface FiltrosReembolso {
  empleadoId?: string;
  estado?: EstadoReembolso | 'TODOS';
  moneda?: string;
  fechaDesde?: string;
  fechaHasta?: string;
  busqueda?: string;
  page?: number;
  pageSize?: number;
}

export interface ReembolsoUsuario {
  id: string;
  nombre: string;
  email: string | null;
  telefono_whatsapp: string;
}

export interface ReembolsoItem {
  id: string;
  fecha_gasto: string;
  creado_en?: string;
  comercio: string;
  rif_comercio: string | null;
  numero_factura: string | null;
  categoria: string;
  concepto: string | null;
  monto: number;
  moneda: string;
  monto_usd: number;
  monto_ves: number;
  tasa_cambio: number | null;
  origen_tasa: string | null;
  base_imponible_ves: number | null;
  iva_ves: number | null;
  exento_ves: number | null;
  igtf_ves: number | null;
  estado: EstadoReembolso | string;
  comentario_rechazo: string | null;
  estado_resolucion?: EstadoResolucionReembolso | null;
  monto_aprobado_usd?: number | null;
  monto_aprobado_original?: number | null;
  motivo_resolucion?: string | null;
  resuelto_por?: string | null;
  resuelto_en?: string | null;
  url_comprobante: string | null;
  url_comprobante_pago?: string | null;
  fecha_transferencia?: string | null;
  transferido_por?: string | null;
  datos_ocr: Record<string, unknown> | null;
  requiere_revision_fiscal: boolean;
  usuario: ReembolsoUsuario;

  // ── Multi-Jurisdiction Adaptive E-Receipt Fields ──
  pais_gasto?: string | null;
  estado_region?: string | null;
  ciudad?: string | null;
  codigo_postal?: string | null;
  tiene_sales_tax?: boolean | null;
  subtotal_usd?: number | null;
  sales_tax_usd?: number | null;
  propina_usd?: number | null;
  nombre_impuesto_local?: string | null;
  tasa_impuesto_aplicada?: number | null;
  impuesto_local_monto?: number | null;
  subtotal_local?: number | null;
  folio_fiscal_uuid?: string | null;
  tiene_validez_fiscal?: boolean | null;
  tipo_documento?: string | null;
}

export interface ReembolsosPaginadosResponse {
  reembolsos: ReembolsoItem[];
  totalCount: number;
  totalPages: number;
  currentPage: number;
  pageSize: number;
}

export interface ReembolsoCurrencyBreakdown {
  currency: string;
  nominalTotal: number;
  usdTotal: number;
  percent: number;
  count: number;
}

export interface ReembolsoCategoryBreakdown {
  category: string;
  usdTotal: number;
  percent: number;
  count: number;
}

export interface ReembolsosKpisResponse {
  totalCount: number;
  totalMontoUsd: number;
  pendientesCount: number;
  pendientesMontoUsd: number;
  procesadosCount: number;
  procesadosMontoUsd: number;
  transferidosCount: number;
  transferidosMontoUsd: number;
  rechazadosCount: number;
  rechazadosMontoUsd: number;
  bcvRate: number;
  currencyBreakdown: ReembolsoCurrencyBreakdown[];
  categoryBreakdown: ReembolsoCategoryBreakdown[];
  categoria?: string;
  tasa_cambio?: number | null;
}

export interface EmpleadoOption {
  id: string;
  nombre: string;
  email: string | null;
}

/**
 * @name resolveEffectiveApprovedUsd
 * @description [Business Logic]: Returns the authoritative USD payout amount for a reimbursement:
 * partial approved amount when `APROBADO_PARCIAL`, zero when `RECHAZADO`, and full requested USD otherwise.
 */
export function resolveEffectiveApprovedUsd(item: {
  estado?: string;
  estado_resolucion?: string | null;
  monto_usd: number;
  monto_aprobado_usd?: number | null;
}): number {
  if (item.estado === 'RECHAZADO' || item.estado_resolucion === 'RECHAZADO') {
    return 0;
  }
  if (
    item.estado_resolucion === 'APROBADO_PARCIAL' &&
    item.monto_aprobado_usd != null &&
    Number(item.monto_aprobado_usd) > 0
  ) {
    return Number(Number(item.monto_aprobado_usd).toFixed(2));
  }
  return Number(Number(item.monto_usd || 0).toFixed(2));
}
