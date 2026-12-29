/**
 * @name ReembolsosService
 * @description [Business Logic]: Service managing corporate reimbursement tracking,
 * server-side filtering, pagination, aggregated financial KPIs, and status mutation for
 * personal out-of-pocket expenses submitted by company employees via WhatsApp OCR.
 */

import { supabaseServer } from '@/lib/supabase-server';
import { getExchangeRates, convertAmount, normalizeMoneda } from '@/lib/currency';
import {
  resolveEffectiveApprovedUsd,
  type EmpleadoOption,
  type EstadoReembolso,
  type EstadoResolucionReembolso,
  type FiltrosReembolso,
  type ReembolsoCategoryBreakdown,
  type ReembolsoCurrencyBreakdown,
  type ReembolsoItem,
  type ReembolsoUsuario,
  type ReembolsosKpisResponse,
  type ReembolsosPaginadosResponse,
} from '@/lib/types/reembolsos';

export {
  resolveEffectiveApprovedUsd,
  type EmpleadoOption,
  type EstadoReembolso,
  type EstadoResolucionReembolso,
  type FiltrosReembolso,
  type ReembolsoCategoryBreakdown,
  type ReembolsoCurrencyBreakdown,
  type ReembolsoItem,
  type ReembolsoUsuario,
  type ReembolsosKpisResponse,
  type ReembolsosPaginadosResponse,
};

function isMissingResolutionColumnsError(err: { code?: string | null; message?: string | null } | null): boolean {
  if (!err) return false;
  const code = err.code ?? '';
  const msg = err.message ?? '';
  return (
    code === 'PGRST204' ||
    code === '42703' ||
    msg.includes('estado_resolucion') ||
    msg.includes('monto_aprobado_usd') ||
    msg.includes('motivo_resolucion') ||
    msg.includes('schema cache')
  );
}

/* ─────────────────────────────────────────────────────────────
 * Query Methods
 * ───────────────────────────────────────────────────────────── */

const REEMBOLSO_RESOLUTION_SELECT = `
      estado_resolucion,
      monto_aprobado_usd,
      monto_aprobado_original,
      motivo_resolucion,
      resuelto_por,
      resuelto_en,
`;

const REEMBOLSO_BASE_COLUMNS = `
      id,
      usuario_id,
      comercio,
      rif_comercio,
      numero_factura,
      monto,
      moneda,
      monto_usd,
      monto_ves,
      tasa_cambio,
      origen_tasa,
      base_imponible_ves,
      iva_ves,
      exento_ves,
      igtf_ves,
      fecha_gasto,
      categoria,
      concepto,
      estado,
      comentario_rechazo,
      url_comprobante,
      url_comprobante_pago,
      fecha_transferencia,
      transferido_por,
      datos_ocr,
      requiere_revision_fiscal,
      creado_en,
      pais_gasto,
      estado_region,
      ciudad,
      codigo_postal,
      tiene_sales_tax,
      subtotal_usd,
      sales_tax_usd,
      propina_usd,
      usuarios!usuario_id (
        id,
        nombre,
        email,
        telefono_whatsapp
      )
`;

/**
 * @name obtenerReembolsosPaginados
 * @description [Business Logic]: Retrieves a paginated list of personal reimbursement expenses
 * for the given organization, filtered by employee, status, date range, and merchant search term.
 */
export async function obtenerReembolsosPaginados(
  empresaId: string,
  filtros: FiltrosReembolso = {}
): Promise<ReembolsosPaginadosResponse> {
  const page = Math.max(1, filtros.page || 1);
  const pageSize = Math.max(1, Math.min(100, filtros.pageSize || 15));
  const offset = (page - 1) * pageSize;

  const buildPaginatedQuery = (selectClause: string) => {
    let query = supabaseServer
      .from('gastos')
      .select(selectClause, { count: 'exact' })
      .eq('empresa_id', empresaId)
      .eq('es_reembolso', true);

    if (filtros.empleadoId && filtros.empleadoId !== 'TODOS') {
      query = query.eq('usuario_id', filtros.empleadoId);
    }

    if (filtros.estado && filtros.estado !== 'TODOS') {
      query = query.eq('estado', filtros.estado);
    }

    if (filtros.moneda && filtros.moneda !== 'TODOS') {
      const curUpper = filtros.moneda.toUpperCase();
      if (curUpper === 'VES') {
        query = query.in('moneda', ['VES', 'BS', 'Bs', 'Bs.', 'bs', 'VED', 'BOLIVARES']);
      } else if (curUpper === 'USD') {
        query = query.in('moneda', ['USD', 'usd', '$', 'US$']);
      } else if (curUpper === 'MXN') {
        query = query.in('moneda', ['MXN', 'mxn', 'MX$']);
      } else if (curUpper === 'EUR') {
        query = query.in('moneda', ['EUR', 'eur', '€']);
      } else {
        query = query.eq('moneda', curUpper);
      }
    }

    if (filtros.fechaDesde) {
      query = query.gte('fecha_gasto', filtros.fechaDesde);
    }

    if (filtros.fechaHasta) {
      query = query.lte('fecha_gasto', filtros.fechaHasta);
    }

    if (filtros.busqueda && filtros.busqueda.trim()) {
      const term = filtros.busqueda.trim();
      query = query.or(
        `comercio.ilike.%${term}%,numero_factura.ilike.%${term}%,rif_comercio.ilike.%${term}%`
      );
    }

    return query
      .order('fecha_gasto', { ascending: false })
      .order('creado_en', { ascending: false })
      .range(offset, offset + pageSize - 1);
  };

  // Parallel fetch: data and live exchange rates for accurate USD parity
  let [queryResult, rates] = await Promise.all([
    buildPaginatedQuery(`${REEMBOLSO_RESOLUTION_SELECT}${REEMBOLSO_BASE_COLUMNS}`),
    getExchangeRates(),
  ]);

  if (queryResult.error && isMissingResolutionColumnsError(queryResult.error)) {
    queryResult = await buildPaginatedQuery(REEMBOLSO_BASE_COLUMNS);
  }

  const { data, count, error } = queryResult;

  if (error) {
    console.error('❌ [ReembolsosService] Error fetching reembolsos:', error);
    return {
      reembolsos: [],
      totalCount: 0,
      totalPages: 0,
      currentPage: page,
      pageSize,
    };
  }

  type RawJoinRow = {
    id: string;
    usuario_id: string | null;
    comercio: string | null;
    rif_comercio: string | null;
    numero_factura: string | null;
    monto: number | null;
    moneda: string | null;
    monto_usd: number | null;
    monto_ves: number | null;
    tasa_cambio: number | null;
    origen_tasa: string | null;
    base_imponible_ves: number | null;
    iva_ves: number | null;
    exento_ves: number | null;
    igtf_ves: number | null;
    fecha_gasto: string | null;
    categoria: string | null;
    concepto: string | null;
    estado: string;
    comentario_rechazo: string | null;
    estado_resolucion?: string | null;
    monto_aprobado_usd?: number | null;
    monto_aprobado_original?: number | null;
    motivo_resolucion?: string | null;
    resuelto_por?: string | null;
    resuelto_en?: string | null;
    url_comprobante: string | null;
    url_comprobante_pago: string | null;
    fecha_transferencia: string | null;
    transferido_por: string | null;
    datos_ocr: Record<string, unknown> | null;
    requiere_revision_fiscal: boolean | null;
    creado_en: string | null;
    pais_gasto: string | null;
    estado_region: string | null;
    ciudad: string | null;
    codigo_postal: string | null;
    tiene_sales_tax: boolean | null;
    subtotal_usd: number | null;
    sales_tax_usd: number | null;
    propina_usd: number | null;
    nombre_impuesto_local?: string | null;
    tasa_impuesto_aplicada?: number | null;
    impuesto_local_monto?: number | null;
    subtotal_local?: number | null;
    folio_fiscal_uuid?: string | null;
    tiene_validez_fiscal?: boolean | null;
    tipo_documento?: string | null;
    usuarios: {
      id: string;
      nombre: string;
      email: string | null;
      telefono_whatsapp: string;
    } | null;
  };

  const rows = (data as unknown as RawJoinRow[]) || [];

  const reembolsos: ReembolsoItem[] = rows.map((r) => {
    const rawMoneda = (r.moneda || (r.datos_ocr as Record<string, unknown>)?.moneda || 'VES').toString();
    const normalizedMoneda = normalizeMoneda(rawMoneda);
    const nominalAmount = Number(
      r.monto ??
      (r.datos_ocr as Record<string, unknown>)?.total ??
      (r.datos_ocr as Record<string, unknown>)?.monto_total ??
      0
    );

    // Resolve exchange rate against USD
    const effectiveTasa =
      r.tasa_cambio && Number(r.tasa_cambio) > 0
        ? Number(r.tasa_cambio)
        : Number(rates[normalizedMoneda] || (normalizedMoneda === 'USD' ? 1 : rates['VES']));

    // Compute USD parity strictly
    let computedMontoUsd: number;
    if (r.monto_usd && Number(r.monto_usd) > 0) {
      computedMontoUsd = Number(r.monto_usd);
    } else if (normalizedMoneda === 'USD') {
      computedMontoUsd = nominalAmount;
    } else if (effectiveTasa > 0) {
      computedMontoUsd = Number((nominalAmount / effectiveTasa).toFixed(2));
    } else {
      computedMontoUsd = Number(convertAmount(nominalAmount, normalizedMoneda, 'USD', rates).toFixed(2));
    }

    // Determine VES amount: only applicable to Venezuelan Bolivars (VES).
    // Omit VES comparison for international currencies (MXN, COP, EUR, USD).
    const computedMontoVes =
      normalizedMoneda === 'VES'
        ? Number(r.monto_ves && Number(r.monto_ves) > 0 ? r.monto_ves : nominalAmount)
        : 0;

    return {
      id: r.id,
      fecha_gasto: r.fecha_gasto || (r.creado_en ? r.creado_en.split('T')[0] : '—'),
      creado_en: r.creado_en || undefined,
      comercio: r.comercio || '—',
      rif_comercio: r.rif_comercio || null,
      numero_factura: r.numero_factura || null,
      categoria: r.categoria || 'Otros',
      concepto: r.concepto || null,
      monto: nominalAmount,
      moneda: normalizedMoneda,
      monto_usd: computedMontoUsd,
      monto_ves: computedMontoVes,
      tasa_cambio: effectiveTasa,
      origen_tasa: r.origen_tasa || null,
      base_imponible_ves: r.base_imponible_ves != null ? Number(r.base_imponible_ves) : null,
      iva_ves: r.iva_ves != null ? Number(r.iva_ves) : null,
      exento_ves: r.exento_ves != null ? Number(r.exento_ves) : null,
      igtf_ves: r.igtf_ves != null ? Number(r.igtf_ves) : null,
      estado: r.estado,
      comentario_rechazo: r.comentario_rechazo || null,
      estado_resolucion:
        (r.estado_resolucion as EstadoResolucionReembolso | null | undefined) ?? null,
      monto_aprobado_usd:
        r.monto_aprobado_usd != null ? Number(r.monto_aprobado_usd) : null,
      monto_aprobado_original:
        r.monto_aprobado_original != null ? Number(r.monto_aprobado_original) : null,
      motivo_resolucion: r.motivo_resolucion || r.comentario_rechazo || null,
      resuelto_por: r.resuelto_por || null,
      resuelto_en: r.resuelto_en || null,
      url_comprobante: r.url_comprobante || null,
      url_comprobante_pago: r.url_comprobante_pago || null,
      fecha_transferencia: r.fecha_transferencia || null,
      transferido_por: r.transferido_por || null,
      datos_ocr: r.datos_ocr || null,
      requiere_revision_fiscal: Boolean(r.requiere_revision_fiscal),
      pais_gasto: r.pais_gasto || null,
      estado_region: r.estado_region || null,
      ciudad: r.ciudad || null,
      codigo_postal: r.codigo_postal || null,
      tiene_sales_tax: r.tiene_sales_tax != null ? Boolean(r.tiene_sales_tax) : null,
      subtotal_usd: r.subtotal_usd != null ? Number(r.subtotal_usd) : null,
      sales_tax_usd: r.sales_tax_usd != null ? Number(r.sales_tax_usd) : null,
      propina_usd: r.propina_usd != null ? Number(r.propina_usd) : null,
      nombre_impuesto_local:
        r.nombre_impuesto_local ||
        ((r.datos_ocr as Record<string, unknown>)?.nombre_impuesto_local as string | null) ||
        null,
      tasa_impuesto_aplicada:
        r.tasa_impuesto_aplicada != null
          ? Number(r.tasa_impuesto_aplicada)
          : (r.datos_ocr as Record<string, unknown>)?.tasa_impuesto_aplicada != null
          ? Number((r.datos_ocr as Record<string, unknown>).tasa_impuesto_aplicada)
          : null,
      impuesto_local_monto:
        r.impuesto_local_monto != null
          ? Number(r.impuesto_local_monto)
          : (r.datos_ocr as Record<string, unknown>)?.impuesto_local_monto != null
          ? Number((r.datos_ocr as Record<string, unknown>).impuesto_local_monto)
          : null,
      subtotal_local:
        r.subtotal_local != null
          ? Number(r.subtotal_local)
          : (r.datos_ocr as Record<string, unknown>)?.subtotal_local != null
          ? Number((r.datos_ocr as Record<string, unknown>).subtotal_local)
          : null,
      folio_fiscal_uuid:
        r.folio_fiscal_uuid ||
        ((r.datos_ocr as Record<string, unknown>)?.folio_fiscal_uuid as string | null) ||
        null,
      tiene_validez_fiscal:
        r.tiene_validez_fiscal != null
          ? Boolean(r.tiene_validez_fiscal)
          : (r.datos_ocr as Record<string, unknown>)?.tiene_validez_fiscal != null
          ? Boolean((r.datos_ocr as Record<string, unknown>).tiene_validez_fiscal)
          : true,
      tipo_documento:
        r.tipo_documento ||
        ((r.datos_ocr as Record<string, unknown>)?.tipo_documento as string | null) ||
        'FACTURA_FISCAL',
      usuario: {
        id: r.usuarios?.id || r.usuario_id || 'unknown',
        nombre: r.usuarios?.nombre || 'Usuario Desconocido',
        email: r.usuarios?.email || null,
        telefono_whatsapp: r.usuarios?.telefono_whatsapp || '—',
      },
    };
  });

  const totalCount = count || 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  return {
    reembolsos,
    totalCount,
    totalPages,
    currentPage: page,
    pageSize,
  };
}

/**
 * @name obtenerKpisReembolsos
 * @description [Business Logic]: Calculates aggregated financial metrics for employee
 * personal refunds (total count, pending settlement amount, processed ready to pay, and transferred),
 * optionally scoped to a single employee when logged in as a collaborator.
 */
export async function obtenerKpisReembolsos(
  empresaId: string,
  empleadoId?: string
): Promise<ReembolsosKpisResponse> {
  const buildKpiQuery = (selectFields: string) => {
    let query = supabaseServer
      .from('gastos')
      .select(selectFields)
      .eq('empresa_id', empresaId)
      .eq('es_reembolso', true);

    if (empleadoId && empleadoId !== 'TODOS') {
      query = query.eq('usuario_id', empleadoId);
    }
    return query;
  };

  let [dataResult, rates] = await Promise.all([
    buildKpiQuery(
      'id, estado, estado_resolucion, monto_aprobado_usd, monto, moneda, monto_usd, monto_ves, categoria, tasa_cambio, datos_ocr'
    ),
    getExchangeRates(),
  ]);

  if (dataResult.error && isMissingResolutionColumnsError(dataResult.error)) {
    dataResult = await buildKpiQuery(
      'id, estado, monto, moneda, monto_usd, monto_ves, categoria, tasa_cambio, datos_ocr'
    );
  }

  type RawKpiRow = {
    id: string;
    estado: string;
    estado_resolucion?: string | null;
    monto_aprobado_usd?: number | null;
    monto: number | null;
    moneda: string | null;
    monto_usd: number | null;
    monto_ves: number | null;
    categoria: string | null;
    tasa_cambio: number | null;
    datos_ocr: Record<string, unknown> | null;
  };

  const data = (dataResult.data as unknown as RawKpiRow[] | null) ?? null;
  const error = dataResult.error;
  const bcvRate = Number(rates['VES'] || 0);

  if (error) {
    console.error('❌ [ReembolsosService] Error computing KPIs:', error);
    return {
      totalCount: 0,
      totalMontoUsd: 0,
      pendientesCount: 0,
      pendientesMontoUsd: 0,
      procesadosCount: 0,
      procesadosMontoUsd: 0,
      transferidosCount: 0,
      transferidosMontoUsd: 0,
      rechazadosCount: 0,
      rechazadosMontoUsd: 0,
      bcvRate,
      currencyBreakdown: [],
      categoryBreakdown: [],
    };
  }

  let totalMontoUsd = 0;
  let pendientesCount = 0;
  let pendientesMontoUsd = 0;
  let procesadosCount = 0;
  let procesadosMontoUsd = 0;
  let transferidosCount = 0;
  let transferidosMontoUsd = 0;
  let rechazadosCount = 0;
  let rechazadosMontoUsd = 0;

  const currencyAgg: Record<string, { nominalTotal: number; usdTotal: number; count: number }> = {};
  const categoryAgg: Record<string, { usdTotal: number; count: number }> = {};

  for (const item of data || []) {
    const rawMoneda = (item.moneda || (item.datos_ocr as Record<string, unknown>)?.moneda || 'VES').toString();
    const normalizedMoneda = normalizeMoneda(rawMoneda);
    const nominalAmount = Number(
      item.monto ??
      (item.datos_ocr as Record<string, unknown>)?.total ??
      (item.datos_ocr as Record<string, unknown>)?.monto_total ??
      0
    );

    const effectiveTasa =
      item.tasa_cambio && Number(item.tasa_cambio) > 0
        ? Number(item.tasa_cambio)
        : Number(rates[normalizedMoneda] || (normalizedMoneda === 'USD' ? 1 : rates['VES']));

    let usd: number;
    if (item.monto_usd && Number(item.monto_usd) > 0) {
      usd = Number(item.monto_usd);
    } else if (normalizedMoneda === 'USD') {
      usd = nominalAmount;
    } else if (effectiveTasa > 0) {
      usd = Number((nominalAmount / effectiveTasa).toFixed(2));
    } else {
      usd = Number(convertAmount(nominalAmount, normalizedMoneda, 'USD', rates).toFixed(2));
    }

    totalMontoUsd += usd;

    const nominalForCurrency =
      normalizedMoneda === 'VES' && item.monto_ves && Number(item.monto_ves) > 0
        ? Number(item.monto_ves)
        : nominalAmount;

    if (!currencyAgg[normalizedMoneda]) {
      currencyAgg[normalizedMoneda] = { nominalTotal: 0, usdTotal: 0, count: 0 };
    }
    currencyAgg[normalizedMoneda].nominalTotal += nominalForCurrency;
    currencyAgg[normalizedMoneda].usdTotal += usd;
    currencyAgg[normalizedMoneda].count += 1;

    const categoryName = item.categoria || 'Otros';
    if (!categoryAgg[categoryName]) {
      categoryAgg[categoryName] = { usdTotal: 0, count: 0 };
    }
    categoryAgg[categoryName].usdTotal += usd;
    categoryAgg[categoryName].count += 1;

    switch (item.estado) {
      case 'PENDIENTE':
      case 'REQUIERE_APROBACION_ESPECIAL':
      case 'REVISION_DUPLICADO':
        pendientesCount++;
        pendientesMontoUsd += usd;
        break;
      case 'PROCESADO':
      case 'APROBADO':
        procesadosCount++;
        procesadosMontoUsd += resolveEffectiveApprovedUsd({
          estado: item.estado,
          estado_resolucion: item.estado_resolucion ?? null,
          monto_usd: usd,
          monto_aprobado_usd:
            item.monto_aprobado_usd != null ? Number(item.monto_aprobado_usd) : null,
        });
        break;
      case 'TRANSFERIDO':
        transferidosCount++;
        transferidosMontoUsd += resolveEffectiveApprovedUsd({
          estado: item.estado,
          estado_resolucion: item.estado_resolucion ?? null,
          monto_usd: usd,
          monto_aprobado_usd:
            item.monto_aprobado_usd != null ? Number(item.monto_aprobado_usd) : null,
        });
        break;
      case 'RECHAZADO':
        rechazadosCount++;
        rechazadosMontoUsd += usd;
        break;
      default:
        pendientesCount++;
        pendientesMontoUsd += usd;
        break;
    }
  }

  const currencyBreakdown: ReembolsoCurrencyBreakdown[] = Object.entries(currencyAgg)
    .map(([currency, agg]) => ({
      currency,
      nominalTotal: Number(agg.nominalTotal.toFixed(2)),
      usdTotal: Number(agg.usdTotal.toFixed(2)),
      percent: totalMontoUsd > 0 ? Math.round((agg.usdTotal / totalMontoUsd) * 100) : 0,
      count: agg.count,
    }))
    .sort((a, b) => b.usdTotal - a.usdTotal);

  const categoryBreakdown: ReembolsoCategoryBreakdown[] = Object.entries(categoryAgg)
    .map(([category, agg]) => ({
      category,
      usdTotal: Number(agg.usdTotal.toFixed(2)),
      percent: totalMontoUsd > 0 ? Math.round((agg.usdTotal / totalMontoUsd) * 100) : 0,
      count: agg.count,
    }))
    .sort((a, b) => b.usdTotal - a.usdTotal);

  return {
    totalCount: (data || []).length,
    totalMontoUsd: Number(totalMontoUsd.toFixed(2)),
    pendientesCount,
    pendientesMontoUsd: Number(pendientesMontoUsd.toFixed(2)),
    procesadosCount,
    procesadosMontoUsd: Number(procesadosMontoUsd.toFixed(2)),
    transferidosCount,
    transferidosMontoUsd: Number(transferidosMontoUsd.toFixed(2)),
    rechazadosCount,
    rechazadosMontoUsd: Number(rechazadosMontoUsd.toFixed(2)),
    bcvRate,
    currencyBreakdown,
    categoryBreakdown,
  };
}

/**
 * @name obtenerEmpleadosEmpresa
 * @description [Business Logic]: Retrieves the list of active employees belonging to the company
 * for population of the filter dropdown selector.
 */
export async function obtenerEmpleadosEmpresa(
  empresaId: string
): Promise<EmpleadoOption[]> {
  const { data, error } = await supabaseServer
    .from('usuarios')
    .select('id, nombre, email')
    .eq('empresa_id', empresaId)
    .order('nombre', { ascending: true });

  if (error) {
    console.error('❌ [ReembolsosService] Error fetching employees:', error);
    return [];
  }

  return (data || []).map((u) => ({
    id: u.id,
    nombre: u.nombre,
    email: u.email,
  }));
}

