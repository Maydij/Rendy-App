import { GoogleGenerativeAI, SchemaType, type ResponseSchema } from '@google/generative-ai';
import { supabase } from '@/app/lib/supabase';
import { createHash } from 'crypto';
import type { GeminiFiscalExtraction } from '@/lib/services/procesadorFiscal';

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || '');

/* ─────────────────────────────────────────────────────────
 * GEMINI FISCAL EXTRACTION CONFIGURATION
 * ───────────────────────────────────────────────────────── */

/**
 * @name FISCAL_SYSTEM_PROMPT
 * @description [AI Configuration]: System instruction for Gemini to act as a Venezuelan
 * fiscal auditor specialized in reading SENIAT fiscal tickets, invoices, and delivery notes.
 * This prompt ensures precise extraction of all four tax components required by Venezuelan law.
 */
const FISCAL_SYSTEM_PROMPT = `Eres un auditor contable y fiscal internacional de élite especializado en lectura y extracción contable de facturas, recibos, comprobantes y tickets de máquinas fiscales (SENIAT Venezuela, SAT México, DIAN Colombia, tickets internacionales en USD/EUR, etc.).

Tu tarea es analizar el comprobante adjunto y extraer la información financiera con precisión matemática absoluta.

REGLAS DE EXTRACCIÓN FISCAL:
1. RIF / Tax ID: Extrae el identificador fiscal del emisor (RIF venezolano iniciando con J/V/E/G, RFC mexicano, NIT colombiano, NIF/CIF o número de identificación fiscal correspondiente).
2. Base Imponible: Subtotal de los productos o servicios gravados antes de impuestos. Si no hay items gravados o el desglose no especifica base, usa el subtotal antes de impuestos. Si no aplica, es 0.00.
3. IVA: Impuesto al valor agregado o impuesto local (IVA 16% en Venezuela/México, 19% Colombia, etc.).
4. Exento: Bienes o servicios marcados explícitamente con (E), tasa 0%, no sujetos o exentos de impuestos.
5. IGTF (3%): Impuesto a las Grandes Transacciones Financieras aplicable en comprobantes venezolanos que indiquen pago en divisas o efectivo USD. Si no aplica o la factura no es de Venezuela, es 0.00.
6. Total: Monto total final pagado reflejado en el comprobante.
7. Moneda: Determina con máxima precisión la moneda del comprobante en código ISO de 3 letras (ej. "USD", "MXN", "VES", "COP", "EUR", "ARS", "CLP", "PEN", etc.).
   - Si el comprobante o emisor es de México (RFC, pesos mexicanos, M.N., MXN, dirección en México), la moneda es "MXN".
   - Si el comprobante es de Venezuela (RIF, SENIAT, Bolívares, Bs, VED), la moneda es "VES" (o "USD" si los importes explícitamente están tasados en dólares).
   - Si el símbolo es "$" sin mención de México ni Colombia, y los montos concuerdan con dólares, o es internacional en dólares, es "USD".
   - Si el comprobante es de Colombia (NIT, pesos colombianos), es "COP".
   - Si es en euros (€), es "EUR".
8. Tasa Impresa: Si el ticket imprime explícitamente una tasa de cambio (ej. "Tasa BCV: 68.50" o "Tipo de cambio: 18.50"), extrae ese número decimal. Si no la menciona, devuelve null.
9. Categoría de Gasto: Sugiere la categoría del gasto según su naturaleza exclusivamente entre las 8 oficiales de Rendy:
   - FOOD_BEVERAGE: Comidas, restaurantes, alimentos y bebidas.
   - PARKING_TOLLS_TAXI: Estacionamientos, peajes, taxis y Uber.
   - HOTEL: Hoteles, posadas y alojamiento.
   - GAS_FUEL: Combustible, gasolina y diésel.
   - AIRFARE_TRAIN: Boletos aéreos, trenes y pasajes.
   - CAR_RENTAL: Alquiler de vehículos y transporte.
   - MATERIALES: Insumos, ferretería, repuestos, herramientas y materiales operativos (Home Depot, ferreterías, etc.).
   - MISCELLANEOUS: Gastos varios y misceláneos que no encajen en las anteriores.
10. Ubicación Geográfica del Gasto (Especial atención a recibos de Estados Unidos):
    - Determina el país del emisor o donde ocurrió la compra: "US" para Estados Unidos, "VE" para Venezuela, "MX" para México, u "OTRO" para el resto.
    - Si el comprobante es de Estados Unidos (o moneda USD con dirección o comercio estadounidense):
      * estado_region: Código oficial de 2 letras en mayúsculas del Estado de EE. UU. (ej. "FL", "TX", "NY", "CA", "IL", "GA", etc.). Si no está explícito, dedúcelo a partir de la ciudad, código postal (ZIP Code) o código de área telefónico del comercio.
      * ciudad: Nombre de la ciudad estadounidense donde se encuentra el comercio (ej. "Miami", "Houston", "Orlando", "New York").
      * codigo_postal: Código postal estadounidense de 5 dígitos (ZIP code).
11. Aislamiento Estricto de Montos en Recibos de Estados Unidos (NUNCA mezclar Tax con Propina):
    * subtotal_usd: Monto base de la compra antes de impuestos y propinas.
    * sales_tax_usd: ÚNICAMENTE el impuesto estatal o local sobre las ventas ("Sales Tax", "State Tax", "Local Tax", "Tax"). Si no se cobró impuesto, devuelve 0.00.
    * propina_usd: Monto de propina voluntaria ("Tip", "Gratuity", "Service Charge"). NUNCA sumarlo dentro de sales_tax_usd.
    * total: Total final pagado (Subtotal + Sales Tax + Propina).
12. Desglose para México y Otros Países Internacionales:
    * subtotal_local: Subtotal en la moneda original antes de impuestos.
    * nombre_impuesto_local: Nombre textual del impuesto en el ticket ("IVA", "IVA Trasladado", "VAT", "IGV", etc.).
    * tasa_impuesto_aplicada: Tasa porcentual numérica impresa (ej. 16.0, 8.0, 21.0) o 0.0 si no aplica.
    * impuesto_local_monto: Monto monetario exacto del impuesto en la moneda original.
    * folio_fiscal_uuid: Folio fiscal / UUID CFDI del SAT en México o código de autorización internacional.
13. Validación Fiscal para Venezuela (Detección de Vouchers POS, Notas de Entrega y Recibos No Fiscales):
    - Si el comprobante corresponde a Venezuela (moneda VES, o país VE, o comercio con RIF/dirección en Venezuela, o emitido por bancos venezolanos como Banesco, Mercantil, Provincial, BNC, Banco de Venezuela, Credicard, etc.):
      * VOUCHERS DE PUNTO DE VENTA BANCARIO (VOUCHER_POS):
        - Documentos impresos por terminales de punto de venta (POS) bancarios que contengan palabras como:
          'COMPRA', 'DEBIT', 'DEBITO', 'CREDIT', 'CREDITO', 'MASTERCARD', 'VISA', 'MAESTRO', 'AFIL', 'TERM', 'LOTE', 'REF', 'APROB', 'APROBACION', 'NRO CTA', 'COPIA DEL COMERCIO', 'COPIA DEL CLIENTE', 'PUNTO DE VENTA'.
        - Estos comprobantes solo certifican el pago con tarjeta bancaria, NO son facturas fiscales y NO generan crédito fiscal de IVA.
        - ¡REGLA CRÍTICA!: En un voucher POS, el campo 'REF: XX', 'LOTE: XX' o 'APROB: XXXXXX' es una referencia bancaria, NUNCA un número de factura fiscal. Deja 'numero_factura' como vacío ("") o null.
        - tipo_documento: 'VOUCHER_POS'.
        - tiene_validez_fiscal: false.
        - motivo_no_fiscal: 'Voucher de punto de venta bancario (sin factura fiscal SENIAT)'.
        - iva: 0, igtf: 0, exento: total, base_imponible: total.
      * NOTAS DE ENTREGA Y PRESUPUESTOS (NOTA_ENTREGA):
        - Documentos que digan 'Nota de Entrega', 'Nota de Despacho', 'Orden de Entrega', 'Presupuesto', 'Cotización', 'Proforma'.
        - tipo_documento: 'NOTA_ENTREGA'.
        - tiene_validez_fiscal: false.
        - motivo_no_fiscal: 'Documento emitido como Nota de Entrega / Presupuesto sin validez fiscal SENIAT'.
        - iva: 0, igtf: 0, exento: total, base_imponible: total.
      * RECIBOS NO FISCALES (RECIBO_NO_FISCAL):
        - Documentos que digan 'Sin derecho a crédito fiscal', 'No válido como factura', recibos de comanda, o que carezcan de la denominación FACTURA y Número de Control.
        - tipo_documento: 'RECIBO_NO_FISCAL'.
        - tiene_validez_fiscal: false.
        - motivo_no_fiscal: 'Comprobante sin validez tributaria SENIAT'.
        - iva: 0, igtf: 0, exento: total, base_imponible: total.
      * FACTURA FISCAL SENIAT (FACTURA_FISCAL):
        - Solo si el documento contiene simultáneamente:
          1. Denominación formal 'FACTURA' o 'FACTURA FISCAL' (o 'MH' de máquina fiscal registrada).
          2. RIF legal del comercio emisor (J, V, E, G).
          3. Número de Factura legal.
          4. Número de Control fiscal (ej. 'N° de Control 00-XXXXX' o registro fiscal de máquina).
          5. Desglose de Base Imponible e IVA (16%).
        - tipo_documento: 'FACTURA_FISCAL'.
        - tiene_validez_fiscal: true.
        - motivo_no_fiscal: null.
    - Para otros países (US, MX, OTRO):
      * tipo_documento: 'FACTURA_FISCAL' (o 'RECIBO_NO_FISCAL' si es un comprobante informal), tiene_validez_fiscal: true, motivo_no_fiscal: null.

Devuelve estrictamente un objeto JSON con la estructura solicitada, sin rodeos ni Markdown adicional.`;

/**
 * @name FISCAL_RESPONSE_SCHEMA
 * @description [AI Configuration]: JSON schema enforced via Gemini's structured output
 * (response_mime_type: application/json) to guarantee type-safe extraction.
 */
const FISCAL_RESPONSE_SCHEMA: ResponseSchema = {
  type: SchemaType.OBJECT,
  properties: {
    nombre_comercio: { type: SchemaType.STRING, description: 'Business/store name' },
    rif_comercio: { type: SchemaType.STRING, description: 'Tax ID (RIF, RFC, NIT, etc.) without dashes or special characters' },
    numero_factura: { type: SchemaType.STRING, description: 'Invoice/fiscal control number' },
    fecha_emision: { type: SchemaType.STRING, description: 'Date in YYYY-MM-DD format' },
    moneda: {
      type: SchemaType.STRING,
      description: '3-letter ISO currency code: USD, MXN, VES, COP, EUR, ARS, etc.',
    },
    tasa_impresa: { type: SchemaType.NUMBER, description: 'Exchange rate printed on invoice, or 0 if not present', nullable: true },
    base_imponible: { type: SchemaType.NUMBER, description: 'Taxable base amount before IVA' },
    iva: { type: SchemaType.NUMBER, description: 'IVA 16% amount' },
    exento: { type: SchemaType.NUMBER, description: 'Tax-exempt amount' },
    igtf: { type: SchemaType.NUMBER, description: 'IGTF 3% amount (0 if not applicable)' },
    total: { type: SchemaType.NUMBER, description: 'Total amount paid' },
    categoria_gasto: {
      type: SchemaType.STRING,
      format: 'enum',
      description: 'Suggested expense category code from Rendy official catalog',
      enum: [
        'FOOD_BEVERAGE',
        'PARKING_TOLLS_TAXI',
        'HOTEL',
        'GAS_FUEL',
        'AIRFARE_TRAIN',
        'CAR_RENTAL',
        'MATERIALES',
        'MISCELLANEOUS',
      ],
    },
    pais_detectado: {
      type: SchemaType.STRING,
      description: 'Country where expense took place: US, VE, MX, or OTRO',
    },
    estado_region: {
      type: SchemaType.STRING,
      description: '2-letter uppercase US State postal code (e.g. FL, TX, NY, CA) or state/region name',
      nullable: true,
    },
    ciudad: {
      type: SchemaType.STRING,
      description: 'City where purchase occurred',
      nullable: true,
    },
    codigo_postal: {
      type: SchemaType.STRING,
      description: 'Postal/ZIP code',
      nullable: true,
    },
    subtotal_usd: {
      type: SchemaType.NUMBER,
      description: 'Subtotal in USD before taxes and tips (0 if not applicable)',
    },
    sales_tax_usd: {
      type: SchemaType.NUMBER,
      description: 'Sales tax amount in USD (0 if none charged)',
    },
    propina_usd: {
      type: SchemaType.NUMBER,
      description: 'Tip or gratuity in USD (never mix with sales_tax_usd)',
    },
    subtotal_local: {
      type: SchemaType.NUMBER,
      description: 'Subtotal in local currency before taxes (0 if not applicable)',
    },
    nombre_impuesto_local: {
      type: SchemaType.STRING,
      description: 'Local tax name e.g. Sales Tax, IVA, VAT, IGV',
      nullable: true,
    },
    tasa_impuesto_aplicada: {
      type: SchemaType.NUMBER,
      description: 'Tax rate percentage printed on ticket (e.g. 16.00, 8.00, 21.00, 0)',
    },
    impuesto_local_monto: {
      type: SchemaType.NUMBER,
      description: 'Exact tax amount in local currency',
    },
    folio_fiscal_uuid: {
      type: SchemaType.STRING,
      description: 'CFDI UUID or authorization voucher code',
      nullable: true,
    },
    tipo_documento: {
      type: SchemaType.STRING,
      format: 'enum',
      description: 'Document classification: FACTURA_FISCAL, VOUCHER_POS, NOTA_ENTREGA, RECIBO_NO_FISCAL',
      enum: ['FACTURA_FISCAL', 'VOUCHER_POS', 'NOTA_ENTREGA', 'RECIBO_NO_FISCAL'],
    },
    tiene_validez_fiscal: {
      type: SchemaType.BOOLEAN,
      description: 'True if document has legal tax validity (e.g. SENIAT invoice in VE with RIF, Invoice Number, and Control Number). False for delivery notes (Nota de Entrega), budgets, or informal receipts.',
    },
    motivo_no_fiscal: {
      type: SchemaType.STRING,
      description: 'Reason if not tax-valid (e.g. Nota de Entrega, missing control number, etc.)',
      nullable: true,
    },
  },
  required: [
    'nombre_comercio', 'rif_comercio', 'numero_factura', 'fecha_emision',
    'moneda', 'base_imponible', 'iva', 'exento', 'igtf', 'total', 'categoria_gasto',
    'pais_detectado', 'subtotal_usd', 'sales_tax_usd', 'propina_usd',
    'tipo_documento', 'tiene_validez_fiscal',
  ],
};

// Descarga la imagen desde Meta y la convierte a Base64
async function obtenerImagenMetaBuffer(imageId: string) {
  const token = (process.env.WHATSAPP_API_TOKEN || '').trim();

  const res = await fetch(`https://graph.facebook.com/v20.0/${imageId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json();

  if (!data || !data.url) {
    console.error('❌ Error obteniendo URL de la imagen desde Meta:', data);
    throw new Error('No se pudo obtener la URL de la imagen.');
  }

  const imageRes = await fetch(data.url, {
    headers: { Authorization: `Bearer ${token}` },
  });

  const arrayBuffer = await imageRes.arrayBuffer();
  const base64Data = Buffer.from(arrayBuffer).toString('base64');

  return {
    inlineData: {
      data: base64Data,
      mimeType: data.mime_type || 'image/jpeg',
    },
  };
}

/**
 * @name procesarFacturaConIA
 * @description [Business Logic]: Processes an invoice image through Gemini AI with
 * structured fiscal extraction. Returns a GeminiFiscalExtraction object with all four
 * Venezuelan tax components (base_imponible, iva, exento, igtf) plus currency/rate data.
 *
 * Uses `response_mime_type: "application/json"` with a strict schema to guarantee
 * type-safe, parseable output without post-processing regex cleanups.
 */
export async function procesarFacturaConIA(
  imageId: string
): Promise<GeminiFiscalExtraction | 'ERROR_SATURACION' | null> {
  try {
    const imagenPart = await obtenerImagenMetaBuffer(imageId);

    const model = genAI.getGenerativeModel({
      model: 'gemini-3.5-flash-lite',
      systemInstruction: FISCAL_SYSTEM_PROMPT,
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: FISCAL_RESPONSE_SCHEMA,
      },
    });

    const prompt = `Analiza este comprobante fiscal y extrae toda la información financiera según las reglas de extracción fiscal indicadas.`;

    const result = await model.generateContent([prompt, imagenPart]);
    const responseText = result.response.text();
    const parsed: GeminiFiscalExtraction = JSON.parse(responseText);

    // Normalize tasa_impresa: Gemini may return 0 instead of null
    if (parsed.tasa_impresa === 0) {
      parsed.tasa_impresa = null;
    }

    // Normalize US / Geographic fields
    if (parsed.subtotal_usd === undefined || parsed.subtotal_usd === null) {
      parsed.subtotal_usd = parsed.moneda === 'USD' ? parsed.total : 0;
    }
    if (parsed.sales_tax_usd === undefined || parsed.sales_tax_usd === null) {
      parsed.sales_tax_usd = 0;
    }
    if (parsed.propina_usd === undefined || parsed.propina_usd === null) {
      parsed.propina_usd = 0;
    }

    // Normalize Universal Multi-Jurisdiction tax fields
    if (parsed.subtotal_local === undefined || parsed.subtotal_local === null) {
      parsed.subtotal_local = parsed.base_imponible > 0 ? parsed.base_imponible : (parsed.subtotal_usd || parsed.total);
    }
    if (parsed.impuesto_local_monto === undefined || parsed.impuesto_local_monto === null) {
      parsed.impuesto_local_monto = parsed.iva > 0 ? parsed.iva : (parsed.sales_tax_usd || 0);
    }
    if (parsed.tasa_impuesto_aplicada === undefined || parsed.tasa_impuesto_aplicada === null) {
      parsed.tasa_impuesto_aplicada = 0;
    }

    // Normalize Fiscal Validity & Document Type
    if (parsed.tipo_documento === 'VOUCHER_POS') {
      parsed.tiene_validez_fiscal = false;
      parsed.iva = 0;
      parsed.igtf = 0;
      parsed.exento = parsed.total;
      parsed.base_imponible = parsed.total;
      if (!parsed.motivo_no_fiscal) {
        parsed.motivo_no_fiscal = 'Voucher de punto de venta bancario (sin factura fiscal SENIAT)';
      }
    } else if (parsed.tiene_validez_fiscal === undefined || parsed.tiene_validez_fiscal === null) {
      parsed.tiene_validez_fiscal = true;
    }
    if (!parsed.tipo_documento) {
      parsed.tipo_documento = parsed.tiene_validez_fiscal ? 'FACTURA_FISCAL' : 'NOTA_ENTREGA';
    }

    return parsed;
  } catch (error: unknown) {
    const err = error as { status?: number; message?: string };
    console.error('❌ Error al procesar factura con Gemini AI:', error);

    if (
      err?.status === 503 ||
      err?.message?.includes('503') ||
      err?.message?.includes('high demand')
    ) {
      return 'ERROR_SATURACION';
    }

    return null;
  }
}

// Aplica correcciones sobre los datos mediante un mensaje de texto
export async function aplicarCorreccionConIA(datosPrevios: any, textoUsuario: string) {
  try {
    const model = genAI.getGenerativeModel({ model: 'gemini-3.5-flash-lite' });

    const prompt = `Tienes el siguiente JSON de un gasto detectado previamente:
${JSON.stringify(datosPrevios, null, 2)}

El usuario ha enviado el siguiente mensaje pidiendo una corrección o confirmación:
"${textoUsuario}"

Analiza el mensaje y devuelve ÚNICAMENTE un objeto JSON válido actualizado con los cambios aplicados. 
Si el usuario modificó el monto, el comercio, la moneda, la fecha o el concepto, actualízalo. Conserva los campos que no hayan sido modificados.`;

    const result = await model.generateContent(prompt);
    const responseText = result.response.text();
    const jsonLimpio = responseText.replace(/```json|```/g, '').trim();

    return JSON.parse(jsonLimpio);
  } catch (error) {
    console.error('❌ Error al aplicar corrección con IA:', error);
    return datosPrevios;
  }
}

// Descarga el archivo de audio desde Meta y lo convierte a Base64
async function obtenerAudioMetaBuffer(audioId: string) {
  const token = (process.env.WHATSAPP_API_TOKEN || '').trim();

  const res = await fetch(`https://graph.facebook.com/v20.0/${audioId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json();

  if (!data || !data.url) {
    throw new Error('No se pudo obtener la URL del audio desde Meta.');
  }

  const audioRes = await fetch(data.url, {
    headers: { Authorization: `Bearer ${token}` },
  });

  const arrayBuffer = await audioRes.arrayBuffer();
  const base64Data = Buffer.from(arrayBuffer).toString('base64');

  return {
    inlineData: {
      data: base64Data,
      mimeType: data.mime_type || 'audio/ogg',
    },
  };
}

// Procesa una nota de voz para extraer instrucciones y aplicar correcciones
export async function aplicarCorreccionAudioConIA(datosPrevios: any, audioId: string) {
  try {
    const audioPart = await obtenerAudioMetaBuffer(audioId);
    const model = genAI.getGenerativeModel({ model: 'gemini-3.5-flash-lite' });

    const prompt = `Escucha esta nota de voz. El usuario está pidiendo una corrección o actualización sobre los siguientes datos de un gasto:
${JSON.stringify(datosPrevios, null, 2)}

Analiza lo que dice la nota de voz y devuelve ÚNICAMENTE un objeto JSON válido actualizado con los cambios solicitados.
Conserva los campos que no hayan sido mencionados o modificados.`;

    const result = await model.generateContent([prompt, audioPart]);
    const responseText = result.response.text();
    const jsonLimpio = responseText.replace(/```json|```/g, '').trim();

    return JSON.parse(jsonLimpio);
  } catch (error) {
    console.error('❌ Error al procesar audio con Gemini AI:', error);
    return datosPrevios;
  }
}

/**
 * @name uploadBufferToStorageWithRetry
 * @description [Business Logic]: Uploads a binary buffer to Supabase Storage with exponential
 * backoff retry. Protects against transient 504 Gateway Timeout, Kong proxy hiccups, and network latency.
 */
async function uploadBufferToStorageWithRetry(
  bucketName: string,
  fileName: string,
  buffer: Buffer,
  contentType: string,
  maxAttempts = 3
): Promise<string | null> {
  let attempt = 0;
  let delayMs = 1000;

  while (attempt < maxAttempts) {
    attempt++;
    try {
      const { error: uploadError } = await supabase.storage
        .from(bucketName)
        .upload(fileName, buffer, {
          contentType,
          upsert: true,
          duplex: 'half',
        });

      if (uploadError) {
        console.warn(`⚠️ Supabase Storage upload attempt ${attempt}/${maxAttempts} failed:`, uploadError.message || uploadError);
        if (attempt >= maxAttempts) {
          console.error(`❌ Final attempt failed uploading ${fileName} to bucket ${bucketName}:`, uploadError);
          return null;
        }
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        delayMs *= 2;
        continue;
      }

      const { data: urlData } = supabase.storage
        .from(bucketName)
        .getPublicUrl(fileName);

      return urlData.publicUrl;
    } catch (err: unknown) {
      console.warn(`⚠️ Exception on Supabase Storage upload attempt ${attempt}/${maxAttempts}:`, err);
      if (attempt >= maxAttempts) {
        console.error(`❌ All retry attempts failed for ${fileName}:`, err);
        return null;
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      delayMs *= 2;
    }
  }

  return null;
}

// Descarga la imagen de WhatsApp y la sube a Supabase Storage con reintentos
export async function guardarImagenEnSupabase(idImagen: string): Promise<string | null> {
  try {
    const token = (process.env.WHATSAPP_API_TOKEN || '').trim();

    const res = await fetch(`https://graph.facebook.com/v20.0/${idImagen}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json();

    if (!data || !data.url) {
      console.error('❌ No se pudo obtener la URL de la imagen de Meta:', data);
      return null;
    }

    const imageRes = await fetch(data.url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const arrayBuffer = await imageRes.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const mimeType = data.mime_type || 'image/jpeg';
    const extension = mimeType.split('/')[1] || 'jpg';
    const fileName = `recibo_${Date.now()}_${Math.random().toString(36).substring(7)}.${extension}`;

    return await uploadBufferToStorageWithRetry('comprobantes', fileName, buffer, mimeType);
  } catch (error) {
    console.error('❌ Error en guardarImagenEnSupabase:', error);
    return null;
  }
}

// --- FUNCIONES PARA SOPORTE DE ARCHIVOS PDF ---

/**
 * @name procesarFacturaPDFConIA
 * @description [Business Logic]: Processes a PDF invoice document through Gemini AI
 * with the same structured fiscal extraction as image processing. Downloads the PDF
 * from Meta's Graph API, converts to base64, and sends to Gemini with fiscal schema.
 */
export async function procesarFacturaPDFConIA(
  idDocumento: string
): Promise<GeminiFiscalExtraction | 'ERROR_SATURACION' | null> {
  try {
    const token = (process.env.WHATSAPP_API_TOKEN || '').trim();

    const resUrl = await fetch(`https://graph.facebook.com/v20.0/${idDocumento}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const dataUrl = await resUrl.json();

    if (!dataUrl || !dataUrl.url) {
      console.error('❌ No se obtuvo la URL del PDF desde Meta');
      return null;
    }

    const pdfRes = await fetch(dataUrl.url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const arrayBuffer = await pdfRes.arrayBuffer();
    const base64PDF = Buffer.from(arrayBuffer).toString('base64');

    const model = genAI.getGenerativeModel({
      model: 'gemini-3.5-flash-lite',
      systemInstruction: FISCAL_SYSTEM_PROMPT,
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: FISCAL_RESPONSE_SCHEMA,
      },
    });

    const prompt = `Analiza este documento PDF de factura y extrae toda la información financiera según las reglas de extracción fiscal indicadas.`;

    const result = await model.generateContent([
      prompt,
      {
        inlineData: {
          data: base64PDF,
          mimeType: 'application/pdf',
        },
      },
    ]);

    const responseText = result.response.text().trim();
    const parsed: GeminiFiscalExtraction = JSON.parse(responseText);

    // Normalize tasa_impresa: Gemini may return 0 instead of null
    if (parsed.tasa_impresa === 0) {
      parsed.tasa_impresa = null;
    }

    // Normalize US / Geographic fields
    if (parsed.subtotal_usd === undefined || parsed.subtotal_usd === null) {
      parsed.subtotal_usd = parsed.moneda === 'USD' ? parsed.total : 0;
    }
    if (parsed.sales_tax_usd === undefined || parsed.sales_tax_usd === null) {
      parsed.sales_tax_usd = 0;
    }
    if (parsed.propina_usd === undefined || parsed.propina_usd === null) {
      parsed.propina_usd = 0;
    }

    // Normalize Universal Multi-Jurisdiction tax fields
    if (parsed.subtotal_local === undefined || parsed.subtotal_local === null) {
      parsed.subtotal_local = parsed.base_imponible > 0 ? parsed.base_imponible : (parsed.subtotal_usd || parsed.total);
    }
    if (parsed.impuesto_local_monto === undefined || parsed.impuesto_local_monto === null) {
      parsed.impuesto_local_monto = parsed.iva > 0 ? parsed.iva : (parsed.sales_tax_usd || 0);
    }
    if (parsed.tasa_impuesto_aplicada === undefined || parsed.tasa_impuesto_aplicada === null) {
      parsed.tasa_impuesto_aplicada = 0;
    }

    // Normalize Fiscal Validity & Document Type
    if (parsed.tipo_documento === 'VOUCHER_POS') {
      parsed.tiene_validez_fiscal = false;
      parsed.iva = 0;
      parsed.igtf = 0;
      parsed.exento = parsed.total;
      parsed.base_imponible = parsed.total;
      if (!parsed.motivo_no_fiscal) {
        parsed.motivo_no_fiscal = 'Voucher de punto de venta bancario (sin factura fiscal SENIAT)';
      }
    } else if (parsed.tiene_validez_fiscal === undefined || parsed.tiene_validez_fiscal === null) {
      parsed.tiene_validez_fiscal = true;
    }
    if (!parsed.tipo_documento) {
      parsed.tipo_documento = parsed.tiene_validez_fiscal ? 'FACTURA_FISCAL' : 'NOTA_ENTREGA';
    }

    return parsed;
  } catch (error: unknown) {
    const err = error as { status?: number; message?: string };
    console.error('❌ Error procesando PDF con Gemini AI:', error);

    if (
      err?.status === 503 ||
      err?.message?.includes('503') ||
      err?.message?.includes('high demand')
    ) {
      return 'ERROR_SATURACION';
    }

    return null;
  }
}

// Descarga un archivo PDF de WhatsApp y lo sube a Supabase Storage con reintentos
export async function guardarPDFEnSupabase(idDocumento: string): Promise<string | null> {
  try {
    const token = (process.env.WHATSAPP_API_TOKEN || '').trim();

    const res = await fetch(`https://graph.facebook.com/v20.0/${idDocumento}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json();

    if (!data || !data.url) return null;

    const pdfRes = await fetch(data.url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const arrayBuffer = await pdfRes.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const fileName = `recibo_${Date.now()}_${Math.random().toString(36).substring(7)}.pdf`;

    return await uploadBufferToStorageWithRetry('comprobantes', fileName, buffer, 'application/pdf');
  } catch (error) {
    console.error('❌ Error guardando PDF en Supabase:', error);
    return null;
  }
}

// Función auxiliar para generar Hash SHA-256 de un Buffer
export function calcularHashBuffer(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

// Verifica el nivel de duplicidad (1. Hash idéntico o 2. Datos coincidentes)
export async function verificarGastoDuplicado(
  empresaId: string,
  comercio: string | null,
  monto: number | null,
  fecha: string | null,
  hashArchivo?: string | null
): Promise<{
  esHashDuplicado: boolean;
  esDatosCoincidentes: boolean;
  mensajeBloqueo?: string;
  mensajeAlerta?: string;
}> {
  if (!empresaId) return { esHashDuplicado: false, esDatosCoincidentes: false };

  try {
    // 1. NIVEL 1: Verificación por Hash exacto del archivo
    if (hashArchivo) {
      const { data: coincidenciaHash } = await supabase
        .from('gastos')
        .select('id')
        .eq('empresa_id', empresaId)
        .eq('hash_comprobante', hashArchivo)
        .neq('estado', 'RECHAZADO');

      if (coincidenciaHash && coincidenciaHash.length > 0) {
        return {
          esHashDuplicado: true,
          esDatosCoincidentes: false,
          mensajeBloqueo: `⛔ *REGISTRO BLOQUEADO POR ARCHIVO DUPLICADO*\n\nEsta foto o documento es exactamente idéntico a un comprobante que ya existe en el sistema.\n\nNo es posible subir la misma foto dos veces.`,
        };
      }
    }

    // 2. NIVEL 2: Verificación por coincidencia de datos (Monto + Fecha + Comercio)
    if (monto && fecha) {
      let query = supabase
        .from('gastos')
        .select('id')
        .eq('empresa_id', empresaId)
        .eq('monto', monto)
        .eq('fecha_gasto', fecha)
        .neq('estado', 'RECHAZADO');

      if (comercio) {
        query = query.ilike('comercio', `%${comercio.trim()}%`);
      }

      const { data: coincidenciaDatos } = await query;

      if (coincidenciaDatos && coincidenciaDatos.length > 0) {
        return {
          esHashDuplicado: false,
          esDatosCoincidentes: true,
          mensajeAlerta: `⚠️ *POSIBLE COINCIDENCIA DE FACTURA*\n\nYa existe un gasto registrado con el mismo comercio (*${comercio || 'No detectado'}*), monto (*${monto}*) y fecha (*${fecha}*).\n\n_Puedes continuar con la asignación, pero el gasto se guardará bajo estado 'EN REVISIÓN' para verificación del administrador._`,
        };
      }
    }

    return { esHashDuplicado: false, esDatosCoincidentes: false };
  } catch (err) {
    console.error('❌ Error en verificarGastoDuplicado:', err);
    return { esHashDuplicado: false, esDatosCoincidentes: false };
  }
}