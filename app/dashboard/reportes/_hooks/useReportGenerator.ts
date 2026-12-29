'use client';

/**
 * @file useReportGenerator.ts
 * @description [Business Logic Hook]: Coordinates the client-side lifecycle for generating,
 * downloading, and re-exporting accounting reports in Excel (.xlsx) format via the dedicated
 * binary Route Handler (`/api/reportes/export`).
 */

import { useState, useCallback } from 'react';
import type {
  ExportReportResult,
  ReportFilters,
  ReportHistoryItem,
} from '@/lib/types/reportes';

export interface UseReportGeneratorReturn {
  filters: ReportFilters;
  format: 'XLSX' | 'PDF';
  isGenerating: boolean;
  errorMessage: string | null;
  lastResult: ExportReportResult | null;
  setFormat: (fmt: 'XLSX' | 'PDF') => void;
  updateFilter: <K extends keyof ReportFilters>(key: K, value: ReportFilters[K]) => void;
  resetFilters: () => void;
  handleExport: (customFilters?: ReportFilters) => Promise<ExportReportResult | null>;
  clearNotifications: () => void;
}

const DEFAULT_FILTERS: ReportFilters = {
  dateFrom: '',
  dateTo: '',
  currency: 'ALL',
  projectId: 'ALL',
  employeeId: 'ALL',
  expenseType: 'ALL',
};

interface ReportMetaHeaderPayload {
  filename?: string;
  totalCount?: number;
  totalUsd?: number;
  detectedCurrencies?: string[];
  historyItem?: ReportHistoryItem | null;
}

/**
 * @name triggerBinaryBlobDownload
 * @description [Utility]: Triggers an immediate browser download from a binary `Blob` without
 * intermediate Base64 encoding overhead.
 */
function triggerBinaryBlobDownload(blob: Blob, filename: string): void {
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();

  setTimeout(() => {
    document.body.removeChild(link);
    window.URL.revokeObjectURL(url);
  }, 250);
}

function parseFilenameFromContentDisposition(headerValue: string | null): string | null {
  if (!headerValue) return null;
  const match = /filename="([^"]+)"/.exec(headerValue);
  return match?.[1] || null;
}

function parseReportMetaHeader(headerValue: string | null): ReportMetaHeaderPayload | null {
  if (!headerValue) return null;
  try {
    return JSON.parse(decodeURIComponent(headerValue)) as ReportMetaHeaderPayload;
  } catch {
    return null;
  }
}

/**
 * @name useReportGenerator
 * @description [Custom Hook]: Manages filtering state, streaming `.xlsx` API requests,
 * error normalization, and browser file downloads.
 */
export function useReportGenerator(): UseReportGeneratorReturn {
  const [filters, setFilters] = useState<ReportFilters>(DEFAULT_FILTERS);
  const [format, setFormat] = useState<'XLSX' | 'PDF'>('XLSX');
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<ExportReportResult | null>(null);

  const updateFilter = useCallback(
    <K extends keyof ReportFilters>(key: K, value: ReportFilters[K]) => {
      setFilters((prev) => ({
        ...prev,
        [key]: value,
        ...(key === 'expenseType' && value === 'REEMBOLSOS' ? { projectId: 'ALL' } : {}),
      }));
      setErrorMessage(null);
      setLastResult(null);
    },
    []
  );

  const resetFilters = useCallback(() => {
    setFilters(DEFAULT_FILTERS);
    setErrorMessage(null);
    setLastResult(null);
  }, []);

  const clearNotifications = useCallback(() => {
    setErrorMessage(null);
    setLastResult(null);
  }, []);

  const handleExport = useCallback(
    async (overrideFilters?: ReportFilters): Promise<ExportReportResult | null> => {
      setIsGenerating(true);
      setErrorMessage(null);
      setLastResult(null);

      try {
        const activeFilters = overrideFilters || filters;
        const response = await fetch('/api/reportes/export', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            Accept:
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/json',
          },
          body: JSON.stringify(activeFilters),
        });

        const contentType = (response.headers.get('content-type') || '').toLowerCase();

        if (!response.ok) {
          let errorText = 'Ocurrió un error al generar el archivo del reporte.';
          if (contentType.includes('application/json')) {
            try {
              const payload = (await response.json()) as { error?: string };
              if (payload?.error) errorText = payload.error;
            } catch {
              // Keep fallback message
            }
          } else if (response.status === 401) {
            errorText = 'Tu sesión expiró. Recarga la página e inicia sesión nuevamente.';
          }
          setErrorMessage(errorText);
          setIsGenerating(false);
          return null;
        }

        // Guard against unexpected HTML redirects (e.g., expired session redirected to /login)
        if (contentType.includes('text/html')) {
          setErrorMessage(
            'Tu sesión expiró. Por favor recarga la página o inicia sesión nuevamente.'
          );
          setIsGenerating(false);
          return null;
        }

        const blob = await response.blob();
        const meta = parseReportMetaHeader(response.headers.get('x-report-meta'));
        const filename =
          meta?.filename ||
          parseFilenameFromContentDisposition(response.headers.get('content-disposition')) ||
          `Reporte_Rendy_${new Date().toISOString().slice(0, 10)}.xlsx`;

        triggerBinaryBlobDownload(blob, filename);

        const result: ExportReportResult = {
          success: true,
          filename,
          totalCount: meta?.totalCount,
          totalUsd: meta?.totalUsd,
          detectedCurrencies: meta?.detectedCurrencies,
          historyItem: meta?.historyItem ?? undefined,
        };

        setLastResult(result);
        setIsGenerating(false);
        return result;
      } catch (err) {
        console.error('❌ [useReportGenerator] Export failure:', err);
        setErrorMessage(
          err instanceof Error ? err.message : 'Error inesperado de comunicación con el servidor.'
        );
        setIsGenerating(false);
        return null;
      }
    },
    [filters]
  );

  return {
    filters,
    format,
    isGenerating,
    errorMessage,
    lastResult,
    setFormat,
    updateFilter,
    resetFilters,
    handleExport,
    clearNotifications,
  };
}
