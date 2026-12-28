'use client';

/**
 * @file ProjectModals.tsx
 * @description [UI Components]: Accessible dark modals aligned with Stitch design tokens
 * for creating multi-currency cost-center projects and managing collaborator assignments.
 */

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  Coins,
  FolderPlus,
  Loader2,
  MapPin,
  Search,
  Users,
  X,
} from 'lucide-react';
import { useEscapeClose } from '@/lib/hooks/use-escape-close';
import {
  formatPhoneDisplay,
  formatProjectCurrencies,
  PROJECT_COUNTRY_SUGGESTIONS,
  PROJECT_SUPPORTED_CURRENCIES,
  type ProjectCurrencyCode,
  type Proyecto,
  type Usuario,
} from './types';

export interface CreateProjectFormPayload {
  nombre: string;
  pais: string;
  ciudad: string;
  monedas: ProjectCurrencyCode[];
  usuarioIds: string[];
}

interface MultiSelectOption {
  value: string;
  label: string;
  sublabel?: string;
}

/**
 * @name MultiSelectDropdown
 * @description [UI Component]: Accessible checkbox multi-select dropdown supporting search,
 * selected-count summary, outside-click dismissal, and keyboard Escape closure.
 */
function MultiSelectDropdown({
  id,
  label,
  placeholder,
  options,
  selectedValues,
  onToggle,
  renderSummary,
  searchable = false,
  searchPlaceholder = 'Buscar…',
  emptyText = 'No hay opciones disponibles.',
  icon: Icon,
  helperText,
}: {
  id: string;
  label: string;
  placeholder: string;
  options: MultiSelectOption[];
  selectedValues: string[];
  onToggle: (value: string) => void;
  renderSummary?: (selected: string[]) => string;
  searchable?: boolean;
  searchPlaceholder?: string;
  emptyText?: string;
  icon?: React.ComponentType<{ className?: string }>;
  helperText?: string;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const listboxId = useId();

  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const filteredOptions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        (opt.sublabel && opt.sublabel.toLowerCase().includes(q))
    );
  }, [options, searchQuery]);

  const summaryText = useMemo(() => {
    if (selectedValues.length === 0) return placeholder;
    if (renderSummary) return renderSummary(selectedValues);
    if (selectedValues.length === 1) {
      return options.find((o) => o.value === selectedValues[0])?.label ?? '1 seleccionado';
    }
    return `${selectedValues.length} seleccionados`;
  }, [selectedValues, placeholder, renderSummary, options]);

  return (
    <div ref={containerRef} className="relative flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-xs font-semibold text-on-surface flex items-center gap-1.5">
          {Icon && <Icon className="w-3.5 h-3.5 text-primary" />}
          <span>{label}</span>
        </label>
        {helperText && (
          <span className="text-[11px] font-medium text-primary truncate">{helperText}</span>
        )}
      </div>

      <button
        id={id}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={listboxId}
        onClick={() => setIsOpen((prev) => !prev)}
        className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-lowest border border-surface-container-highest/30 hover:border-surface-container-highest/60 focus:outline-none focus:ring-1 focus:ring-primary text-xs sm:text-sm text-left flex items-center justify-between gap-2 transition-colors cursor-pointer"
      >
        <span
          className={`truncate ${
            selectedValues.length > 0 ? 'text-on-surface font-medium' : 'text-outline'
          }`}
        >
          {summaryText}
        </span>
        <ChevronDown
          className={`w-4 h-4 text-on-surface-variant shrink-0 transition-transform ${
            isOpen ? 'rotate-180 text-primary' : ''
          }`}
        />
      </button>

      {isOpen && (
        <div
          id={listboxId}
          role="listbox"
          aria-multiselectable="true"
          className="absolute top-full left-0 right-0 mt-1.5 z-40 rounded-xl bg-[#11171a] border border-surface-container-highest/40 shadow-2xl overflow-hidden"
        >
          {searchable && options.length > 4 && (
            <div className="p-2 border-b border-surface-container-highest/25">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-on-surface-variant absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={searchPlaceholder}
                  className="w-full pl-8 pr-2.5 py-1.5 rounded-lg bg-surface-container-lowest text-xs text-on-surface placeholder:text-outline focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>
            </div>
          )}

          <div className="max-h-52 overflow-y-auto p-1.5 flex flex-col gap-0.5">
            {filteredOptions.length === 0 ? (
              <div className="px-3 py-4 text-center text-xs text-on-surface-variant">
                {emptyText}
              </div>
            ) : (
              filteredOptions.map((opt) => {
                const checked = selectedValues.includes(opt.value);
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={checked}
                    onClick={() => onToggle(opt.value)}
                    className={`w-full px-3 py-2 rounded-lg text-left flex items-center gap-2.5 transition-colors cursor-pointer ${
                      checked
                        ? 'bg-primary/12 text-on-surface'
                        : 'hover:bg-surface-container-high/60 text-on-surface-variant hover:text-on-surface'
                    }`}
                  >
                    <span
                      className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 transition-colors ${
                        checked
                          ? 'bg-primary-container border-primary-container text-on-primary-container'
                          : 'border-outline-variant/60 bg-surface-container-lowest'
                      }`}
                    >
                      {checked && <Check className="w-3 h-3 stroke-[2.5]" />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold truncate">{opt.label}</div>
                      {opt.sublabel && (
                        <div className="text-[11px] text-on-surface-variant truncate">
                          {opt.sublabel}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * @name SelectedUserChips
 * @description [UI Component]: Displays removable collaborator chips for selected project members.
 */
function SelectedUserChips({
  users,
  selectedIds,
  onRemove,
}: {
  users: Usuario[];
  selectedIds: string[];
  onRemove: (id: string) => void;
}) {
  if (selectedIds.length === 0) return null;

  const userMap = new Map(users.map((u) => [u.id, u]));

  return (
    <div className="flex flex-wrap gap-1.5 pt-1">
      {selectedIds.map((id) => {
        const user = userMap.get(id);
        if (!user) return null;
        return (
          <span
            key={id}
            className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-full bg-primary/12 text-primary text-[11px] font-semibold"
          >
            <span className="truncate max-w-[160px]">{user.nombre}</span>
            <button
              type="button"
              onClick={() => onRemove(id)}
              aria-label={`Quitar a ${user.nombre}`}
              className="p-0.5 rounded-full hover:bg-primary/20 transition-colors cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          </span>
        );
      })}
    </div>
  );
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
  const [usuarioIds, setUsuarioIds] = useState<string[]>([]);
  const [validationError, setValidationError] = useState<string | null>(null);

  const activeUsers = useMemo(
    () => usuarios.filter((u) => u.activo !== false),
    [usuarios]
  );

  const resetForm = () => {
    setNombre('');
    setPaisSelection('');
    setCustomPais('');
    setCiudad('');
    setMonedas(['USD']);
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

    const ok = await onSubmit({
      nombre: nombre.trim(),
      pais: resolvedPais,
      ciudad: ciudad.trim(),
      monedas,
      usuarioIds,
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
