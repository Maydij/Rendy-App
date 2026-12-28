import { supabaseServer } from '@/lib/supabase-server';
import { requireAuthenticatedSession } from '@/lib/auth/session-context';
import ConfiguracionClient from './configuracion-client';
import { obtenerCategoriasEmpresa } from './actions';
import type { Proyecto, ProyectoParticipant, Usuario } from './_components/types';

export const dynamic = 'force-dynamic';

/**
 * @name loadAdminConfigData
 * @description [Business Logic & Tenant Isolation]: Fetches complete organization config,
 * team members, projects (with location, multi-currency list, and assigned participants),
 * payment methods, billing subscription, and categories strictly for an ADMIN session.
 */
async function loadAdminConfigData(empresaId: string) {
  const [
    { data: empresa },
    { data: usuarios },
    proyectosPrimaryRes,
    proyectoUsuariosRes,
    { data: metodos },
    { data: subscription },
    { data: pendingInvitations },
    categorias,
  ] = await Promise.all([
    supabaseServer.from('empresas').select('*').eq('id', empresaId).single(),
    supabaseServer.from('usuarios').select('*').eq('empresa_id', empresaId).order('creado_en'),
    supabaseServer
      .from('proyectos')
      .select('id, nombre, activo, creado_en, pais, ciudad, monedas')
      .eq('empresa_id', empresaId)
      .order('creado_en'),
    supabaseServer
      .from('proyecto_usuarios')
      .select('proyecto_id, usuario_id')
      .eq('empresa_id', empresaId),
    supabaseServer.from('metodos_pago').select('*').eq('empresa_id', empresaId).order('creado_en'),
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
  }> = proyectosPrimaryRes.data ?? [];

  // Fallback for environments where migration 019 has not been applied yet
  if (proyectosPrimaryRes.error) {
    const { data: legacyProjects } = await supabaseServer
      .from('proyectos')
      .select('id, nombre, activo, creado_en')
      .eq('empresa_id', empresaId)
      .order('creado_en');
    proyectosRows = legacyProjects ?? [];
  }

  const proyectoUsuarios = proyectoUsuariosRes.error ? [] : (proyectoUsuariosRes.data ?? []);

  const userById = new Map<string, Usuario>();
  for (const user of (usuarios ?? []) as Usuario[]) {
    userById.set(user.id, user);
  }

  const participantsByProject = new Map<string, ProyectoParticipant[]>();
  for (const link of proyectoUsuarios) {
    const member = userById.get(link.usuario_id);
    if (!member) continue;

    const current = participantsByProject.get(link.proyecto_id) ?? [];
    current.push({
      id: member.id,
      nombre: member.nombre,
      email: member.email ?? null,
    });
    participantsByProject.set(link.proyecto_id, current);
  }

  const enrichedProyectos: Proyecto[] = proyectosRows.map((proj) => ({
    id: proj.id,
    nombre: proj.nombre,
    activo: Boolean(proj.activo),
    creado_en: proj.creado_en,
    pais: proj.pais ?? null,
    ciudad: proj.ciudad ?? null,
    monedas:
      Array.isArray(proj.monedas) && proj.monedas.length > 0 ? proj.monedas : ['USD'],
    participantes: participantsByProject.get(proj.id) ?? [],
  }));

  return {
    empresa,
    usuarios: usuarios ?? [],
    proyectos: enrichedProyectos,
    metodos: metodos ?? [],
    subscription: subscription ?? null,
    pendingInvitations: pendingInvitations ?? [],
    categorias: categorias ?? [],
  };
}

/**
 * @name loadEmployeeConfigData
 * @description [Security & Role Projection]: Fetches only the authenticated EMPLOYEE's
 * company banner, their own profile, active spending policy categories, and strictly
 * the `{ id, nombre, activo, creado_en }` projection of projects they are assigned to.
 * Hides location, currencies, budgets, other employees, and admin billing metadata.
 */
async function loadEmployeeConfigData(empresaId: string, userId: string) {
  const [{ data: empresa }, { data: myUsers }, { data: myAssignments }, categorias] =
    await Promise.all([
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
      obtenerCategoriasEmpresa(empresaId),
    ]);

  const assignedProjectIds = Array.from(
    new Set((myAssignments ?? []).map((row) => row.proyecto_id))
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

  return {
    empresa,
    usuarios: myUsers ?? [],
    proyectos: assignedProjects,
    metodos: [],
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
export default async function ConfiguracionPage() {
  const session = await requireAuthenticatedSession();
  const isAdmin = session.role === 'ADMIN';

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
    />
  );
}
