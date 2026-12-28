-- Migration 019: Project Execution Details, Multi-Currency & User Assignments
-- Ensures strict 100% multi-tenant isolation by empresa_id.

-- 1. Extend public.proyectos with execution country, city, supported currencies, and updated_at
ALTER TABLE public.proyectos
  ADD COLUMN IF NOT EXISTS pais TEXT,
  ADD COLUMN IF NOT EXISTS ciudad TEXT,
  ADD COLUMN IF NOT EXISTS monedas TEXT[] NOT NULL DEFAULT ARRAY['USD']::TEXT[],
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Ensure existing rows without explicit currencies default cleanly to USD
UPDATE public.proyectos
SET monedas = ARRAY['USD']::TEXT[]
WHERE monedas IS NULL OR COALESCE(array_length(monedas, 1), 0) = 0;

CREATE OR REPLACE FUNCTION public.touch_proyecto_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_proyectos_updated_at ON public.proyectos;
CREATE TRIGGER trg_proyectos_updated_at
  BEFORE UPDATE ON public.proyectos
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_proyecto_updated_at();

-- 2. Junction table for User <-> Project assignment (strictly isolated by empresa_id)
CREATE TABLE IF NOT EXISTS public.proyecto_usuarios (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id UUID NOT NULL REFERENCES public.empresas(id) ON DELETE CASCADE,
  proyecto_id UUID NOT NULL REFERENCES public.proyectos(id) ON DELETE CASCADE,
  usuario_id UUID NOT NULL REFERENCES public.usuarios(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (empresa_id, proyecto_id, usuario_id)
);

CREATE INDEX IF NOT EXISTS idx_proyecto_usuarios_empresa_usuario
  ON public.proyecto_usuarios (empresa_id, usuario_id);

CREATE INDEX IF NOT EXISTS idx_proyecto_usuarios_empresa_proyecto
  ON public.proyecto_usuarios (empresa_id, proyecto_id);

-- 3. Multi-tenant RLS policies matching Rendy's tenant isolation standard
ALTER TABLE public.proyecto_usuarios ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS service_role_all_proyecto_usuarios ON public.proyecto_usuarios;
CREATE POLICY service_role_all_proyecto_usuarios ON public.proyecto_usuarios
  FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS tenant_isolation_select_proyecto_usuarios ON public.proyecto_usuarios;
CREATE POLICY tenant_isolation_select_proyecto_usuarios ON public.proyecto_usuarios
  FOR SELECT TO authenticated
  USING (empresa_id = public.get_auth_empresa_id());

DROP POLICY IF EXISTS tenant_isolation_insert_proyecto_usuarios ON public.proyecto_usuarios;
CREATE POLICY tenant_isolation_insert_proyecto_usuarios ON public.proyecto_usuarios
  FOR INSERT TO authenticated
  WITH CHECK (empresa_id = public.get_auth_empresa_id());

DROP POLICY IF EXISTS tenant_isolation_update_proyecto_usuarios ON public.proyecto_usuarios;
CREATE POLICY tenant_isolation_update_proyecto_usuarios ON public.proyecto_usuarios
  FOR UPDATE TO authenticated
  USING (empresa_id = public.get_auth_empresa_id())
  WITH CHECK (empresa_id = public.get_auth_empresa_id());

DROP POLICY IF EXISTS tenant_isolation_delete_proyecto_usuarios ON public.proyecto_usuarios;
CREATE POLICY tenant_isolation_delete_proyecto_usuarios ON public.proyecto_usuarios
  FOR DELETE TO authenticated
  USING (empresa_id = public.get_auth_empresa_id());

NOTIFY pgrst, 'reload schema';
