/**
 * @name WhatsAppApiHelper
 * @description [Infrastructure]: Client library for Meta WhatsApp Cloud API (Graph API).
 * Handles text messages, interactive list messages, interactive button messages, and media delivery
 * with credential sanitization, surrogate-safe truncation, and explicit Meta error diagnostics.
 */

export interface WhatsAppRow {
  id: string;
  title: string;
  description?: string;
}

export interface WhatsAppButton {
  id: string;
  title: string;
}

interface WhatsAppGraphResult {
  messages?: Array<{ id: string }>;
  error?: {
    code?: number;
    error_subcode?: number;
    message?: string;
    type?: string;
    error_data?: { details?: string };
  };
  [key: string]: unknown;
}

const DEFAULT_GRAPH_API_VERSION = 'v20.0';

/**
 * @name truncateCodePoints
 * @description [Utility]: Truncates text safely by Unicode code points so multi-byte emojis
 * are never split mid-surrogate pair when enforcing Meta WhatsApp API field length caps.
 */
function truncateCodePoints(value: string, maxLength: number): string {
  if (!value) return '';
  return [...value].slice(0, maxLength).join('');
}

/**
 * @name getWhatsAppApiConfig
 * @description [Security & Configuration]: Reads and trims Meta WhatsApp Cloud API credentials
 * from server environment variables, rejecting missing or placeholder configurations.
 */
function getWhatsAppApiConfig(): {
  token: string;
  phoneNumberId: string;
  graphVersion: string;
} | null {
  const token = (process.env.WHATSAPP_API_TOKEN || '').trim();
  const phoneNumberId = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
  const graphVersion = (process.env.WHATSAPP_GRAPH_API_VERSION || DEFAULT_GRAPH_API_VERSION).trim();

  if (!token || !phoneNumberId || phoneNumberId === 'tu_phone_number_id') {
    console.error(
      '❌ [WhatsApp Config Error]: WHATSAPP_API_TOKEN o WHATSAPP_PHONE_NUMBER_ID no están configurados correctamente.'
    );
    return null;
  }

  return { token, phoneNumberId, graphVersion };
}

/**
 * @name logMetaGraphError
 * @description [Observability]: Logs structured Meta WhatsApp Cloud API failure details with
 * actionable hints for common test-sandbox reset issues (131030 allowlist, 190 expired token, 100 invalid ID).
 */
function logMetaGraphError(
  context: string,
  status: number,
  to: string,
  errorObj: NonNullable<WhatsAppGraphResult['error']>
): void {
  const maskedTo = to.length > 6 ? `${to.slice(0, 4)}***${to.slice(-3)}` : '***';
  const code = errorObj.code;
  let hint = '';

  if (code === 131030) {
    hint =
      ' -> El número destino NO está agregado/verificado en "Para (To) -> Administrar lista de números" de tu número de prueba en Meta.';
  } else if (code === 190) {
    hint =
      ' -> El token WHATSAPP_API_TOKEN expiró o es inválido. Genera uno nuevo en Meta App Dashboard.';
  } else if (code === 100) {
    hint =
      ' -> WHATSAPP_PHONE_NUMBER_ID inválido/desactualizado o parámetro fuera de límite de Meta.';
  }

  console.error(
    `❌ Meta WhatsApp ${context} Error (HTTP ${status}, to=${maskedTo}, code=${code ?? 'unknown'}): ${errorObj.message || 'Unknown error'}${
      errorObj.error_data?.details ? ` | details=${errorObj.error_data.details}` : ''
    }${hint}`
  );
}

/**
 * @name dispatchWhatsAppGraphRequest
 * @description [Infrastructure]: Executes a POST request to Meta Graph API `/messages`
 * endpoint and checks HTTP/JSON error payloads uniformly across all message formats.
 */
async function dispatchWhatsAppGraphRequest(
  context: string,
  to: string,
  payload: Record<string, unknown>
): Promise<WhatsAppGraphResult | null> {
  const config = getWhatsAppApiConfig();
  if (!config) return null;

  try {
    const res = await fetch(
      `https://graph.facebook.com/${config.graphVersion}/${config.phoneNumberId}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      }
    );

    const data = (await res.json()) as WhatsAppGraphResult;
    if (!res.ok || data?.error) {
      if (data?.error) {
        logMetaGraphError(context, res.status, to, data.error);
      } else {
        console.error(`❌ Meta WhatsApp ${context} HTTP ${res.status} without error payload.`);
      }
    }
    return data;
  } catch (error) {
    console.error(`❌ Error sending WhatsApp ${context} message:`, error);
    return null;
  }
}

/**
 * @name enviarMensajeWhatsApp
 * @description Sends a standard Markdown-formatted text message to a WhatsApp recipient.
 */
export async function enviarMensajeWhatsApp(to: string, text: string) {
  return await dispatchWhatsAppGraphRequest('Text', to, {
    messaging_product: 'whatsapp',
    to,
    type: 'text',
    text: { body: text },
  });
}

/**
 * @name enviarListaWhatsApp
 * @description Sends an interactive List Message to present up to 10 selectable items with optional descriptions.
 */
export async function enviarListaWhatsApp(
  to: string,
  bodyText: string,
  buttonText: string,
  title?: string,
  rows: WhatsAppRow[] = [],
  footerText?: string,
  sectionTitle?: string
) {
  const sanitizedRows = rows.slice(0, 10).map((r) => ({
    id: r.id.substring(0, 200),
    title: truncateCodePoints(r.title, 24),
    ...(r.description ? { description: truncateCodePoints(r.description, 72) } : {}),
  }));

  const interactivePayload: Record<string, unknown> = {
    type: 'list',
    body: {
      text: truncateCodePoints(bodyText || '', 1024),
    },
    action: {
      button: truncateCodePoints(buttonText || 'Ver opciones', 20),
      sections: [
        {
          title: truncateCodePoints(sectionTitle || 'Opciones disponibles', 24),
          rows: sanitizedRows,
        },
      ],
    },
  };

  if (title && title.trim().length > 0) {
    interactivePayload.header = {
      type: 'text',
      text: truncateCodePoints(title.trim(), 60),
    };
  }

  if (footerText && footerText.trim().length > 0) {
    interactivePayload.footer = {
      text: truncateCodePoints(footerText.trim(), 60),
    };
  }

  return await dispatchWhatsAppGraphRequest('List', to, {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'interactive',
    interactive: interactivePayload,
  });
}

/**
 * @name enviarBotonesWhatsApp
 * @description Sends an interactive Button Message (up to 3 action buttons) with optional header and footer.
 */
export async function enviarBotonesWhatsApp(
  to: string,
  bodyText: string,
  buttons: WhatsAppButton[],
  headerText?: string,
  footerText?: string
) {
  const interactivePayload: Record<string, unknown> = {
    type: 'button',
    body: {
      text: truncateCodePoints(bodyText || '', 1024),
    },
    action: {
      buttons: buttons.slice(0, 3).map((btn) => ({
        type: 'reply',
        reply: {
          id: btn.id.substring(0, 256),
          title: truncateCodePoints(btn.title, 20), // Meta limit: 20 characters
        },
      })),
    },
  };

  if (headerText && headerText.trim().length > 0) {
    interactivePayload.header = {
      type: 'text',
      text: truncateCodePoints(headerText.trim(), 60),
    };
  }

  if (footerText && footerText.trim().length > 0) {
    interactivePayload.footer = {
      text: truncateCodePoints(footerText.trim(), 60),
    };
  }

  return await dispatchWhatsAppGraphRequest('Button', to, {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'interactive',
    interactive: interactivePayload,
  });
}

/**
 * @name enviarArchivoWhatsApp
 * @description [Business Logic]: Sends a media file (PDF document or image) to a WhatsApp recipient
 * via Meta Graph API. Supports document links (such as Tax-Exempt certificates) and images.
 */
export async function enviarArchivoWhatsApp(
  to: string,
  url: string,
  caption?: string,
  filename = 'Certificado_Tax_Exempt.pdf'
) {
  const isImage = /\.(png|jpe?g|webp)$/i.test(url.split('?')[0]);
  const mediaPayload = isImage
    ? {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'image',
        image: {
          link: url,
          ...(caption ? { caption } : {}),
        },
      }
    : {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'document',
        document: {
          link: url,
          ...(caption ? { caption } : {}),
          filename,
        },
      };

  return await dispatchWhatsAppGraphRequest('Media', to, mediaPayload);
}

// Aliases for alternate naming conventions
export const enviarWhatsAppTexto = enviarMensajeWhatsApp;
export const enviarWhatsAppLista = enviarListaWhatsApp;
export const enviarWhatsAppBotones = enviarBotonesWhatsApp;
export const enviarWhatsAppArchivo = enviarArchivoWhatsApp;

/**
 * @name enviarMenuPrincipalListMessage
 * @description [Business Logic]: Sends the official 4-option Interactive List Message for Rendy main navigation.
 */
export async function enviarMenuPrincipalListMessage(to: string, nombreEmpleado?: string) {
  const saludo = nombreEmpleado ? `¡Hola, *${nombreEmpleado}*!` : '¡Hola!';
  const filas: WhatsAppRow[] = [
    {
      id: 'OPCION_PEDIR_VIATICOS',
      title: '📝 Pedir Viáticos',
      description: 'Solicitar anticipo de fondos para viaje o proyecto',
    },
    {
      id: 'OPCION_RENDIR_VIATICOS',
      title: '💼 Rendir Viáticos',
      description: 'Justificar gastos con fondos de la empresa',
    },
    {
      id: 'OPCION_PEDIR_REEMBOLSO',
      title: '💸 Pedir Reembolso',
      description: 'Reportar gasto cubierto con fondos propios',
    },
    {
      id: 'OPCION_CONSULTAR_ESTADO',
      title: '🔍 Consultar Saldos',
      description: 'Ver saldos disponibles y estado de solicitudes',
    },
  ];

  return await enviarListaWhatsApp(
    to,
    `${saludo}\n¿Qué gestión administrativa deseas realizar hoy?`,
    'Seleccionar Opción',
    '🤖 Menú Principal Rendy',
    filas,
    'Rendy • Control de Gastos',
    'Operaciones'
  );
}
