import { supabaseServer } from '@/lib/supabase-server';
import { requireAuthenticatedSession } from '@/lib/auth/session-context';
import ConfiguracionClient from './configuracion-client';
import { obtenerCategoriasEmpresa } from './actions';
import {
  type ConfigTabId,
  type Metodo,
  type Proyecto,
  type ProyectoParticipant,
  type Usuario,
} from './_components/types';

export const dynamic = 'force-dynamic';

/**
 * @name groupParticipantsByEntity
 * @description [Utility]: Indexes tenant member assignments onto parent entities
 * (projects or payment methods) from junction rows without exposing external users.
 */
function groupParticipantsByEntity<T extends Record<string, string>>(
  links: T[],
  entityKey: keyof T,
  userById: Map<string, Usuario>
): Map<string, ProyectoParticipant[]> {
  const map = new Map<string, ProyectoParticipant[]>();
  for (const link of links) {
    const member = userById.get(link.usuario_id);
    if (!member) continue;

    const entityId = link[entityKey];
    const current = map.get(entityId) ?? [];
    current.push({
      id: member.id,
      nombre: member.nombre,
      email: member.email ?? null,
    });
    map.set(entityId, current);
  }
  return map;
}

/**
 * @name loadAdminConfigData
 * @description [Business Logic & Tenant Isolation]: Fetches complete organization config,
 * team members, projects (with location, multi-currency list, and assigned participants),
 * payment methods (with visual icons and assigned collaborators), billing subscription,
 * and categories strictly for an ADMIN session.
 */
async function loadAdminConfigData(empresaId: string) {
  const [
    { data: empresa },
    { data: usuarios },
    proyectosPrimaryRes,
    proyectoUsuariosRes,
    metodosPrimaryRes,
    metodoUsuariosRes,
    { data: subscription },
    { data: pendingInvitations },
    categorias,
  ] = await Promise.all([
    supabaseServer.from('empresas').select('*').eq('id', empresaId).single(),
    supabaseServer.from('usuarios').select('*').eq('empresa_id', empresaId).order('creado_en'),
    supabaseServer
      .from('proyectos')
      .select(
        'id, nombre, activo, creado_en, pais, ciudad, monedas, presupuesto, moneda_presupuesto'
      )
      .eq('empresa_id', empresaId)
      .order('creado_en'),
    supabaseServer
      .from('proyecto_usuarios')
      .select('proyecto_id, usuario_id')
      .eq('empresa_id', empresaId),
    supabaseServer
      .from('metodos_pago')
      .select('id, nombre, icono, activo, creado_en')
      .eq('empresa_id', empresaId)
      .order('creado_en'),
    supabaseServer
      .from('metodo_pago_usuarios')
      .select('metodo_pago_id, usuario_id')
      .eq('empresa_id', empresaId),
    supabaseServer.from('subscriptions').select('*').eq('empresa_id', empresaId).maybeSingle(),
    supabaseServer
      .from('employee_invitations')
      .select('id, first_name, last_name, email, department, status, expires_at')
      .eq('empresa_id', empresaId)
      .eq('status', 'PENDING')
      .order('created_at', { ascending: false }),
    obtenerCategoriasEmpresa(empresaId),
  ]);

  let proyectosRows: Array<{
    id: string;
    nombre: string;
    activo: boolean;
    creado_en: string;
    pais?: string | null;
    ciudad?: string | null;
    monedas?: string[] | null;
    presupuesto?: number | string | null;
    moneda_presupuesto?: string | null;
  }> = proyectosPrimaryRes.data ?? [];

  // Fallback for environments where migration 022 or 019 has not been applied yet
  if (proyectosPrimaryRes.error) {
    const { data: projectsWithoutBudget, error: noBudgetErr } = await supabaseServer
      .from('proyectos')
      .select('id, nombre, activo, creado_en, pais, ciudad, monedas')
      .eq('empresa_id', empresaId)
      .order('creado_en');

    if (!noBudgetErr && projectsWithoutBudget) {
      proyectosRows = projectsWithoutBudget;
    } else {
      const { data: legacyProjects } = await supabaseServer
        .from('proyectos')
        .select('id, nombre, activo, creado_en')
        .eq('empresa_id', empresaId)
        .order('creado_en');
      proyectosRows = legacyProjects ?? [];
    }
  }

  let metodosRows: Array<{
    id: string;
    nombre: string;
    icono?: string | null;
    activo?: boolean;
    creado_en: string;
  }> = metodosPrimaryRes.data ?? [];

  // Fallback for environments where migration 020 has not been applied yet
  if (metodosPrimaryRes.error) {
    const { data: legacyMethods } = await supabaseServer
      .from('metodos_pago')
      .select('id, nombre, creado_en')
      .eq('empresa_id', empresaId)
      .order('creado_en');
    metodosRows = legacyMethods ?? [];
  }

  const proyectoUsuarios = proyectoUsuariosRes.error ? [] : (proyectoUsuariosRes.data ?? []);
  const metodoUsuarios = metodoUsuariosRes.error ? [] : (metodoUsuariosRes.data ?? []);

  const userById = new Map<string, Usuario>();
  for (const user of (usuarios ?? []) as Usuario[]) {
    userById.set(user.id, user);
  }

  const participantsByProject = groupParticipantsByEntity(
    proyectoUsuarios,
    'proyecto_id',
    userById
  );
  const participantsByMethod = groupParticipantsByEntity(
    metodoUsuarios,
    'metodo_pago_id',
    userById
  );

  const enrichedProyectos: Proyecto[] = proyectosRows.map((proj) => ({
    id: proj.id,
    nombre: proj.nombre,
    activo: Boolean(proj.activo),
    creado_en: proj.creado_en,
    pais: proj.pais ?? null,
    ciudad: proj.ciudad ?? null,
    monedas:
      Array.isArray(proj.monedas) && proj.monedas.length > 0 ? proj.monedas : ['USD'],
    presupuesto: proj.presupuesto != null ? Number(proj.presupuesto) : null,
    moneda_presupuesto: proj.moneda_presupuesto ?? null,
    participantes: participantsByProject.get(proj.id) ?? [],
  }));

  const enrichedMetodos: Metodo[] = metodosRows.map((met) => ({
    id: met.id,
    nombre: met.nombre,
    icono: met.icono ?? null,
    activo: met.activo !== false,
    creado_en: met.creado_en,
    participantes: participantsByMethod.get(met.id) ?? [],
  }));

  return {
    empresa,
    usuarios: usuarios ?? [],
    proyectos: enrichedProyectos,
    metodos: enrichedMetodos,
    subscription: subscription ?? null,
    pendingInvitations: pendingInvitations ?? [],
    categorias: categorias ?? [],
  };
}

/**
 * @name loadEmployeeConfigData
 * @description [Security & Role Projection]: Fetches only the authenticated EMPLOYEE's
 * company banner, their own profile, active spending policy categories, strictly
 * `{ id, nombre, activo, creado_en }` of assigned projects, and strictly assigned
 * active payment methods (`{ id, nombre, icono, activo, creado_en }`).
 * Never exposes unassigned entities, other collaborators, or billing metadata.
 */
async function loadEmployeeConfigData(empresaId: string, userId: string) {
  const [
    { data: empresa },
    { data: myUsers },
    myProjectAssignmentsRes,
    myMethodAssignmentsRes,
    categorias,
  ] = await Promise.all([
    supabaseServer.from('empresas').select('id, nombre, moneda, creado_en').eq('id', empresaId).single(),
    supabaseServer
      .from('usuarios')
      .select('id, nombre, email, telefono_whatsapp, rol, role, department, creado_en, activo')
      .eq('empresa_id', empresaId)
      .eq('id', userId),
    supabaseServer
      .from('proyecto_usuarios')
      .select('proyecto_id')
      .eq('empresa_id', empresaId)
      .eq('usuario_id', userId),
    supabaseServer
      .from('metodo_pago_usuarios')
      .select('metodo_pago_id')
      .eq('empresa_id', empresaId)
      .eq('usuario_id', userId),
    obtenerCategoriasEmpresa(empresaId),
  ]);

  const assignedProjectIds = Array.from(
    new Set((myProjectAssignmentsRes.data ?? []).map((row) => row.proyecto_id))
  );

  let assignedProjects: Proyecto[] = [];
  if (assignedProjectIds.length > 0) {
    const { data: proyectosRows } = await supabaseServer
      .from('proyectos')
      .select('id, nombre, activo, creado_en')
      .eq('empresa_id', empresaId)
      .in('id', assignedProjectIds)
      .order('creado_en');

    // Strictly project only id, nombre, activo, creado_en — omit pais, ciudad, monedas, participantes
    assignedProjects = (proyectosRows ?? []).map((p) => ({
      id: p.id,
      nombre: p.nombre,
      activo: Boolean(p.activo),
      creado_en: p.creado_en,
    }));
  }

  const assignedMethodIds = myMethodAssignmentsRes.error
    ? []
    : Array.from(new Set((myMethodAssignmentsRes.data ?? []).map((row) => row.metodo_pago_id)));

  let assignedMethods: Metodo[] = [];
  if (assignedMethodIds.length > 0) {
    const primaryRes = await supabaseServer
      .from('metodos_pago')
      .select('id, nombre, icono, activo, creado_en')
      .eq('empresa_id', empresaId)
      .in('id', assignedMethodIds)
      .eq('activo', true)
      .order('creado_en');

    if (!primaryRes.error && primaryRes.data) {
      assignedMethods = primaryRes.data.map((m) => ({
        id: m.id,
        nombre: m.nombre,
        icono: m.icono ?? null,
        activo: m.activo !== false,
        creado_en: m.creado_en,
      }));
    } else if (primaryRes.error) {
      const { data: legacyMethods } = await supabaseServer
        .from('metodos_pago')
        .select('id, nombre, creado_en')
        .eq('empresa_id', empresaId)
        .in('id', assignedMethodIds)
        .order('creado_en');
      assignedMethods = (legacyMethods ?? []).map((m) => ({
        id: m.id,
        nombre: m.nombre,
        creado_en: m.creado_en,
      }));
    }
  }

  return {
    empresa,
    usuarios: myUsers ?? [],
    proyectos: assignedProjects,
    metodos: assignedMethods,
    subscription: null,
    pendingInvitations: [],
    categorias: categorias ?? [],
  };
}

/**
 * @name ConfiguracionPage
 * @description [Business Logic]: Role-scoped Server Component loader for the Organization
 * Settings portal, guaranteeing tenant isolation and strict ADMIN vs EMPLOYEE data projection.
 */
const ALLOWED_CONFIG_TABS: readonly ConfigTabId[] = [
  'usuarios',
  'categorias',
  'proyectos',
  'metodos',
  'suscripcion',
  'fiscal',
];

function resolveInitialConfigTab(rawTab?: string): ConfigTabId {
  if (rawTab && (ALLOWED_CONFIG_TABS as readonly string[]).includes(rawTab)) {
    return rawTab as ConfigTabId;
  }
  return 'usuarios';
}

export default async function ConfiguracionPage({
  searchParams,
}: {
  searchParams?: Promise<{ tab?: string }>;
}) {
  const session = await requireAuthenticatedSession();
  const isAdmin = session.role === 'ADMIN';
  const resolvedSearchParams = searchParams ? await searchParams : undefined;
  const initialTab = isAdmin
    ? resolveInitialConfigTab(resolvedSearchParams?.tab)
    : 'usuarios';

  const data = isAdmin
    ? await loadAdminConfigData(session.empresaId)
    : await loadEmployeeConfigData(session.empresaId, session.userId);

  const currentUser = data.usuarios.find((u) => u.id === session.userId);
  const currentUserName = currentUser?.nombre ?? 'Colaborador';

  return (
    <ConfiguracionClient
      {...data}
      isAdmin={isAdmin}
      currentUserId={session.userId}
      currentUserName={currentUserName}
      initialTab={initialTab}
    />
  );
}
