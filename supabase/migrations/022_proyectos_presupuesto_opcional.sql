-- Migration 022: Optional Project Budget (NULL = Unlimited / No Budget Cap)
-- Preserves all existing RLS policies and composite indexes on public.proyectos.

ALTER TABLE public.proyectos
  ADD COLUMN IF NOT EXISTS presupuesto NUMERIC(14, 2) NULL,
  ADD COLUMN IF NOT EXISTS moneda_presupuesto TEXT NULL,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_proyectos_presupuesto_positive'
      AND conrelid = 'public.proyectos'::regclass
  ) THEN
    ALTER TABLE public.proyectos
      ADD CONSTRAINT chk_proyectos_presupuesto_positive
      CHECK (presupuesto IS NULL OR presupuesto > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_proyectos_moneda_presupuesto_valid'
      AND conrelid = 'public.proyectos'::regclass
  ) THEN
    ALTER TABLE public.proyectos
      ADD CONSTRAINT chk_proyectos_moneda_presupuesto_valid
      CHECK (
        moneda_presupuesto IS NULL
        OR moneda_presupuesto IN ('USD', 'VES', 'EUR', 'COP', 'MXN')
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_proyectos_empresa_presupuesto
  ON public.proyectos (empresa_id)
  WHERE presupuesto IS NOT NULL;

NOTIFY pgrst, 'reload schema';
