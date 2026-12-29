'use client';

/**
 * @file PaymentMethodModals.tsx
 * @description [UI Components]: Accessible dark modals aligned with Stitch design tokens
 * for creating corporate payment methods (with visual icon picker + collaborator assignment)
 * and managing collaborator assignments on existing payment methods.
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CreditCard,
  Loader2,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { useEscapeClose } from '@/lib/hooks/use-escape-close';
import {
  formatPhoneDisplay,
  PAYMENT_METHOD_ICON_OPTIONS,
  type Metodo,
  type PaymentMethodIconKey,
  type Usuario,
} from './types';
import {
  MultiSelectDropdown,
  SelectedUserChips,
  type MultiSelectOption,
} from './UserMultiSelect';
import { PaymentMethodGlyph, resolvePaymentMethodVisual } from './PaymentMethodIcon';

export interface CreatePaymentMethodFormPayload {
  nombre: string;
  icono: PaymentMethodIconKey;
  usuarioIds: string[];
}

/**
 * @name ModalNuevoMetodoPago
 * @description [Business Logic]: Stitch dark modal allowing ADMIN users to register a corporate
 * payment method, pick a representative visual icon, and assign active tenant collaborators.
 */
export function ModalNuevoMetodoPago({
  isOpen,
  onClose,
  usuarios,
  isSubmitting,
  onSubmit,
}: {
  isOpen: boolean;
  onClose: () => void;
  usuarios: Usuario[];
  isSubmitting: boolean;
  onSubmit: (payload: CreatePaymentMethodFormPayload) => Promise<boolean>;
}) {
  const [nombre, setNombre] = useState('');
  const [icono, setIcono] = useState<PaymentMethodIconKey>('credit-card');
  const [usuarioIds, setUsuarioIds] = useState<string[]>([]);
  const [validationError, setValidationError] = useState<string | null>(null);

  const activeUsers = useMemo(
    () => usuarios.filter((u) => u.activo !== false),
    [usuarios]
  );

  const resetForm = () => {
    setNombre('');
    setIcono('credit-card');
    setUsuarioIds([]);
    setValidationError(null);
  };

  const handleClose = () => {
    if (isSubmitting) return;
    resetForm();
    onClose();
  };

  useEscapeClose(handleClose, isOpen);

  if (!isOpen) return null;

  const toggleUser = (userId: string) => {
    setUsuarioIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]
    );
  };

  const handleFormSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setValidationError(null);

    if (!nombre.trim()) {
      setValidationError('El nombre del método de pago es obligatorio.');
      return;
    }

    const ok = await onSubmit({
      nombre: nombre.trim(),
      icono,
      usuarioIds,
    });

    if (ok) {
      resetForm();
      onClose();
    }
  };

  const userOptions: MultiSelectOption[] = activeUsers.map((u) => ({
    value: u.id,
    label: u.nombre,
    sublabel: u.email || (u.telefono_whatsapp ? formatPhoneDisplay(u.telefono_whatsapp) : undefined),
  }));

  const selectedIconMeta =
    PAYMENT_METHOD_ICON_OPTIONS.find((opt) => opt.id === icono) ??
    PAYMENT_METHOD_ICON_OPTIONS[0];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-nuevo-metodo-title"
      className="fixed inset-0 bg-black/75 backdrop-blur-sm flex items-center justify-center z-50 p-4 overflow-y-auto"
      onClick={handleClose}
    >
      <div
        className="w-full max-w-lg bg-[#11171a] border border-surface-container-highest/30 rounded-2xl shadow-2xl overflow-visible my-8"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-surface-container-highest/25 flex items-center justify-between bg-surface-container-low/80 rounded-t-2xl">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-primary/15 text-primary flex items-center justify-center shrink-0">
              <CreditCard className="w-4 h-4" />
            </div>
            <div>
              <h2
                id="modal-nuevo-metodo-title"
                className="text-sm sm:text-base font-bold text-on-surface"
              >
                Crear Método de Pago
              </h2>
              <p className="text-[11px] text-on-surface-variant">
                Configura el nombre, ícono representativo y colaboradores autorizados.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={handleClose}
            aria-label="Cerrar modal"
            className="p-1.5 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleFormSubmit} className="p-5 flex flex-col gap-4">
          {validationError && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-error-container/20 text-error text-xs font-medium flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{validationError}</span>
            </div>
          )}

          {/* Nombre del método de pago */}
          <div>
            <label
              htmlFor="metodo-modal-nombre"
              className="block text-xs font-semibold text-on-surface mb-1.5"
            >
              Nombre del método de pago *
            </label>
            <input
              id="metodo-modal-nombre"
              type="text"
              required
              maxLength={100}
              placeholder="Ej. Tarjeta de crédito, Efectivo, Tarjeta de débito, Tarjeta corporativa"
              value={nombre}
              onChange={(e) => setNombre(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-lowest border border-surface-container-highest/30 text-xs sm:text-sm text-on-surface placeholder:text-outline focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </div>

          {/* Selector visual de ícono */}
          <div className="p-3.5 rounded-xl bg-surface-container/60 flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-on-surface flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-primary" />
                <span>Ícono representativo</span>
              </span>
              <span className="text-[11px] font-medium text-primary truncate">
                {selectedIconMeta.label}
              </span>
            </div>

            <div
              role="radiogroup"
              aria-label="Seleccionar ícono del método de pago"
              className="grid grid-cols-2 sm:grid-cols-4 gap-2"
            >
              {PAYMENT_METHOD_ICON_OPTIONS.map((opt) => {
                const isSelected = icono === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    onClick={() => setIcono(opt.id)}
                    className={`relative p-2.5 rounded-xl border text-left flex flex-col items-center justify-center gap-1.5 transition-all cursor-pointer ${
                      isSelected
                        ? 'bg-primary/15 border-primary text-primary shadow-[0_0_14px_rgba(0,229,153,0.18)]'
                        : 'bg-surface-container-lowest border-surface-container-highest/25 text-on-surface-variant hover:text-on-surface hover:border-surface-container-highest/60'
                    }`}
                  >
                    {isSelected && (
                      <span className="absolute top-1.5 right-1.5 w-3.5 h-3.5 rounded-full bg-primary text-on-primary-container flex items-center justify-center">
                        <Check className="w-2.5 h-2.5 stroke-[3]" />
                      </span>
                    )}
                    <div
                      className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                        isSelected
                          ? 'bg-primary/20 text-primary'
                          : `bg-surface-container ${opt.accentClass}`
                      }`}
                    >
                      <PaymentMethodGlyph iconKey={opt.id} className="w-4 h-4" />
                    </div>
                    <span className="text-[11px] font-semibold truncate w-full text-center">
                      {opt.shortLabel}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Usuarios asignados */}
          <div>
            <MultiSelectDropdown
              id="metodo-modal-usuarios"
              label="Usuarios asignados"
              icon={Users}
              placeholder="Seleccionar colaboradores de la organización…"
              options={userOptions}
              selectedValues={usuarioIds}
              onToggle={toggleUser}
              searchable
              searchPlaceholder="Filtrar por nombre o email…"
              emptyText="No hay colaboradores activos disponibles."
              helperText={`${usuarioIds.length} asignado${usuarioIds.length === 1 ? '' : 's'}`}
            />
            <SelectedUserChips
              users={activeUsers}
              selectedIds={usuarioIds}
              onRemove={toggleUser}
            />
          </div>

          {/* Footer Actions */}
          <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-surface-container-highest/20">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={handleClose}
              className="px-4 py-2 rounded-xl bg-surface-container text-xs font-semibold text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-5 py-2.5 rounded-full bg-primary-container hover:bg-primary-fixed text-on-primary-container text-xs font-bold inline-flex items-center gap-1.5 shadow-[0_0_20px_rgba(0,229,153,0.25)] transition-colors cursor-pointer disabled:opacity-50"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Creando…</span>
                </>
              ) : (
                <span>Crear Método de Pago</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/**
 * @name ModalGestionarUsuariosMetodo
 * @description [Business Logic]: Compact Stitch modal allowing ADMIN users to assign
 * or update active organization collaborators linked to an existing corporate payment method.
 */
export function ModalGestionarUsuariosMetodo({
  metodo,
  usuarios,
  isSubmitting,
  onClose,
  onSubmit,
}: {
  metodo: Metodo | null;
  usuarios: Usuario[];
  isSubmitting: boolean;
  onClose: () => void;
  onSubmit: (metodoPagoId: string, usuarioIds: string[]) => Promise<boolean>;
}) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const activeUsers = useMemo(
    () => usuarios.filter((u) => u.activo !== false),
    [usuarios]
  );

  useEffect(() => {
    if (metodo) {
      setSelectedIds((metodo.participantes ?? []).map((p) => p.id));
    }
  }, [metodo]);

  const handleClose = () => {
    if (isSubmitting) return;
    onClose();
  };

  useEscapeClose(handleClose, metodo !== null);

  if (!metodo) return null;

  const toggleUser = (userId: string) => {
    setSelectedIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]
    );
  };

  const userOptions: MultiSelectOption[] = activeUsers.map((u) => ({
    value: u.id,
    label: u.nombre,
    sublabel: u.email || (u.telefono_whatsapp ? formatPhoneDisplay(u.telefono_whatsapp) : undefined),
  }));

  const visual = resolvePaymentMethodVisual(metodo.nombre, metodo.icono);
  const VisualIcon = visual.Icon;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-gestionar-usuarios-metodo-title"
      className="fixed inset-0 bg-black/75 backdrop-blur-sm flex items-center justify-center z-50 p-4 overflow-y-auto"
      onClick={handleClose}
    >
      <div
        className="w-full max-w-md bg-[#11171a] border border-surface-container-highest/30 rounded-2xl shadow-2xl overflow-visible my-8"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-surface-container-highest/25 flex items-center justify-between bg-surface-container-low/80 rounded-t-2xl">
          <div className="flex items-center gap-3 min-w-0">
            <div className={`w-9 h-9 rounded-xl bg-surface-container-high flex items-center justify-center shrink-0 ${visual.colorClass}`}>
              <VisualIcon className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="modal-gestionar-usuarios-metodo-title"
                className="text-sm sm:text-base font-bold text-on-surface truncate"
              >
                Usuarios · {metodo.nombre}
              </h2>
              <p className="text-[11px] text-on-surface-variant truncate">
                Solo los colaboradores asignados verán este método de pago.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={handleClose}
            aria-label="Cerrar modal"
            className="p-1.5 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const ok = await onSubmit(metodo.id, selectedIds);
            if (ok) onClose();
          }}
          className="p-5 flex flex-col gap-4"
        >
          <div>
            <MultiSelectDropdown
              id="gestionar-usuarios-metodo-dropdown"
              label="Colaboradores asignados"
              icon={Users}
              placeholder="Seleccionar colaboradores activos…"
              options={userOptions}
              selectedValues={selectedIds}
              onToggle={toggleUser}
              searchable
              searchPlaceholder="Buscar colaborador…"
              emptyText="No hay colaboradores activos en la organización."
              helperText={`${selectedIds.length} seleccionado${selectedIds.length === 1 ? '' : 's'}`}
            />
            <SelectedUserChips
              users={activeUsers}
              selectedIds={selectedIds}
              onRemove={toggleUser}
            />
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-surface-container-highest/20">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={handleClose}
              className="px-4 py-2 rounded-xl bg-surface-container text-xs font-semibold text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-5 py-2.5 rounded-full bg-primary-container hover:bg-primary-fixed text-on-primary-container text-xs font-bold inline-flex items-center gap-1.5 shadow-[0_0_18px_rgba(0,229,153,0.25)] transition-colors cursor-pointer disabled:opacity-50"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Guardando…</span>
                </>
              ) : (
                <span>Guardar Cambios</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
