'use client';

/**
 * @name ModalAprobarParcialReembolso
 * @description [UI Component]: Stitch dark modal enabling authorized administrators to approve
 * a partial reimbursement payout strictly lower than the requested invoice amount along with
 * a mandatory policy/audit reason visible to the employee.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Coins, Loader2, X } from 'lucide-react';
import { useEscapeClose } from '@/lib/hooks/use-escape-close';
import type { ReembolsoItem } from '@/lib/types/reembolsos';

interface ModalAprobarParcialReembolsoProps {
  item: ReembolsoItem | null;
  isPending: boolean;
  onClose: () => void;
  onConfirm: (payload: { montoAprobadoUsd: number; motivo: string }) => void;
}

function formatUsd(amount: number): string {
  return Number(amount || 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatLocal(amount: number): string {
  return Number(amount || 0).toLocaleString('es-VE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function ModalAprobarParcialReembolso({
  item,
  isPending,
  onClose,
  onConfirm,
}: ModalAprobarParcialReembolsoProps) {
  const [montoInput, setMontoInput] = useState('');
  const [motivo, setMotivo] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const requestedUsd = Number(Number(item?.monto_usd || 0).toFixed(2));
  const requestedOriginal = Number(Number(item?.monto || item?.monto_ves || 0).toFixed(2));
  const moneda = (item?.moneda || 'USD').toUpperCase();
  const tasa = Number(item?.tasa_cambio || 0);

  useEffect(() => {
    if (item) {
      // Suggest a sensible initial figure below total (or clear if tiny) so approver edits easily
      const initialSuggested =
        requestedUsd > 1 ? Math.max(0.01, Number((requestedUsd * 0.5).toFixed(2))) : '';
      setMontoInput(initialSuggested !== '' ? String(initialSuggested) : '');
      setMotivo('');
      setErrorMsg(null);
    }
  }, [item, requestedUsd]);

  const handleClose = useCallback(() => {
    if (isPending) return;
    setErrorMsg(null);
    onClose();
  }, [isPending, onClose]);

  useEscapeClose(handleClose, item !== null);

  const parsedAmount = useMemo(() => {
    const cleaned = montoInput.replace(',', '.').trim();
    const num = Number(cleaned);
    return Number.isFinite(num) ? Number(num.toFixed(2)) : NaN;
  }, [montoInput]);

  const nonCoveredUsd = useMemo(() => {
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0 || parsedAmount >= requestedUsd) {
      return null;
    }
    return Number((requestedUsd - parsedAmount).toFixed(2));
  }, [parsedAmount, requestedUsd]);

  const equivOriginalAmount = useMemo(() => {
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0 || moneda === 'USD') {
      return null;
    }
    if (tasa > 0) {
      return Number((parsedAmount * tasa).toFixed(2));
    }
    if (requestedUsd > 0 && requestedOriginal > 0) {
      return Number(((parsedAmount / requestedUsd) * requestedOriginal).toFixed(2));
    }
    return null;
  }, [parsedAmount, moneda, tasa, requestedUsd, requestedOriginal]);

  if (!item) return null;

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setErrorMsg('Ingresa un monto numérico válido mayor a $0.00 USD.');
      return;
    }

    if (parsedAmount >= requestedUsd) {
      setErrorMsg(
        `El monto aprobado debe ser estrictamente menor al solicitado ($${formatUsd(requestedUsd)} USD). Para aprobar el 100%, selecciona "Aprobar Total".`
      );
      return;
    }

    const cleanReason = motivo.trim();
    if (cleanReason.length < 3) {
      setErrorMsg(
        'Debes indicar un motivo obligatorio (mínimo 3 caracteres) para informar al colaborador.'
      );
      return;
    }

    onConfirm({
      montoAprobadoUsd: parsedAmount,
      motivo: cleanReason,
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-aprobar-parcial-title"
      className="fixed inset-0 bg-black/75 backdrop-blur-sm flex items-center justify-center z-[250] p-4 overflow-y-auto"
      onClick={handleClose}
    >
      <div
        className="w-full max-w-lg bg-[#11171a] border border-surface-container-highest/30 rounded-2xl shadow-2xl overflow-hidden my-8"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-surface-container-highest/25 flex items-center justify-between bg-surface-container-low/80">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-tertiary-container/20 text-tertiary-fixed-dim flex items-center justify-center shrink-0">
              <Coins className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="modal-aprobar-parcial-title"
                className="text-sm sm:text-base font-bold text-on-surface truncate"
              >
                Aprobar Parcialmente Reembolso
              </h2>
              <p className="text-[11px] text-on-surface-variant truncate">
                {item.usuario.nombre} · {item.comercio}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isPending}
            onClick={handleClose}
            aria-label="Cerrar modal"
            className="p-1.5 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-5 flex flex-col gap-4">
          {errorMsg && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-error-container/20 text-error text-xs font-medium flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Requested Reference Summary */}
          <div className="p-3.5 rounded-xl bg-surface-container-lowest border border-surface-container-highest/25 flex items-center justify-between gap-3 flex-wrap">
            <div className="flex flex-col">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-on-surface-variant">
                Monto Total Solicitado
              </span>
              <span className="text-base sm:text-lg font-bold font-mono text-on-surface">
                ${formatUsd(requestedUsd)} USD
              </span>
              {moneda !== 'USD' && (
                <span className="text-[11px] font-mono text-on-surface-variant">
                  Nominal: {formatLocal(requestedOriginal)} {moneda}
                  {tasa > 0 ? ` · Tasa ${formatLocal(tasa)}` : ''}
                </span>
              )}
            </div>
            <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-surface-container text-secondary">
              {item.categoria}
            </span>
          </div>

          {/* Partial Approved Amount */}
          <div>
            <label
              htmlFor="partial-approve-amount"
              className="block text-xs font-semibold text-on-surface mb-1.5"
            >
              Monto a aprobar (USD) *
            </label>
            <div className="relative">
              <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xs font-bold font-mono text-primary">
                $
              </span>
              <input
                id="partial-approve-amount"
                type="number"
                step="0.01"
                min="0.01"
                max={requestedUsd > 0.01 ? (requestedUsd - 0.01).toFixed(2) : undefined}
                required
                disabled={isPending}
                value={montoInput}
                onChange={(e) => setMontoInput(e.target.value)}
                placeholder={`Menor a ${formatUsd(requestedUsd)}`}
                className="w-full pl-8 pr-14 py-2.5 rounded-xl bg-surface-container-lowest border border-surface-container-highest/30 text-sm font-mono font-bold text-on-surface placeholder:text-outline focus:outline-none focus:ring-1 focus:ring-primary"
              />
              <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[11px] font-semibold text-on-surface-variant">
                USD
              </span>
            </div>

            {nonCoveredUsd !== null && (
              <div className="mt-2 p-2.5 rounded-xl bg-surface-container/60 flex items-center justify-between gap-2 text-[11px] flex-wrap">
                <span className="text-primary font-semibold font-mono">
                  Aprobado: ${formatUsd(parsedAmount)} USD
                  {equivOriginalAmount !== null
                    ? ` (≈ ${formatLocal(equivOriginalAmount)} ${moneda})`
                    : ''}
                </span>
                <span className="text-tertiary-fixed-dim font-medium font-mono">
                  No cubierto: -${formatUsd(nonCoveredUsd)} USD
                </span>
              </div>
            )}
          </div>

          {/* Mandatory Reason */}
          <div>
            <label
              htmlFor="partial-approve-reason"
              className="block text-xs font-semibold text-on-surface mb-1.5"
            >
              Motivo de aprobación parcial *
            </label>
            <textarea
              id="partial-approve-reason"
              rows={3}
              required
              maxLength={800}
              disabled={isPending}
              value={motivo}
              onChange={(e) => setMotivo(e.target.value)}
              placeholder="Ej. La política de la empresa únicamente acepta un límite de $100 para este concepto de pago de universidad."
              className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-lowest border border-surface-container-highest/30 text-xs sm:text-sm text-on-surface placeholder:text-outline focus:outline-none focus:ring-1 focus:ring-primary resize-y"
            />
            <span className="block text-[11px] text-on-surface-variant mt-1">
              Este motivo y el monto aprobado se mostrarán al colaborador y se enviarán por WhatsApp.
            </span>
          </div>

          {/* Footer Actions */}
          <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-surface-container-highest/20">
            <button
              type="button"
              disabled={isPending}
              onClick={handleClose}
              className="px-4 py-2 rounded-xl bg-surface-container text-xs font-semibold text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isPending}
              className="px-5 py-2.5 rounded-full bg-primary-container hover:bg-primary-fixed text-on-primary-container text-xs font-bold inline-flex items-center gap-1.5 shadow-[0_0_20px_rgba(0,229,153,0.25)] transition-colors cursor-pointer disabled:opacity-50"
            >
              {isPending ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Procesando…</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Confirmar Aprobación Parcial</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
