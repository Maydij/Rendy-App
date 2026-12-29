/**
 * lib/supabase-server.ts
 * Cliente Supabase con Service Role Key — solo para Server Components y API Routes.
 * NUNCA exponer al cliente.
 */
import { createClient } from '@supabase/supabase-js';

export type Database = {
  empresas: {
    id: string;
    nombre: string;
    moneda: string;
    creado_en: string;
  };
  usuarios: {
    id: string;
    empresa_id: string;
    nombre: string;
    email: string | null;
    telefono_whatsapp: string;
    rol: 'ADMIN' | 'EMPLEADO';
    creado_en: string;
  };
  proyectos: {
    id: string;
    empresa_id: string;
    nombre: string;
    pais: string | null;
    ciudad: string | null;
    monedas: string[];
    presupuesto: number | null;
    moneda_presupuesto: string | null;
    activo: boolean;
    creado_en: string;
    updated_at: string;
  };
  proyecto_usuarios: {
    id: string;
    empresa_id: string;
    proyecto_id: string;
    usuario_id: string;
    created_at: string;
  };
  metodos_pago: {
    id: string;
    empresa_id: string;
    nombre: string;
    icono: string;
    activo: boolean;
    creado_en: string;
    updated_at: string;
  };
  metodo_pago_usuarios: {
    id: string;
    empresa_id: string;
    metodo_pago_id: string;
    usuario_id: string;
    created_at: string;
  };
  solicitudes_viaticos: {
    id: string;
    empresa_id: string;
    usuario_id: string;
    proyecto_id: string | null;
    monto_solicitado: number;
    monto_aprobado: number | null;
    monto_gastado?: number;
    monto_asignado?: number;
    moneda?: string;
    estado: 'PENDIENTE' | 'APROBADO' | 'RECHAZADO';
    motivo_rechazo: string | null;
    url_comprobante_transferencia?: string | null;
    referencia_transferencia?: string | null;
    fecha_transferencia?: string | null;
    transferido_por?: string | null;
    notas_desembolso?: string | null;
    creado_en: string;
  };
  viaticos: {
    id: string;
    empleado_id: string;
    empresa_id: string;
    nombre_proyecto: string;
    proyecto_id: string | null;
    monto_asignado_usd: number;
    estado: 'PENDIENTE_APROBACION' | 'ACTIVO' | 'CERRADO' | 'RECHAZADO';
    fecha_inicio: string;
    fecha_cierre: string | null;
    url_comprobante_transferencia?: string | null;
    referencia_transferencia?: string | null;
    fecha_transferencia?: string | null;
    transferido_por?: string | null;
    notas_desembolso?: string | null;
    creado_en: string;
    actualizado_en: string;
  };
  gastos: {
    id: string;
    empresa_id: string | null;
    usuario_id: string | null;
    proyecto_id: string | null;
    metodo_pago_id: string | null;
    solicitud_id: string | null;
    viatico_id: string | null;
    es_reembolso: boolean;
    categoria: string;
    comercio: string | null;
    monto: number;
    moneda: string | null;
    monto_convertido: number | null;
    fecha_gasto: string;
    url_comprobante: string | null;
    url_comprobante_pago?: string | null;
    fecha_transferencia?: string | null;
    transferido_por?: string | null;
    concepto: string | null;
    estado: 'PENDIENTE' | 'APROBADO' | 'RECHAZADO' | 'REVISION_DUPLICADO' | 'REQUIERE_APROBACION_ESPECIAL' | 'PROCESADO' | 'TRANSFERIDO';
    actualizado_en?: string;
    comentario_rechazo: string | null;
    estado_resolucion?: 'APROBADO_TOTAL' | 'APROBADO_PARCIAL' | 'RECHAZADO' | null;
    monto_aprobado_usd?: number | null;
    monto_aprobado_original?: number | null;
    motivo_resolucion?: string | null;
    resuelto_por?: string | null;
    resuelto_en?: string | null;
    datos_ocr: Record<string, unknown> | null;
    creado_en: string;
    // Anti-Fraud fiscal dedup fields (Sprint 2)
    rif_comercio: string | null;
    numero_factura: string | null;
    monto_total: number | null;
    hash_duplicado: string | null;
    es_duplicado: boolean;
    // Fiscal Tax Breakdown & Dual-Currency (Sprint 2 - Block 1)
    moneda_original: string | null;
    tasa_cambio: number | null;
    origen_tasa: string | null;
    base_imponible_ves: number | null;
    iva_ves: number | null;
    exento_ves: number | null;
    igtf_ves: number | null;
    monto_ves: number | null;
    monto_usd: number | null;
    requiere_revision_fiscal: boolean;
    // Policy Limits & Spending Controls (Sprint 2 - Block 1)
    excede_limite: boolean;
    detalle_exceso: Record<string, unknown> | null;
  };
  intentos_duplicados: {
    id: string;
    empresa_id: string | null;
    empleado_id: string | null;
    telefono_remitente: string;
    rif_comercio: string | null;
    numero_factura: string | null;
    monto_total: number | null;
    hash_duplicado: string;
    gasto_original_id: string | null;
    creado_en: string;
  };
  sesiones_whatsapp: {
    telefono: string;
    empleado_id: string | null;
    estado: string;
    datos_temporales: Record<string, unknown> | null;
    ultima_interaccion: string;
  };
  reportes_generados: {
    id: string;
    empresa_id: string;
    usuario_id: string;
    nombre_reporte: string;
    formato: 'XLSX' | 'PDF';
    filtros_aplicados: Record<string, unknown>;
    total_gastos_incluidos: number;
    monto_total_usd: number;
    monto_total_ves: number;
    url_archivo: string | null;
    creado_en: string;
  };
};

function createServerClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Faltan variables de entorno de Supabase');
  return createClient(url, key);
}

export const supabaseServer = createServerClient();

/**
 * @deprecated Legacy mono-tenant fallback. Do NOT use in multi-tenant code.
 * Always resolve empresaId from session (`session.empresaId`) or user context.
 */
export const EMPRESA_ID = '11111111-1111-1111-1111-111111111111';
