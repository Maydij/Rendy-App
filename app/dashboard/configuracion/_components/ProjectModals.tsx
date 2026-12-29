'use client';

/**
 * @file ProjectModals.tsx
 * @description [UI Components]: Accessible dark modals aligned with Stitch design tokens
 * for creating multi-currency cost-center projects and managing collaborator assignments.
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Coins,
  FolderPlus,
  Loader2,
  MapPin,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { useEscapeClose } from '@/lib/hooks/use-escape-close';
import {
  formatPhoneDisplay,
  formatProjectBudget,
  formatProjectCurrencies,
  PROJECT_COUNTRY_SUGGESTIONS,
  PROJECT_SUPPORTED_CURRENCIES,
  type ProjectCurrencyCode,
  type Proyecto,
  type Usuario,
} from './types';
import {
  MultiSelectDropdown,
  SelectedUserChips,
  type MultiSelectOption,
} from './UserMultiSelect';

export interface CreateProjectFormPayload {
  nombre: string;
  pais: string;
  ciudad: string;
  monedas: ProjectCurrencyCode[];
  usuarioIds: string[];
  presupuesto: number | null;
  monedaPresupuesto: ProjectCurrencyCode | null;
}

/**
 * @name ModalNuevoProyecto
 * @description [Business Logic]: Stitch dark modal enabling company ADMINs to register
 * a new project/cost center with execution country/city, multi-currency selection,
 * and active tenant collaborator assignments.
 */
export function ModalNuevoProyecto({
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
  onSubmit: (payload: CreateProjectFormPayload) => Promise<boolean>;
}) {
  const [nombre, setNombre] = useState('');
  const [paisSelection, setPaisSelection] = useState('');
  const [customPais, setCustomPais] = useState('');
  const [ciudad, setCiudad] = useState('');
  const [monedas, setMonedas] = useState<ProjectCurrencyCode[]>(['USD']);
  const [presupuestoInput, setPresupuestoInput] = useState('');
  const [monedaPresupuesto, setMonedaPresupuesto] =
    useState<ProjectCurrencyCode>('USD');
  const [usuarioIds, setUsuarioIds] = useState<string[]>([]);
  const [validationError, setValidationError] = useState<string | null>(null);

  const activeUsers = useMemo(
    () => usuarios.filter((u) => u.activo !== false),
    [usuarios]
  );

  // Keep budget currency aligned with project currencies when user toggles them
  useEffect(() => {
    if (monedas.length === 0) return;
    if (!monedas.includes(monedaPresupuesto)) {
      setMonedaPresupuesto(monedas.includes('USD') ? 'USD' : monedas[0]);
    }
  }, [monedas, monedaPresupuesto]);

  const resetForm = () => {
    setNombre('');
    setPaisSelection('');
    setCustomPais('');
    setCiudad('');
    setMonedas(['USD']);
    setPresupuestoInput('');
    setMonedaPresupuesto('USD');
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

  const resolvedPais =
    paisSelection === '__OTHER__' ? customPais.trim() : paisSelection.trim();

  const toggleCurrency = (code: string) => {
    const typed = code as ProjectCurrencyCode;
    setMonedas((prev) =>
      prev.includes(typed) ? prev.filter((item) => item !== typed) : [...prev, typed]
    );
  };

  const toggleUser = (userId: string) => {
    setUsuarioIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]
    );
  };

  const handleFormSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setValidationError(null);

    if (!nombre.trim()) {
      setValidationError('El nombre del proyecto es obligatorio.');
      return;
    }

    if (monedas.length === 0) {
      setValidationError('Debes seleccionar al menos una moneda para el proyecto.');
      return;
    }

    const trimmedBudget = presupuestoInput.trim();
    let parsedBudget: number | null = null;
    if (trimmedBudget !== '') {
      const numeric = Number(trimmedBudget);
      if (!Number.isFinite(numeric) || numeric <= 0) {
        setValidationError('El presupuesto debe ser un monto numérico mayor a 0.');
        return;
      }
      if (numeric > 999999999999.99) {
        setValidationError('El presupuesto excede el límite máximo permitido.');
        return;
      }
      parsedBudget = Number(numeric.toFixed(2));
    }

    const ok = await onSubmit({
      nombre: nombre.trim(),
      pais: resolvedPais,
      ciudad: ciudad.trim(),
      monedas,
      usuarioIds,
      presupuesto: parsedBudget,
      monedaPresupuesto: parsedBudget !== null ? monedaPresupuesto : null,
    });

    if (ok) {
      resetForm();
      onClose();
    }
  };

  const currencyOptions: MultiSelectOption[] = PROJECT_SUPPORTED_CURRENCIES.map((code) => ({
    value: code,
    label: code,
  }));

  const userOptions: MultiSelectOption[] = activeUsers.map((u) => ({
    value: u.id,
    label: u.nombre,
    sublabel: u.email || (u.telefono_whatsapp ? formatPhoneDisplay(u.telefono_whatsapp) : undefined),
  }));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-nuevo-proyecto-title"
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
              <FolderPlus className="w-4 h-4" />
            </div>
            <div>
              <h2
                id="modal-nuevo-proyecto-title"
                className="text-sm sm:text-base font-bold text-on-surface"
              >
                Crear Nuevo Proyecto
              </h2>
              <p className="text-[11px] text-on-surface-variant">
                Define ubicación, monedas permitidas y equipo participante.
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

        {/* Form Body */}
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

          {/* Nombre del Proyecto */}
          <div>
            <label
              htmlFor="proyecto-modal-nombre"
              className="block text-xs font-semibold text-on-surface mb-1.5"
            >
              Nombre del proyecto *
            </label>
            <input
              id="proyecto-modal-nombre"
              type="text"
              required
              maxLength={120}
              placeholder="Ej. Expansión Operativa Q3, Sede Caracas"
              value={nombre}
              onChange={(e) => setNombre(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-lowest border border-surface-container-highest/30 text-xs sm:text-sm text-on-surface placeholder:text-outline focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </div>

          {/* Lugar de Ejecución */}
          <div className="p-3.5 rounded-xl bg-surface-container/60 flex flex-col gap-3">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-on-surface">
              <MapPin className="w-3.5 h-3.5 text-primary" />
              <span>Lugar de ejecución</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="proyecto-modal-pais"
                  className="block text-[11px] font-medium text-on-surface-variant mb-1"
                >
                  País
                </label>
                <select
                  id="proyecto-modal-pais"
                  value={paisSelection}
                  onChange={(e) => setPaisSelection(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-surface-container-lowest border border-surface-container-highest/30 text-xs sm:text-sm text-on-surface [color-scheme:dark] focus:outline-none focus:ring-1 focus:ring-primary cursor-pointer"
                >
                  <option value="">Seleccionar país…</option>
                  {PROJECT_COUNTRY_SUGGESTIONS.map((country) => (
                    <option key={country} value={country}>
                      {country}
                    </option>
                  ))}
                  <option value="__OTHER__">Otro país…</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="proyecto-modal-ciudad"
                  className="block text-[11px] font-medium text-on-surface-variant mb-1"
                >
                  Ciudad
                </label>
                <input
                  id="proyecto-modal-ciudad"
                  type="text"
                  maxLength={80}
                  placeholder="Ej. Caracas, Dallas, Bogotá"
                  value={ciudad}
                  onChange={(e) => setCiudad(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-surface-container-lowest border border-surface-container-highest/30 text-xs sm:text-sm text-on-surface placeholder:text-outline focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>
            </div>

            {paisSelection === '__OTHER__' && (
              <div>
                <label
                  htmlFor="proyecto-modal-pais-custom"
                  className="block text-[11px] font-medium text-on-surface-variant mb-1"
                >
                  Especifica el país
                </label>
                <input
                  id="proyecto-modal-pais-custom"
                  type="text"
                  maxLength={80}
                  placeholder="Nombre del país"
                  value={customPais}
                  onChange={(e) => setCustomPais(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-surface-container-lowest border border-surface-container-highest/30 text-xs sm:text-sm text-on-surface placeholder:text-outline focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>
            )}
          </div>

          {/* Monedas del Proyecto */}
          <MultiSelectDropdown
            id="proyecto-modal-monedas"
            label="Monedas del proyecto *"
            icon={Coins}
            placeholder="Seleccionar monedas…"
            options={currencyOptions}
            selectedValues={monedas}
            onToggle={toggleCurrency}
            renderSummary={(selected) => formatProjectCurrencies(selected)}
            helperText={monedas.length > 0 ? formatProjectCurrencies(monedas) : 'Requerido'}
          />

          {/* Presupuesto Opcional del Proyecto */}
          <div className="p-3.5 rounded-xl bg-surface-container/60 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="proyecto-modal-presupuesto"
                className="flex items-center gap-1.5 text-xs font-semibold text-on-surface"
              >
                <Wallet className="w-3.5 h-3.5 text-primary" />
                <span>Presupuesto del proyecto</span>
              </label>
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-surface-container-highest text-on-surface-variant">
                Opcional · Sin límite por defecto
              </span>
            </div>

            <div className="flex items-center gap-2">
              <input
                id="proyecto-modal-presupuesto"
                type="number"
                step="0.01"
                min="0.01"
                inputMode="decimal"
                placeholder="Sin límite (dejar vacío si no aplica)"
                value={presupuestoInput}
                onChange={(e) => setPresupuestoInput(e.target.value)}
                className="flex-1 min-w-0 px-3.5 py-2 rounded-xl bg-surface-container-lowest border border-surface-container-highest/30 text-xs sm:text-sm text-on-surface placeholder:text-outline focus:outline-none focus:ring-1 focus:ring-primary font-mono"
              />
              <select
                id="proyecto-modal-presupuesto-moneda"
                aria-label="Moneda del presupuesto"
                disabled={monedas.length <= 1 || presupuestoInput.trim() === ''}
                value={monedaPresupuesto}
                onChange={(e) =>
                  setMonedaPresupuesto(e.target.value as ProjectCurrencyCode)
                }
                className="w-24 px-2.5 py-2 rounded-xl bg-surface-container-lowest border border-surface-container-highest/30 text-xs font-bold text-on-surface [color-scheme:dark] focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-60 cursor-pointer disabled:cursor-not-allowed shrink-0"
              >
                {(monedas.length > 0 ? monedas : ['USD']).map((cur) => (
                  <option key={cur} value={cur}>
                    {cur}
                  </option>
                ))}
              </select>
            </div>
            <p className="text-[11px] text-on-surface-variant">
              Si lo dejas vacío, el proyecto operará sin tope presupuestario.
            </p>
          </div>

          {/* Usuarios Participantes */}
          <div>
            <MultiSelectDropdown
              id="proyecto-modal-usuarios"
              label="Usuarios participantes"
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
                <span>Crear Proyecto</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/**
 * @name ModalGestionarUsuariosProyecto
 * @description [Business Logic]: Compact Stitch modal allowing ADMIN users to assign
 * or remove organization collaborators from an existing project at any time.
 */
export function ModalGestionarUsuariosProyecto({
  proyecto,
  usuarios,
  isSubmitting,
  onClose,
  onSubmit,
}: {
  proyecto: Proyecto | null;
  usuarios: Usuario[];
  isSubmitting: boolean;
  onClose: () => void;
  onSubmit: (proyectoId: string, usuarioIds: string[]) => Promise<boolean>;
}) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const activeUsers = useMemo(
    () => usuarios.filter((u) => u.activo !== false),
    [usuarios]
  );

  useEffect(() => {
    if (proyecto) {
      setSelectedIds((proyecto.participantes ?? []).map((p) => p.id));
    }
  }, [proyecto]);

  const handleClose = () => {
    if (isSubmitting) return;
    onClose();
  };

  useEscapeClose(handleClose, proyecto !== null);

  if (!proyecto) return null;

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

  const locationLabel = [proyecto.ciudad, proyecto.pais].filter(Boolean).join(', ');

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-gestionar-usuarios-title"
      className="fixed inset-0 bg-black/75 backdrop-blur-sm flex items-center justify-center z-50 p-4 overflow-y-auto"
      onClick={handleClose}
    >
      <div
        className="w-full max-w-md bg-[#11171a] border border-surface-container-highest/30 rounded-2xl shadow-2xl overflow-visible my-8"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-surface-container-highest/25 flex items-center justify-between bg-surface-container-low/80 rounded-t-2xl">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-primary/15 text-primary flex items-center justify-center shrink-0">
              <Users className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="modal-gestionar-usuarios-title"
                className="text-sm sm:text-base font-bold text-on-surface truncate"
              >
                Participantes · {proyecto.nombre}
              </h2>
              <p className="text-[11px] text-on-surface-variant truncate">
                {locationLabel ? `${locationLabel} · ` : ''}
                {formatProjectCurrencies(proyecto.monedas)}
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
            const ok = await onSubmit(proyecto.id, selectedIds);
            if (ok) onClose();
          }}
          className="p-5 flex flex-col gap-4"
        >
          <div>
            <MultiSelectDropdown
              id="gestionar-usuarios-dropdown"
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

/**
 * @name ModalPresupuestoProyecto
 * @description [Business Logic]: Compact Stitch modal enabling company ADMINs to assign,
 * edit, or clear (unlimited) the optional budget on an existing project.
 */
export function ModalPresupuestoProyecto({
  proyecto,
  isSubmitting,
  onClose,
  onSubmit,
}: {
  proyecto: Proyecto | null;
  isSubmitting: boolean;
  onClose: () => void;
  onSubmit: (
    proyectoId: string,
    presupuesto: number | null,
    monedaPresupuesto: ProjectCurrencyCode | null
  ) => Promise<boolean>;
}) {
  const [amountInput, setAmountInput] = useState('');
  const [currency, setCurrency] = useState<ProjectCurrencyCode>('USD');
  const [validationError, setValidationError] = useState<string | null>(null);

  const availableCurrencies = useMemo<ProjectCurrencyCode[]>(() => {
    const raw = (proyecto?.monedas ?? []).filter((c): c is ProjectCurrencyCode =>
      (PROJECT_SUPPORTED_CURRENCIES as readonly string[]).includes(c)
    );
    return raw.length > 0 ? raw : ['USD'];
  }, [proyecto?.monedas]);

  useEffect(() => {
    if (!proyecto) return;
    setAmountInput(
      proyecto.presupuesto != null && proyecto.presupuesto > 0
        ? String(proyecto.presupuesto)
        : ''
    );
    const preferred = proyecto.moneda_presupuesto as ProjectCurrencyCode | undefined;
    if (preferred && availableCurrencies.includes(preferred)) {
      setCurrency(preferred);
    } else {
      setCurrency(
        availableCurrencies.includes('USD') ? 'USD' : availableCurrencies[0]
      );
    }
    setValidationError(null);
  }, [proyecto, availableCurrencies]);

  const handleClose = () => {
    if (isSubmitting) return;
    setValidationError(null);
    onClose();
  };

  useEscapeClose(handleClose, proyecto !== null);

  if (!proyecto) return null;

  const locationLabel = [proyecto.ciudad, proyecto.pais].filter(Boolean).join(', ');
  const currentBudgetText = formatProjectBudget(
    proyecto.presupuesto,
    proyecto.moneda_presupuesto || availableCurrencies[0]
  );

  const handleSave = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setValidationError(null);

    const trimmed = amountInput.trim();
    if (trimmed === '') {
      const ok = await onSubmit(proyecto.id, null, null);
      if (ok) onClose();
      return;
    }

    const numeric = Number(trimmed);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      setValidationError('Ingresa un monto numérico mayor a 0 o deja vacío para sin límite.');
      return;
    }
    if (numeric > 999999999999.99) {
      setValidationError('El presupuesto excede el límite máximo permitido.');
      return;
    }

    const ok = await onSubmit(proyecto.id, Number(numeric.toFixed(2)), currency);
    if (ok) onClose();
  };

  const handleClearLimit = async () => {
    setValidationError(null);
    const ok = await onSubmit(proyecto.id, null, null);
    if (ok) onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-presupuesto-proyecto-title"
      className="fixed inset-0 bg-black/75 backdrop-blur-sm flex items-center justify-center z-50 p-4 overflow-y-auto"
      onClick={handleClose}
    >
      <div
        className="w-full max-w-md bg-[#11171a] border border-surface-container-highest/30 rounded-2xl shadow-2xl overflow-hidden my-8"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-surface-container-highest/25 flex items-center justify-between bg-surface-container-low/80">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-primary/15 text-primary flex items-center justify-center shrink-0">
              <Wallet className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="modal-presupuesto-proyecto-title"
                className="text-sm sm:text-base font-bold text-on-surface truncate"
              >
                Presupuesto · {proyecto.nombre}
              </h2>
              <p className="text-[11px] text-on-surface-variant truncate">
                {locationLabel ? `${locationLabel} · ` : ''}
                Actual: {currentBudgetText}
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

        <form onSubmit={handleSave} className="p-5 flex flex-col gap-4">
          {validationError && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-error-container/20 text-error text-xs font-medium flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{validationError}</span>
            </div>
          )}

          <div className="flex flex-col gap-2">
            <label
              htmlFor="proyecto-budget-amount"
              className="text-xs font-semibold text-on-surface"
            >
              Monto del presupuesto (Opcional)
            </label>
            <div className="flex items-center gap-2">
              <input
                id="proyecto-budget-amount"
                type="number"
                step="0.01"
                min="0.01"
                inputMode="decimal"
                placeholder="Ej. 5000.00 (vacío = sin límite)"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl bg-surface-container-lowest border border-surface-container-highest/30 text-xs sm:text-sm text-on-surface placeholder:text-outline focus:outline-none focus:ring-1 focus:ring-primary font-mono"
              />
              <select
                id="proyecto-budget-currency"
                aria-label="Moneda del presupuesto"
                disabled={availableCurrencies.length <= 1}
                value={currency}
                onChange={(e) => setCurrency(e.target.value as ProjectCurrencyCode)}
                className="w-24 px-2.5 py-2.5 rounded-xl bg-surface-container-lowest border border-surface-container-highest/30 text-xs font-bold text-on-surface [color-scheme:dark] focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-60 cursor-pointer disabled:cursor-not-allowed shrink-0"
              >
                {availableCurrencies.map((cur) => (
                  <option key={cur} value={cur}>
                    {cur}
                  </option>
                ))}
              </select>
            </div>
            <p className="text-[11px] text-on-surface-variant">
              Deja el monto vacío si deseas que el proyecto opere sin límite presupuestario.
            </p>
          </div>

          <div className="flex items-center justify-between gap-2 pt-3 border-t border-surface-container-highest/20 flex-wrap">
            {proyecto.presupuesto != null && proyecto.presupuesto > 0 ? (
              <button
                type="button"
                disabled={isSubmitting}
                onClick={handleClearLimit}
                className="px-3 py-2 rounded-xl bg-surface-container text-[11px] font-semibold text-on-surface-variant hover:text-error hover:bg-error-container/15 transition-colors cursor-pointer disabled:opacity-50"
              >
                Dejar sin límite
              </button>
            ) : (
              <span />
            )}

            <div className="flex items-center gap-2">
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
                  <span>Guardar Presupuesto</span>
                )}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
