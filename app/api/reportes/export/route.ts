import { NextRequest, NextResponse } from 'next/server';
import { resolveAuthenticatedSession } from '@/lib/auth/session-context';
import { executeAccountingReportExport } from '@/lib/services/reportExport.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * @name POST /api/reportes/export
 * @description [Business Logic]: Streams the requested multi-currency Excel accounting report
 * (All, Expenses-only, or Reimbursements-only) directly as binary `.xlsx` bytes, enforcing
 * multi-tenant isolation, role scoping (`ADMIN` vs `EMPLOYEE`), and strict Zod validation.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await resolveAuthenticatedSession();
    if (!session) {
      return NextResponse.json(
        {
          error: 'Tu sesión expiró. Por favor recarga la página o inicia sesión nuevamente.',
          code: 'AUTH_ERROR',
          empty: false,
        },
        { status: 401 }
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        {
          error: 'El cuerpo de la solicitud de exportación no es JSON válido.',
          code: 'VALIDATION_ERROR',
          empty: false,
        },
        { status: 400 }
      );
    }

    const result = await executeAccountingReportExport(session, rawBody);

    if (!result.success || !result.buffer || !result.filename) {
      return NextResponse.json(
        {
          error: result.error || 'Ocurrió un error al generar el archivo Excel.',
          empty: Boolean(result.empty),
          code: result.code || 'VALIDATION_ERROR',
        },
        { status: result.statusCode || 400 }
      );
    }

    const safeFilename = result.filename.replace(/[^A-Za-z0-9._-]/g, '_');
    const metaPayload = encodeURIComponent(
      JSON.stringify({
        filename: safeFilename,
        totalCount: result.totalCount ?? 0,
        totalUsd: result.totalUsd ?? 0,
        detectedCurrencies: result.detectedCurrencies ?? [],
        historyItem: result.historyItem ?? null,
      })
    );

    return new NextResponse(Buffer.from(result.buffer), {
      status: 200,
      headers: {
        'Content-Type':
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${safeFilename}"`,
        'X-Report-Meta': metaPayload,
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    console.error('❌ [POST /api/reportes/export] Fatal export error:', error);
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : 'Error inesperado al generar el libro contable en Excel.',
      },
      { status: 500 }
    );
  }
}
