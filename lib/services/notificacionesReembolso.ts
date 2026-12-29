/**
 * @name NotificacionesReembolsoService
 * @description [Business Logic]: Dispatches automated WhatsApp transactional notifications
 * to employees upon changes in their expense reimbursement lifecycle (PROCESADO total or partial,
 * TRANSFERIDO, RECHAZADO), formatting amounts cleanly in the original currency and USD.
 */

import { enviarMensajeWhatsApp } from '@/app/lib/whatsapp';

export type TipoNotificacionReembolso = 'PROCESADO' | 'TRANSFERIDO' | 'RECHAZADO';

export interface EnviarNotificacionReembolsoParams {
  telefono: string;
  nombreEmpleado: string;
  tipo: TipoNotificacionReembolso;
  comercio: string;
  montoUsd: number;
  monedaOriginal?: string;
  montoOriginal?: number;
  montoVes?: number;
  esAprobacionParcial?: boolean;
  montoAprobadoUsd?: number | null;
  montoAprobadoOriginal?: number | null;
  motivoResolucion?: string | null;
  fechaTransferencia?: string;
  motivoRechazo?: string;
}

/**
 * @name formatNotificationAmount
 * @description [Business Logic]: Formats the amount string respecting international multi-currency rules.
 * Does not compare foreign currencies to VES, comparing only to USD.
 */
function formatNotificationAmount(
  montoUsd: number,
  monedaOriginal?: string,
  montoOriginal?: number,
  montoVes?: number
): string {
  const moneda = (monedaOriginal || 'USD').toUpperCase();
  const formatNum = (val: number) =>
    val.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  if (moneda === 'VES') {
    const ves = montoVes && montoVes > 0 ? montoVes : montoOriginal || 0;
    return `*${formatNum(ves)} Bs* (equiv. $${formatNum(montoUsd)} USD)`;
  }

  if (moneda === 'USD') {
    return `*$${formatNum(montoUsd)} USD*`;
  }

  const nominal = montoOriginal && montoOriginal > 0 ? montoOriginal : montoUsd;
  return `*${formatNum(nominal)} ${moneda}* (equiv. $${formatNum(montoUsd)} USD)`;
}

/**
 * @name formatUsdOnly
 * @description [Utility]: Formats USD numeric amounts consistently for policy notifications.
 */
function formatUsdOnly(amount: number): string {
  return `$${Number(amount || 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} USD`;
}

/**
 * @name enviarNotificacionWhatsAppReembolso
 * @description [Business Logic]: Sends an automated, formatted WhatsApp notification to the employee
 * detailing full approval, partial approval (approved vs. requested amount + mandatory reason),
 * bank transfer settlement, or rejection with reason.
 */
export async function enviarNotificacionWhatsAppReembolso({
  telefono,
  nombreEmpleado,
  tipo,
  comercio,
  montoUsd,
  monedaOriginal,
  montoOriginal,
  montoVes,
  esAprobacionParcial = false,
  montoAprobadoUsd,
  montoAprobadoOriginal,
  motivoResolucion,
  fechaTransferencia,
  motivoRechazo,
}: EnviarNotificacionReembolsoParams): Promise<{ success: boolean; data?: unknown }> {
  try {
    if (!telefono) {
      console.warn('⚠️ [NotificacionesReembolso] Cannot send WhatsApp: missing phone number.');
      return { success: false };
    }

    const textoSolicitado = formatNotificationAmount(
      montoUsd,
      monedaOriginal,
      montoOriginal,
      montoVes
    );
    const primerNombre = nombreEmpleado.trim().split(/\s+/)[0] || 'colaborador';
    let mensaje = '';

    switch (tipo) {
      case 'PROCESADO': {
        if (esAprobacionParcial && montoAprobadoUsd != null && montoAprobadoUsd > 0) {
          const moneda = (monedaOriginal || 'USD').toUpperCase();
          const textoAprobado =
            moneda === 'USD'
              ? `*${formatUsdOnly(montoAprobadoUsd)}*`
              : formatNotificationAmount(
                  montoAprobadoUsd,
                  moneda,
                  montoAprobadoOriginal ?? undefined,
                  moneda === 'VES' ? (montoAprobadoOriginal ?? undefined) : undefined
                );

          mensaje =
            `☑️ *Reembolso Aprobado Parcialmente*\n\n` +
            `Hola ${primerNombre}, tu comprobante en *${comercio}* ha sido revisado contablemente:\n` +
            `• *Monto solicitado:* ${textoSolicitado}\n` +
            `• *Monto aprobado:* ${textoAprobado}\n\n` +
            `📝 *Motivo de la aprobación parcial:*\n"${motivoResolucion || 'Ajuste por política interna de la empresa.'}"\n\n` +
            `⏳ Tu pago aprobado se encuentra en cola de transferencia. Te notificaremos por aquí en cuanto sea emitido.`;
        } else {
          mensaje =
            `✅ *Reembolso Aprobado (Total)*\n\n` +
            `Hola ${primerNombre}, tu comprobante en *${comercio}* por ${textoSolicitado} ha sido validado contablemente al 100%.\n` +
            (motivoResolucion ? `\n📝 *Nota:* ${motivoResolucion}\n` : '') +
            `\n⏳ Tu pago se encuentra en cola de transferencia. Te notificaremos por aquí en cuanto sea emitido.`;
        }
        break;
      }

      case 'TRANSFERIDO': {
        const fechaTxt = fechaTransferencia
          ? new Date(fechaTransferencia).toLocaleDateString('es-VE', {
              day: '2-digit',
              month: '2-digit',
              year: 'numeric',
            })
          : new Date().toLocaleDateString('es-VE', {
              day: '2-digit',
              month: '2-digit',
              year: 'numeric',
            });

        const textoPagado =
          esAprobacionParcial && montoAprobadoUsd != null && montoAprobadoUsd > 0
            ? formatNotificationAmount(
                montoAprobadoUsd,
                monedaOriginal,
                montoAprobadoOriginal ?? undefined,
                (monedaOriginal || '').toUpperCase() === 'VES'
                  ? (montoAprobadoOriginal ?? undefined)
                  : undefined
              )
            : textoSolicitado;

        mensaje =
          `💸 *¡Reembolso Transferido!*\n\n` +
          `Hola ${primerNombre}, se ha realizado con éxito la transferencia de tu reembolso:\n` +
          `• *Comercio:* ${comercio}\n` +
          `• *Monto Pagado:* ${textoPagado}\n` +
          (esAprobacionParcial
            ? `• *Monto Solicitado Original:* ${textoSolicitado}\n`
            : '') +
          `• *Fecha:* ${fechaTxt}\n` +
          (esAprobacionParcial && motivoResolucion
            ? `\n📝 *Motivo del ajuste parcial:* "${motivoResolucion}"\n`
            : '') +
          `\n📎 Puedes ingresar a la plataforma web para revisar el comprobante bancario de la transacción.`;
        break;
      }

      case 'RECHAZADO': {
        const motivoFinal =
          motivoResolucion ||
          motivoRechazo ||
          'Comprobante no cumple con las políticas fiscales requeridas.';
        mensaje =
          `❌ *Reembolso No Aprobado*\n\n` +
          `Hola ${primerNombre}, tu comprobante en *${comercio}* por ${textoSolicitado} ha sido rechazado.\n\n` +
          `📝 *Motivo del rechazo:*\n"${motivoFinal}"\n\n` +
          `Por favor comunícate con el departamento de administración si requieres corregir este registro.`;
        break;
      }
    }

    const res = await enviarMensajeWhatsApp(telefono, mensaje);
    return { success: true, data: res };
  } catch (error) {
    console.error('❌ [NotificacionesReembolso] Error sending WhatsApp notification:', error);
    return { success: false };
  }
}
