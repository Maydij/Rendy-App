-- Migration 020: Payment Methods Icon Catalog, Active State & User Assignments
-- Ensures strict 100% multi-tenant isolation by empresa_id.

-- 1. Extend public.metodos_pago safely (preserving existing creado_en column and rows)
CREATE TABLE IF NOT EXISTS public.metodos_pago (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id UUID NOT NULL REFERENCES public.empresas(id) ON DELETE CASCADE,
  nombre TEXT NOT NULL,
  icono TEXT NOT NULL DEFAULT 'credit-card',
  activo BOOLEAN NOT NULL DEFAULT TRUE,
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.metodos_pago
  ADD COLUMN IF NOT EXISTS icono TEXT NOT NULL DEFAULT 'credit-card',
  ADD COLUMN IF NOT EXISTS activo BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Backfill sensible icon keys for pre-existing rows while preserving explicit choices
UPDATE public.metodos_pago
SET icono = CASE
  WHEN LOWER(nombre) LIKE '%efectivo%' OR LOWER(nombre) LIKE '%caja%' THEN 'banknote'
  WHEN LOWER(nombre) LIKE '%zelle%' OR LOWER(nombre) LIKE '%transfer%' THEN 'arrow-left-right'
  WHEN LOWER(nombre) LIKE '%billetera%' OR LOWER(nombre) LIKE '%wallet%' THEN 'wallet'
  WHEN LOWER(nombre) LIKE '%banco%' OR LOWER(nombre) LIKE '%cuenta%' THEN 'landmark'
  ELSE 'credit-card'
END
WHERE icono = 'credit-card';

CREATE OR REPLACE FUNCTION public.touch_metodo_pago_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_metodos_pago_updated_at ON public.metodos_pago;
CREATE TRIGGER trg_metodos_pago_updated_at
  BEFORE UPDATE ON public.metodos_pago
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_metodo_pago_updated_at();

CREATE INDEX IF NOT EXISTS idx_metodos_pago_empresa
  ON public.metodos_pago (empresa_id, activo);

-- 2. Junction table for User <-> Payment Method assignment (strictly isolated by empresa_id)
CREATE TABLE IF NOT EXISTS public.metodo_pago_usuarios (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id UUID NOT NULL REFERENCES public.empresas(id) ON DELETE CASCADE,
  metodo_pago_id UUID NOT NULL REFERENCES public.metodos_pago(id) ON DELETE CASCADE,
  usuario_id UUID NOT NULL REFERENCES public.usuarios(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (empresa_id, metodo_pago_id, usuario_id)
);

CREATE INDEX IF NOT EXISTS idx_metodo_pago_usuarios_empresa_usuario
  ON public.metodo_pago_usuarios (empresa_id, usuario_id);

CREATE INDEX IF NOT EXISTS idx_metodo_pago_usuarios_empresa_metodo
  ON public.metodo_pago_usuarios (empresa_id, metodo_pago_id);

-- 3. Multi-tenant RLS policies matching Rendy's tenant isolation standard
ALTER TABLE public.metodos_pago ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.metodo_pago_usuarios ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS service_role_all_metodos_pago ON public.metodos_pago;
CREATE POLICY service_role_all_metodos_pago ON public.metodos_pago
  FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS tenant_isolation_select_metodos_pago ON public.metodos_pago;
CREATE POLICY tenant_isolation_select_metodos_pago ON public.metodos_pago
  FOR SELECT TO authenticated
  USING (empresa_id = public.get_auth_empresa_id());

DROP POLICY IF EXISTS tenant_isolation_insert_metodos_pago ON public.metodos_pago;
CREATE POLICY tenant_isolation_insert_metodos_pago ON public.metodos_pago
  FOR INSERT TO authenticated
  WITH CHECK (empresa_id = public.get_auth_empresa_id());

DROP POLICY IF EXISTS tenant_isolation_update_metodos_pago ON public.metodos_pago;
CREATE POLICY tenant_isolation_update_metodos_pago ON public.metodos_pago
  FOR UPDATE TO authenticated
  USING (empresa_id = public.get_auth_empresa_id())
  WITH CHECK (empresa_id = public.get_auth_empresa_id());

DROP POLICY IF EXISTS tenant_isolation_delete_metodos_pago ON public.metodos_pago;
CREATE POLICY tenant_isolation_delete_metodos_pago ON public.metodos_pago
  FOR DELETE TO authenticated
  USING (empresa_id = public.get_auth_empresa_id());

DROP POLICY IF EXISTS service_role_all_metodo_pago_usuarios ON public.metodo_pago_usuarios;
CREATE POLICY service_role_all_metodo_pago_usuarios ON public.metodo_pago_usuarios
  FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS tenant_isolation_select_metodo_pago_usuarios ON public.metodo_pago_usuarios;
CREATE POLICY tenant_isolation_select_metodo_pago_usuarios ON public.metodo_pago_usuarios
  FOR SELECT TO authenticated
  USING (empresa_id = public.get_auth_empresa_id());

DROP POLICY IF EXISTS tenant_isolation_insert_metodo_pago_usuarios ON public.metodo_pago_usuarios;
CREATE POLICY tenant_isolation_insert_metodo_pago_usuarios ON public.metodo_pago_usuarios
  FOR INSERT TO authenticated
  WITH CHECK (empresa_id = public.get_auth_empresa_id());

DROP POLICY IF EXISTS tenant_isolation_update_metodo_pago_usuarios ON public.metodo_pago_usuarios;
CREATE POLICY tenant_isolation_update_metodo_pago_usuarios ON public.metodo_pago_usuarios
  FOR UPDATE TO authenticated
  USING (empresa_id = public.get_auth_empresa_id())
  WITH CHECK (empresa_id = public.get_auth_empresa_id());

DROP POLICY IF EXISTS tenant_isolation_delete_metodo_pago_usuarios ON public.metodo_pago_usuarios;
CREATE POLICY tenant_isolation_delete_metodo_pago_usuarios ON public.metodo_pago_usuarios
  FOR DELETE TO authenticated
  USING (empresa_id = public.get_auth_empresa_id());

NOTIFY pgrst, 'reload schema';
