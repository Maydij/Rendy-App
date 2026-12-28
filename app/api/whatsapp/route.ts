/**
 * @name WhatsAppWebhookRoute
 * @description [API Route]: Entry point for Meta WhatsApp Cloud API webhooks.
 *
 * Responsibilities:
 * - GET: Handles challenge handshake and webhook verification.
 * - POST: Deduplicates incoming message deliveries and routes events to the FSM flow engine.
 */

import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/app/lib/supabase';
import { enviarMensajeWhatsApp } from '@/app/lib/whatsapp';
import { routerMensajeWhatsApp } from '@/lib/whatsapp/flowEngine';

/**
 * Message ID deduplication cache to prevent handling identical webhooks repeatedly.
 * Evicts keys after 5 minutes.
 */
const processedMessages = new Set<string>();

/**
 * @name maskPhoneForLog
 * @description [Privacy]: Redacts middle digits of sender phone numbers before writing logs.
 */
function maskPhoneForLog(phone: string): string {
  if (!phone || phone.length <= 6) return '***';
  return `${phone.slice(0, 4)}***${phone.slice(-3)}`;
}

/**
 * @name GET
 * @description Webhook subscription verification with Meta WhatsApp Cloud API.
 */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const mode = searchParams.get('hub.mode');
  const token = searchParams.get('hub.verify_token')?.trim();
  const challenge = searchParams.get('hub.challenge');
  const expectedVerifyToken = (process.env.WHATSAPP_VERIFY_TOKEN || '').trim();

  if (mode === 'subscribe' && expectedVerifyToken && token === expectedVerifyToken) {
    console.log('✅ [WhatsApp Webhook GET] Handshake verified cleanly.');
    return new NextResponse(challenge, { status: 200 });
  }

  console.warn('⚠️ [WhatsApp Webhook GET] Verification mismatch.', {
    mode,
    hasToken: Boolean(token),
    hasExpected: Boolean(expectedVerifyToken),
  });
  return NextResponse.json({ error: 'Token incorrecto' }, { status: 403 });
}

/**
 * @name POST
 * @description Ingestion pipeline for WhatsApp events (text, images, documents, interactive clicks).
 */
export async function POST(req: NextRequest) {
  let trackedMessageId: string | null = null;
  const startedAt = Date.now();

  try {
    const body = await req.json();
    const changeValue = body.entry?.[0]?.changes?.[0]?.value;
    const incomingPhoneNumberId = String(changeValue?.metadata?.phone_number_id || '').trim();
    const configuredPhoneNumberId = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();

    if (
      incomingPhoneNumberId &&
      configuredPhoneNumberId &&
      incomingPhoneNumberId !== configuredPhoneNumberId
    ) {
      console.warn(
        `⚠️ [WhatsApp Webhook POST] Phone Number ID mismatch! Webhook llegó para ${incomingPhoneNumberId}, pero WHATSAPP_PHONE_NUMBER_ID en .env es ${configuredPhoneNumberId}. Reinicia el servidor o actualiza .env.`
      );
    }

    const message = changeValue?.messages?.[0];

    if (!message) {
      const statusEvent = changeValue?.statuses?.[0];
      if (statusEvent?.status === 'failed') {
        console.error(
          '❌ [WhatsApp Webhook Status Failed]:',
          JSON.stringify(statusEvent.errors || statusEvent)
        );
      }
      // Status updates, acknowledgments, or non-message webhook events
      return NextResponse.json({ status: 'ignored_non_message' }, { status: 200 });
    }

    const messageId = message.id as string;

    // Prevent duplicate webhook deliveries
    if (processedMessages.has(messageId)) {
      return NextResponse.json({ status: 'duplicado_ignorado' }, { status: 200 });
    }

    processedMessages.add(messageId);
    trackedMessageId = messageId;
    setTimeout(() => processedMessages.delete(messageId), 5 * 60 * 1000);

    const telefono = String(message.from || '');
    const rawType = String(message.type || 'unknown');

    let tipoMensaje: 'text' | 'image' | 'document' | 'interactive' = 'text';
    let cuerpoTexto: string | undefined;
    let mediaId: string | undefined;
    let interactiveReplyId: string | undefined;
    let interactiveReplyTitle: string | undefined;

    if (rawType === 'text') {
      tipoMensaje = 'text';
      cuerpoTexto = message.text?.body;
    } else if (rawType === 'image') {
      tipoMensaje = 'image';
      mediaId = message.image?.id;
    } else if (rawType === 'document') {
      tipoMensaje = 'document';
      mediaId = message.document?.id;
    } else if (rawType === 'interactive') {
      tipoMensaje = 'interactive';
      if (message.interactive?.type === 'button_reply') {
        interactiveReplyId = message.interactive?.button_reply?.id;
        interactiveReplyTitle = message.interactive?.button_reply?.title;
      } else if (message.interactive?.type === 'list_reply') {
        interactiveReplyId = message.interactive?.list_reply?.id;
        interactiveReplyTitle = message.interactive?.list_reply?.title;
      }
    } else if (rawType === 'button') {
      // Meta template quick-reply button payloads
      tipoMensaje = 'interactive';
      interactiveReplyId = message.button?.payload || message.button?.text;
      interactiveReplyTitle = message.button?.text;
    } else {
      console.info(
        `ℹ️ [WhatsApp Webhook POST] Unsupported message type "${rawType}" from ${maskPhoneForLog(telefono)}`
      );
      await enviarMensajeWhatsApp(
        telefono,
        'ℹ️ Por ahora solo puedo procesar *mensajes de texto*, *imágenes* o *documentos PDF* de facturas/comprobantes. Escribe *menú* para ver las opciones disponibles.'
      );
      return NextResponse.json({ ok: true, status: 'tipo_no_soportado' }, { status: 200 });
    }

    const result = await routerMensajeWhatsApp({
      supabase,
      telefono,
      tipoMensaje,
      cuerpoTexto,
      mediaId,
      interactiveReplyId,
      interactiveReplyTitle,
    });

    console.info(
      `📩 [WhatsApp Webhook POST] from=${maskPhoneForLog(telefono)} type=${rawType} status=${result.status} elapsed=${Date.now() - startedAt}ms`
    );

    return NextResponse.json({ ok: true, ...result }, { status: 200 });
  } catch (error) {
    if (trackedMessageId) {
      processedMessages.delete(trackedMessageId);
    }
    console.error('❌ Error in WhatsApp webhook handler:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
