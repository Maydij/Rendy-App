-- Migration 021: Reimbursements Full, Partial (Amount + Reason) & Rejection Resolution Support
-- Preserves all existing RLS policies and composite indexes on public.gastos.

ALTER TABLE public.gastos
  ADD COLUMN IF NOT EXISTS estado_resolucion TEXT,
  ADD COLUMN IF NOT EXISTS monto_aprobado_usd NUMERIC(12, 2),
  ADD COLUMN IF NOT EXISTS monto_aprobado_original NUMERIC(12, 2),
  ADD COLUMN IF NOT EXISTS motivo_resolucion TEXT,
  ADD COLUMN IF NOT EXISTS resuelto_por UUID REFERENCES public.usuarios(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS resuelto_en TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS actualizado_en TIMESTAMPTZ DEFAULT NOW();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_gastos_estado_resolucion_valid'
      AND conrelid = 'public.gastos'::regclass
  ) THEN
    ALTER TABLE public.gastos
      ADD CONSTRAINT chk_gastos_estado_resolucion_valid
      CHECK (
        estado_resolucion IS NULL
        OR estado_resolucion IN ('APROBADO_TOTAL', 'APROBADO_PARCIAL', 'RECHAZADO')
      );
  END IF;
END $$;

-- Partial composite index strictly scoped by empresa_id for reimbursement resolution audits
CREATE INDEX IF NOT EXISTS idx_gastos_reembolsos_resolucion
  ON public.gastos (empresa_id, es_reembolso, estado_resolucion, resuelto_en DESC)
  WHERE es_reembolso = TRUE;

NOTIFY pgrst, 'reload schema';
