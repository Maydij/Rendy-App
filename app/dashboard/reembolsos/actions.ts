'use server';

/**
 * @name ReembolsosServerActions
 * @description [Business Logic]: Server Actions handling corporate employee reimbursement
 * resolution ('APROBAR_TOTAL', 'APROBAR_PARCIAL' with approved amount and mandatory reason,
 * 'RECHAZAR' with mandatory reason), bank transfer settlement uploads, lifecycle reversions,
 * and automated WhatsApp transactional notifications strictly scoped to `session.empresaId`.
 */

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdminSession } from '@/lib/auth/session-context';
import type { EstadoReembolso } from '@/lib/services/reembolsos.service';
import { enviarNotificacionWhatsAppReembolso } from '@/lib/services/notificacionesReembolso';

export type ModoResolucionReembolso = 'APROBAR_TOTAL' | 'APROBAR_PARCIAL' | 'RECHAZAR';

export interface ActionResult {
  success: boolean;
  error?: string;
  url?: string;
}

const ResolveReembolsoSchema = z
  .object({
    gastoId: z.string().uuid('Identificador de reembolso inválido.'),
    modo: z.enum(['APROBAR_TOTAL', 'APROBAR_PARCIAL', 'RECHAZAR']),
    montoAprobadoUsd: z.number().finite().positive().optional(),
    motivo: z
      .string()
      .trim()
      .max(800, 'El motivo no puede exceder 800 caracteres.')
      .optional(),
  })
  .strict();

function isPendingResolutionMigrationError(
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
    msg.includes('motivo_resolucion') ||
    msg.includes('schema cache')
  );
}

/**
 * @name resolverReembolsoAction
 * @description [Business Logic]: Executes reimbursement approval (full or partial with validated
 * approved payout amount and mandatory audit reason) or rejection with mandatory reason, scoped
 * strictly to the authenticated administrator's organization (`session.empresaId`).
 */
export async function resolverReembolsoAction(rawInput: {
  gastoId: string;
  modo: ModoResolucionReembolso;
  montoAprobadoUsd?: number;
  motivo?: string;
}): Promise<ActionResult> {
  try {
    const session = await requireAdminSession();
    const parsed = ResolveReembolsoSchema.safeParse(rawInput);

    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]?.message || 'Datos de resolución inválidos.';
      return { success: false, error: firstIssue };
    }

    const { gastoId, modo, montoAprobadoUsd, motivo } = parsed.data;
    const motivoTrimmed = (motivo || '').trim();

    // 1. Fetch canonical reimbursement record strictly inside session.empresaId
    const { data: currentGasto, error: fetchErr } = await supabaseServer
      .from('gastos')
      .select(`
        id,
        comercio,
        monto,
        moneda,
        monto_usd,
        monto_ves,
        tasa_cambio,
        usuarios!usuario_id (
          id,
          nombre,
          telefono_whatsapp
        )
      `)
      .eq('id', gastoId)
      .eq('empresa_id', session.empresaId)
      .eq('es_reembolso', true)
      .maybeSingle();

    if (fetchErr || !currentGasto) {
      return {
        success: false,
        error: 'Reembolso no encontrado dentro de tu organización.',
      };
    }

    const requestedUsd = Number(
      Number(currentGasto.monto_usd || currentGasto.monto || 0).toFixed(2)
    );
    const requestedOriginal = Number(
      Number(currentGasto.monto || currentGasto.monto_ves || currentGasto.monto_usd || 0).toFixed(2)
    );
    const moneda = (currentGasto.moneda || 'USD').toUpperCase();
    const tasa = Number(currentGasto.tasa_cambio || 0);
    const nowIso = new Date().toISOString();

    let nextEstado: EstadoReembolso = 'PROCESADO';
    let estadoResolucion: 'APROBADO_TOTAL' | 'APROBADO_PARCIAL' | 'RECHAZADO' = 'APROBADO_TOTAL';
    let approvedUsd = requestedUsd;
    let approvedOriginal = requestedOriginal;
    let motivoFinal: string | null = motivoTrimmed || null;
    let comentarioRechazo: string | null = null;

    if (modo === 'APROBAR_PARCIAL') {
      if (requestedUsd <= 0) {
        return {
          success: false,
          error: 'No se puede aprobar parcialmente un comprobante con monto solicitado $0.00.',
        };
      }

      if (montoAprobadoUsd == null || Number.isNaN(montoAprobadoUsd)) {
        return {
          success: false,
          error: 'Debes ingresar un monto válido mayor a $0.00 para la aprobación parcial.',
        };
      }

      approvedUsd = Number(montoAprobadoUsd.toFixed(2));
      if (approvedUsd <= 0) {
        return {
          success: false,
          error: 'El monto aprobado debe ser mayor a $0.00 USD.',
        };
      }

      if (approvedUsd >= requestedUsd) {
        return {
          success: false,
          error: `Para aprobación parcial, el monto debe ser menor a $${requestedUsd.toFixed(2)} USD. Para aprobar el 100%, usa "Aprobar total".`,
        };
      }

      if (motivoTrimmed.length < 3) {
        return {
          success: false,
          error: 'Debes especificar un motivo obligatorio para la aprobación parcial.',
        };
      }

      estadoResolucion = 'APROBADO_PARCIAL';
      motivoFinal = motivoTrimmed;
      if (moneda === 'USD') {
        approvedOriginal = approvedUsd;
      } else if (tasa > 0) {
        approvedOriginal = Number((approvedUsd * tasa).toFixed(2));
      } else {
        approvedOriginal = Number(((approvedUsd / requestedUsd) * requestedOriginal).toFixed(2));
      }
    } else if (modo === 'RECHAZAR') {
      if (motivoTrimmed.length < 3) {
        return {
          success: false,
          error: 'Debe especificar el motivo del rechazo.',
        };
      }

      nextEstado = 'RECHAZADO';
      estadoResolucion = 'RECHAZADO';
      approvedUsd = 0;
      approvedOriginal = 0;
      motivoFinal = motivoTrimmed;
      comentarioRechazo = motivoTrimmed;
    }

    const updatePayload = {
      estado: nextEstado,
      estado_resolucion: estadoResolucion,
      monto_aprobado_usd: approvedUsd,
      monto_aprobado_original: approvedOriginal,
      motivo_resolucion: motivoFinal,
      comentario_rechazo: comentarioRechazo,
      resuelto_por: session.userId,
      resuelto_en: nowIso,
      actualizado_en: nowIso,
    };

    let { error: updateError } = await supabaseServer
      .from('gastos')
      .update(updatePayload)
      .eq('id', gastoId)
      .eq('empresa_id', session.empresaId)
      .eq('es_reembolso', true);

    if (updateError && isPendingResolutionMigrationError(updateError)) {
      if (modo === 'APROBAR_PARCIAL') {
        return {
          success: false,
          error:
            'Falta ejecutar la migración SQL 021_reembolsos_resolucion_parcial.sql en Supabase para guardar montos y motivos de aprobación parcial.',
        };
      }

      // Safe legacy fallback for APROBAR_TOTAL / RECHAZAR when migration 021 is not yet applied
      const fallbackResult = await supabaseServer
        .from('gastos')
        .update({
          estado: nextEstado,
          comentario_rechazo: comentarioRechazo,
          actualizado_en: nowIso,
        })
        .eq('id', gastoId)
        .eq('empresa_id', session.empresaId)
        .eq('es_reembolso', true);

      updateError = fallbackResult.error;
    }

    if (updateError) {
      console.error('❌ [resolverReembolsoAction] Supabase error:', updateError);
      return { success: false, error: updateError.message };
    }

    const usuario = currentGasto.usuarios as unknown as {
      nombre?: string;
      telefono_whatsapp?: string;
    } | null;

    if (usuario?.telefono_whatsapp) {
      await enviarNotificacionWhatsAppReembolso({
        telefono: usuario.telefono_whatsapp,
        nombreEmpleado: usuario.nombre || 'Colaborador',
        tipo: modo === 'RECHAZAR' ? 'RECHAZADO' : 'PROCESADO',
        comercio: currentGasto.comercio || 'Comercio',
        montoUsd: requestedUsd,
        monedaOriginal: moneda,
        montoOriginal: requestedOriginal,
        montoVes: Number(currentGasto.monto_ves || 0),
        esAprobacionParcial: modo === 'APROBAR_PARCIAL',
        montoAprobadoUsd: approvedUsd,
        montoAprobadoOriginal: approvedOriginal,
        motivoResolucion: motivoFinal,
        motivoRechazo: modo === 'RECHAZAR' ? motivoFinal || undefined : undefined,
      });
    }

    revalidatePath('/dashboard/reembolsos');
    revalidatePath('/dashboard');
    return { success: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Error al resolver el reembolso';
    console.error('❌ [resolverReembolsoAction] Exception:', err);
    return { success: false, error: message };
  }
}

/**
 * @name marcarReembolsoComoProcesadoAction
 * @description [Business Logic]: Advances a reimbursement to full approval ('APROBADO_TOTAL' / 'PROCESADO')
 * and dispatches a WhatsApp notification to the employee indicating 100% validation.
 */
export async function marcarReembolsoComoProcesadoAction(gastoId: string): Promise<ActionResult> {
  return await resolverReembolsoAction({
    gastoId,
    modo: 'APROBAR_TOTAL',
  });
}

/**
 * @name aprobarReembolsoParcialAction
 * @description [Business Logic]: Executes partial approval for a reimbursement with a validated
 * reduced USD amount and mandatory policy explanation visible to the employee.
 */
export async function aprobarReembolsoParcialAction({
  gastoId,
  montoAprobadoUsd,
  motivo,
}: {
  gastoId: string;
  montoAprobadoUsd: number;
  motivo: string;
}): Promise<ActionResult> {
  return await resolverReembolsoAction({
    gastoId,
    modo: 'APROBAR_PARCIAL',
    montoAprobadoUsd,
    motivo,
  });
}

/**
 * @name marcarReembolsoComoTransferidoAction
 * @description [Business Logic]: Settles a reimbursement as 'TRANSFERIDO' with its bank payment proof URL,
 * recording the transfer timestamp, honoring any approved partial amount, and notifying the employee.
 */
export async function marcarReembolsoComoTransferidoAction({
  gastoId,
  urlComprobantePago,
}: {
  gastoId: string;
  urlComprobantePago?: string | null;
}): Promise<ActionResult> {
  try {
    if (!gastoId) return { success: false, error: 'Identificador de gasto inválido.' };
    const session = await requireAdminSession();

    const fechaTransferencia = new Date().toISOString();

    let res = await supabaseServer
      .from('gastos')
      .update({
        estado: 'TRANSFERIDO',
        url_comprobante_pago: urlComprobantePago || null,
        fecha_transferencia: fechaTransferencia,
        transferido_por: session.userId,
        comentario_rechazo: null,
        actualizado_en: fechaTransferencia,
      })
      .eq('id', gastoId)
      .eq('empresa_id', session.empresaId)
      .eq('es_reembolso', true)
      .select(`
        id,
        comercio,
        monto,
        moneda,
        monto_usd,
        monto_ves,
        estado_resolucion,
        monto_aprobado_usd,
        monto_aprobado_original,
        motivo_resolucion,
        usuarios!usuario_id (
          id,
          nombre,
          telefono_whatsapp
        )
      `)
      .single();

    if (res.error && isPendingResolutionMigrationError(res.error)) {
      res = await supabaseServer
        .from('gastos')
        .update({
          estado: 'TRANSFERIDO',
          url_comprobante_pago: urlComprobantePago || null,
          fecha_transferencia: fechaTransferencia,
          transferido_por: session.userId,
          comentario_rechazo: null,
          actualizado_en: fechaTransferencia,
        })
        .eq('id', gastoId)
        .eq('empresa_id', session.empresaId)
        .eq('es_reembolso', true)
        .select(`
          id,
          comercio,
          monto,
          moneda,
          monto_usd,
          monto_ves,
          usuarios!usuario_id (
            id,
            nombre,
            telefono_whatsapp
          )
        `)
        .single() as unknown as typeof res;
    }

    const { data: gasto, error } = res;

    if (error || !gasto) {
      console.error('❌ [marcarReembolsoComoTransferidoAction] Supabase error:', error);
      return { success: false, error: error?.message || 'Gasto no encontrado.' };
    }

    const usuario = gasto.usuarios as unknown as {
      nombre?: string;
      telefono_whatsapp?: string;
    } | null;

    if (usuario?.telefono_whatsapp) {
      const gastoExtra = gasto as unknown as {
        estado_resolucion?: string | null;
        monto_aprobado_usd?: number | null;
        monto_aprobado_original?: number | null;
        motivo_resolucion?: string | null;
      };

      await enviarNotificacionWhatsAppReembolso({
        telefono: usuario.telefono_whatsapp,
        nombreEmpleado: usuario.nombre || 'Colaborador',
        tipo: 'TRANSFERIDO',
        comercio: gasto.comercio || 'Comercio',
        montoUsd: Number(gasto.monto_usd || gasto.monto || 0),
        monedaOriginal: gasto.moneda || 'USD',
        montoOriginal: Number(gasto.monto || 0),
        montoVes: Number(gasto.monto_ves || 0),
        esAprobacionParcial: gastoExtra.estado_resolucion === 'APROBADO_PARCIAL',
        montoAprobadoUsd:
          gastoExtra.monto_aprobado_usd != null
            ? Number(gastoExtra.monto_aprobado_usd)
            : null,
        montoAprobadoOriginal:
          gastoExtra.monto_aprobado_original != null
            ? Number(gastoExtra.monto_aprobado_original)
            : null,
        motivoResolucion: gastoExtra.motivo_resolucion || null,
        fechaTransferencia,
      });
    }

    revalidatePath('/dashboard/reembolsos');
    revalidatePath('/dashboard');
    return { success: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Error al transferir el reembolso';
    console.error('❌ [marcarReembolsoComoTransferidoAction] Exception:', err);
    return { success: false, error: message };
  }
}

/**
 * @name rechazarReembolsoAction
 * @description [Business Logic]: Invalidates a reimbursement claim with a mandatory audit comment
 * and dispatches a rejection explanation to the employee via WhatsApp.
 */
export async function rechazarReembolsoAction({
  gastoId,
  motivo,
}: {
  gastoId: string;
  motivo: string;
}): Promise<ActionResult> {
  return await resolverReembolsoAction({
    gastoId,
    modo: 'RECHAZAR',
    motivo,
  });
}

/**
 * @name subirComprobanteYTransferirAction
 * @description [Business Logic]: Uploads a bank transfer proof image/PDF to Supabase Storage
 * bucket 'comprobantes_pago', marks the reimbursement as 'TRANSFERIDO', and notifies the employee.
 */
export async function subirComprobanteYTransferirAction(formData: FormData): Promise<ActionResult> {
  try {
    const gastoId = formData.get('gastoId') as string;
    const file = formData.get('file') as File | null;

    if (!gastoId) {
      return { success: false, error: 'Identificador de reembolso inválido.' };
    }

    let urlComprobantePago: string | null = null;

    if (file && file.size > 0) {
      const maxSizeBytes = 5 * 1024 * 1024;
      if (file.size > maxSizeBytes) {
        return { success: false, error: 'El archivo excede el límite máximo de 5MB.' };
      }

      const allowedTypes = [
        'image/jpeg',
        'image/png',
        'image/webp',
        'image/jpg',
        'application/pdf',
      ];
      if (!allowedTypes.includes(file.type)) {
        return {
          success: false,
          error:
            'Tipo de archivo no permitido. Solo se aceptan imágenes (JPG, PNG, WEBP) o documentos PDF.',
        };
      }

      const arrayBuffer = await file.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);

      const extension =
        file.name.split('.').pop() || (file.type === 'application/pdf' ? 'pdf' : 'jpg');
      const fileName = `pago_${Date.now()}_${gastoId.substring(0, 8)}.${extension}`;

      const { error: uploadError } = await supabaseServer.storage
        .from('comprobantes_pago')
        .upload(fileName, buffer, {
          contentType: file.type,
          upsert: true,
        });

      if (uploadError) {
        console.error('❌ [subirComprobanteYTransferirAction] Storage upload error:', uploadError);
        return { success: false, error: `Error al subir el comprobante: ${uploadError.message}` };
      }

      const { data: urlData } = supabaseServer.storage
        .from('comprobantes_pago')
        .getPublicUrl(fileName);

      urlComprobantePago = urlData.publicUrl;
    }

    const res = await marcarReembolsoComoTransferidoAction({
      gastoId,
      urlComprobantePago,
    });

    if (!res.success) return res;

    return { success: true, url: urlComprobantePago || undefined };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Error al registrar la transferencia';
    console.error('❌ [subirComprobanteYTransferirAction] Exception:', err);
    return { success: false, error: message };
  }
}

/**
 * @name revertirEstadoReembolsoAction
 * @description [Business Logic]: Reverts a settled or rejected reimbursement back to previous lifecycle stage.
 * Clearing back to PENDIENTE resets prior partial/rejection resolution metadata cleanly.
 */
export async function revertirEstadoReembolsoAction({
  gastoId,
  nuevoEstado,
}: {
  gastoId: string;
  nuevoEstado: EstadoReembolso;
}): Promise<ActionResult> {
  try {
    if (!gastoId) return { success: false, error: 'Identificador de gasto inválido.' };
    const session = await requireAdminSession();

    const nowIso = new Date().toISOString();

    if (nuevoEstado === 'PENDIENTE') {
      let res = await supabaseServer
        .from('gastos')
        .update({
          estado: 'PENDIENTE',
          actualizado_en: nowIso,
          comentario_rechazo: null,
          estado_resolucion: null,
          monto_aprobado_usd: null,
          monto_aprobado_original: null,
          motivo_resolucion: null,
          resuelto_por: null,
          resuelto_en: null,
        })
        .eq('id', gastoId)
        .eq('empresa_id', session.empresaId)
        .eq('es_reembolso', true);

      if (res.error && isPendingResolutionMigrationError(res.error)) {
        res = await supabaseServer
          .from('gastos')
          .update({
            estado: 'PENDIENTE',
            actualizado_en: nowIso,
            comentario_rechazo: null,
          })
          .eq('id', gastoId)
          .eq('empresa_id', session.empresaId)
          .eq('es_reembolso', true);
      }

      if (res.error) return { success: false, error: res.error.message };
    } else {
      const { error } = await supabaseServer
        .from('gastos')
        .update({
          estado: nuevoEstado,
          actualizado_en: nowIso,
        })
        .eq('id', gastoId)
        .eq('empresa_id', session.empresaId)
        .eq('es_reembolso', true);

      if (error) return { success: false, error: error.message };
    }

    revalidatePath('/dashboard/reembolsos');
    revalidatePath('/dashboard');
    return { success: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Error al revertir el estado';
    return { success: false, error: message };
  }
}
