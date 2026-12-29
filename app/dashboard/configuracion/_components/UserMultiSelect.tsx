'use client';

/**
 * @file UserMultiSelect.tsx
 * @description [UI Molecules]: Shared accessible multi-select dropdown with checkboxes,
 * search filtering, and removable user chips for assignment modals across Organization settings.
 */

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import type { Usuario } from './types';

export interface MultiSelectOption {
  value: string;
  label: string;
  sublabel?: string;
}

/**
 * @name MultiSelectDropdown
 * @description [UI Component]: Accessible checkbox multi-select dropdown supporting search,
 * selected-count summary, outside-click dismissal, and keyboard Escape closure.
 */
export function MultiSelectDropdown({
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
 * @description [UI Component]: Displays removable collaborator chips for selected organization members.
 */
export function SelectedUserChips({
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
