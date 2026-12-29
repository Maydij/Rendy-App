'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdminSession } from '@/lib/auth/session-context';

const ALLOWED_PROJECT_CURRENCIES = ['USD', 'VES', 'EUR', 'COP', 'MXN'] as const;
const ALLOWED_PAYMENT_METHOD_ICONS = [
  'credit-card',
  'wallet',
  'banknote',
  'landmark',
  'arrow-left-right',
  'coins',
  'smartphone',
  'receipt',
] as const;

function isPendingSchemaMigrationError(
  err: { code?: string | null; message?: string | null } | null,
  extraTableHint?: string
): boolean {
  if (!err) return false;
  const code = err.code ?? '';
  const msg = err.message ?? '';
  return (
    code === 'PGRST204' ||
    code === 'PGRST205' ||
    code === '42703' ||
    code === '42P01' ||
    msg.includes('schema cache') ||
    msg.includes('proyecto_usuarios') ||
    (extraTableHint ? msg.includes(extraTableHint) : false)
  );
}

const isPendingProjectMigrationError = (
  err: { code?: string | null; message?: string | null } | null
) => isPendingSchemaMigrationError(err, 'proyecto_usuarios');

function isPendingBudgetMigrationError(
  err: { code?: string | null; message?: string | null } | null
): boolean {
  if (!err) return false;
  const code = err.code ?? '';
  const msg = err.message ?? '';
  return (
    code === 'PGRST204' ||
    code === '42703' ||
    msg.includes('presupuesto') ||
    msg.includes('moneda_presupuesto') ||
    msg.includes('schema cache')
  );
}

const isPendingPaymentMethodMigrationError = (
  err: { code?: string | null; message?: string | null } | null
) => isPendingSchemaMigrationError(err, 'metodo_pago_usuarios');

const CreateProjectSchema = z
  .object({
    nombre: z
      .string()
      .trim()
      .min(1, 'El nombre del proyecto es obligatorio.')
      .max(120, 'El nombre del proyecto no puede exceder 120 caracteres.'),
    pais: z
      .string()
      .trim()
      .max(80, 'El país no puede exceder 80 caracteres.')
      .optional()
      .default(''),
    ciudad: z
      .string()
      .trim()
      .max(80, 'La ciudad no puede exceder 80 caracteres.')
      .optional()
      .default(''),
    monedas: z
      .array(z.enum(ALLOWED_PROJECT_CURRENCIES))
      .min(1, 'Debes seleccionar al menos una moneda para el proyecto.'),
    usuarioIds: z
      .array(z.string().uuid('Identificador de colaborador inválido.'))
      .optional()
      .default([]),
    presupuesto: z
      .number({ message: 'El presupuesto debe ser un monto numérico válido.' })
      .finite('El presupuesto debe ser un monto numérico válido.')
      .positive('El presupuesto debe ser mayor a 0.')
      .max(999999999999.99, 'El presupuesto excede el límite permitido.')
      .nullable()
      .optional(),
    monedaPresupuesto: z.enum(ALLOWED_PROJECT_CURRENCIES).nullable().optional(),
  })
  .strict();

const UpdateProjectBudgetSchema = z
  .object({
    proyectoId: z.string().uuid('Identificador de proyecto inválido.'),
    presupuesto: z
      .number({ message: 'El presupuesto debe ser un monto numérico válido.' })
      .finite('El presupuesto debe ser un monto numérico válido.')
      .positive('El presupuesto debe ser mayor a 0.')
      .max(999999999999.99, 'El presupuesto excede el límite permitido.')
      .nullable(),
    monedaPresupuesto: z.enum(ALLOWED_PROJECT_CURRENCIES).nullable().optional(),
  })
  .strict();

const UpdateProjectUsersSchema = z
  .object({
    proyectoId: z.string().uuid('Identificador de proyecto inválido.'),
    usuarioIds: z.array(z.string().uuid('Identificador de colaborador inválido.')),
  })
  .strict();

const CreatePaymentMethodSchema = z
  .object({
    nombre: z
      .string()
      .trim()
      .min(1, 'El nombre del método de pago es obligatorio.')
      .max(100, 'El nombre del método de pago no puede exceder 100 caracteres.'),
    icono: z.enum(ALLOWED_PAYMENT_METHOD_ICONS, {
      message: 'El ícono seleccionado no es válido.',
    }),
    usuarioIds: z
      .array(z.string().uuid('Identificador de colaborador inválido.'))
      .optional()
      .default([]),
  })
  .strict();

const UpdatePaymentMethodUsersSchema = z
  .object({
    metodoPagoId: z.string().uuid('Identificador de método de pago inválido.'),
    usuarioIds: z.array(z.string().uuid('Identificador de colaborador inválido.')),
  })
  .strict();

type VerifiedEntityParticipant = {
  id: string;
  nombre: string;
  email: string | null;
};

/**
 * @name resolveActiveTenantUsers
 * @description [Security & Business Logic]: Verifies that every selected user UUID
 * belongs strictly to the caller's active company (`empresaId`) and is active,
 * preventing cross-tenant assignment (BOLA/IDOR) for projects and payment methods.
 */
async function resolveActiveTenantUsers(
  empresaId: string,
  rawUsuarioIds: string[]
): Promise<
  | { ok: true; uniqueIds: string[]; participants: VerifiedEntityParticipant[] }
  | { ok: false; error: string }
> {
  const uniqueIds = Array.from(new Set(rawUsuarioIds));
  if (uniqueIds.length === 0) {
    return { ok: true, uniqueIds: [], participants: [] };
  }

  const { data: matchedUsers, error } = await supabaseServer
    .from('usuarios')
    .select('id, nombre, email, activo')
    .eq('empresa_id', empresaId)
    .in('id', uniqueIds);

  if (error) {
    return { ok: false, error: 'Error al verificar los colaboradores de la organización.' };
  }

  const validRows = (matchedUsers ?? []).filter((u) => u.activo !== false);
  if (validRows.length !== uniqueIds.length) {
    return {
      ok: false,
      error:
        'Uno o más usuarios seleccionados no están activos o no pertenecen a tu organización.',
    };
  }

  return {
    ok: true,
    uniqueIds,
    participants: validRows.map((u) => ({
      id: u.id,
      nombre: u.nombre,
      email: u.email ?? null,
    })),
  };
}

function resolveProjectBudgetCurrency(
  requested: (typeof ALLOWED_PROJECT_CURRENCIES)[number] | null | undefined,
  projectMonedas: string[]
): { ok: true; currency: string } | { ok: false; error: string } {
  const validMonedas =
    projectMonedas.length > 0 ? projectMonedas : ['USD'];

  if (requested) {
    if (!validMonedas.includes(requested)) {
      return {
        ok: false,
        error:
          'La moneda del presupuesto debe coincidir con una de las monedas del proyecto.',
      };
    }
    return { ok: true, currency: requested };
  }

  return {
    ok: true,
    currency: validMonedas.includes('USD') ? 'USD' : validMonedas[0],
  };
}

/**
 * @name crearProyecto
 * @description [Business Logic]: Creates a new corporate project/cost center with
 * execution location, multi-currency configuration, optional budget limit (null = unlimited),
 * and tenant-validated participant assignments.
 */
export async function crearProyecto(rawInput: {
  nombre: string;
  pais?: string;
  ciudad?: string;
  monedas: string[];
  usuarioIds?: string[];
  presupuesto?: number | null;
  monedaPresupuesto?: string | null;
}) {
  const session = await requireAdminSession();
  const parsed = CreateProjectSchema.safeParse(rawInput);

  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message || 'Datos de proyecto inválidos.';
    return { data: null, error: firstIssue };
  }

  const uniqueMonedas = Array.from(new Set(parsed.data.monedas));
  const resolvedBudget =
    parsed.data.presupuesto != null
      ? Number(parsed.data.presupuesto.toFixed(2))
      : null;

  let resolvedBudgetCurrency: string | null = null;
  if (resolvedBudget !== null) {
    const currencyCheck = resolveProjectBudgetCurrency(
      parsed.data.monedaPresupuesto,
      uniqueMonedas
    );
    if (!currencyCheck.ok) {
      return { data: null, error: currencyCheck.error };
    }
    resolvedBudgetCurrency = currencyCheck.currency;
  }

  const userCheck = await resolveActiveTenantUsers(
    session.empresaId,
    parsed.data.usuarioIds
  );

  if (!userCheck.ok) {
    return { data: null, error: userCheck.error };
  }

  const primaryInsert = await supabaseServer
    .from('proyectos')
    .insert({
      empresa_id: session.empresaId,
      nombre: parsed.data.nombre,
      pais: parsed.data.pais || null,
      ciudad: parsed.data.ciudad || null,
      monedas: uniqueMonedas,
      presupuesto: resolvedBudget,
      moneda_presupuesto: resolvedBudgetCurrency,
      activo: true,
    })
    .select(
      'id, nombre, activo, creado_en, pais, ciudad, monedas, presupuesto, moneda_presupuesto'
    )
    .single();

  let createdProject: {
    id: string;
    nombre: string;
    activo: boolean;
    creado_en: string;
    pais: string | null;
    ciudad: string | null;
    monedas: string[];
    presupuesto: number | null;
    moneda_presupuesto: string | null;
  } | null = primaryInsert.data
    ? {
        ...primaryInsert.data,
        presupuesto:
          primaryInsert.data.presupuesto != null
            ? Number(primaryInsert.data.presupuesto)
            : null,
      }
    : null;
  let createError = primaryInsert.error;

  // Fallback ONLY if budget is null (unlimited) and migration 022 is pending
  if (createError && isPendingBudgetMigrationError(createError)) {
    if (resolvedBudget !== null) {
      return {
        data: null,
        error:
          'Falta ejecutar la migración SQL 022_proyectos_presupuesto_opcional.sql en Supabase (columnas presupuesto y moneda_presupuesto).',
      };
    }

    const legacyInsert = await supabaseServer
      .from('proyectos')
      .insert({
        empresa_id: session.empresaId,
        nombre: parsed.data.nombre,
        pais: parsed.data.pais || null,
        ciudad: parsed.data.ciudad || null,
        monedas: uniqueMonedas,
        activo: true,
      })
      .select('id, nombre, activo, creado_en, pais, ciudad, monedas')
      .single();

    createError = legacyInsert.error;
    createdProject = legacyInsert.data
      ? {
          ...legacyInsert.data,
          presupuesto: null,
          moneda_presupuesto: null,
        }
      : null;
  }

  if (createError || !createdProject) {
    if (isPendingProjectMigrationError(createError)) {
      return {
        data: null,
        error:
          'Falta ejecutar la migración SQL 019_proyectos_detalle_y_miembros.sql en Supabase (columnas pais/ciudad/monedas y tabla proyecto_usuarios).',
      };
    }
    if (createError?.code === '23505') {
      return {
        data: null,
        error: 'Ya existe un proyecto registrado con ese nombre en tu organización.',
      };
    }
    return { data: null, error: createError?.message || 'No se pudo crear el proyecto.' };
  }

  if (userCheck.uniqueIds.length > 0) {
    const linkRows = userCheck.uniqueIds.map((usuarioId) => ({
      empresa_id: session.empresaId,
      proyecto_id: createdProject.id,
      usuario_id: usuarioId,
    }));

    const { error: linkError } = await supabaseServer
      .from('proyecto_usuarios')
      .insert(linkRows);

    if (linkError) {
      await supabaseServer
        .from('proyectos')
        .delete()
        .eq('id', createdProject.id)
        .eq('empresa_id', session.empresaId);

      if (isPendingProjectMigrationError(linkError)) {
        return {
          data: null,
          error:
            'Falta ejecutar la migración SQL 019_proyectos_detalle_y_miembros.sql en Supabase (tabla proyecto_usuarios).',
        };
      }

      return {
        data: null,
        error: 'No se pudieron asignar los colaboradores seleccionados al proyecto.',
      };
    }
  }

  revalidatePath('/dashboard/configuracion');
  return {
    data: {
      ...createdProject,
      participantes: userCheck.participants,
    },
    error: null,
  };
}

/**
 * @name actualizarPresupuestoProyecto
 * @description [Business Logic]: Sets, updates, or clears (null = unlimited) the optional
 * project budget exclusively by an authenticated ADMIN within the project's empresa_id.
 */
export async function actualizarPresupuestoProyecto(rawInput: {
  proyectoId: string;
  presupuesto: number | null;
  monedaPresupuesto?: string | null;
}) {
  const session = await requireAdminSession();
  const parsed = UpdateProjectBudgetSchema.safeParse(rawInput);

  if (!parsed.success) {
    const firstIssue =
      parsed.error.issues[0]?.message || 'Datos de presupuesto inválidos.';
    return { data: null, error: firstIssue };
  }

  const { proyectoId, presupuesto, monedaPresupuesto } = parsed.data;

  const projectLookup = await supabaseServer
    .from('proyectos')
    .select('id, monedas')
    .eq('id', proyectoId)
    .eq('empresa_id', session.empresaId)
    .maybeSingle();

  let projectOwned: { id: string; monedas?: string[] | null } | null =
    projectLookup.data;

  if (projectLookup.error) {
    const fallbackLookup = await supabaseServer
      .from('proyectos')
      .select('id')
      .eq('id', proyectoId)
      .eq('empresa_id', session.empresaId)
      .maybeSingle();
    projectOwned = fallbackLookup.data;
  }

  if (!projectOwned) {
    return { data: null, error: 'Proyecto no encontrado en tu organización.' };
  }

  const resolvedBudget =
    presupuesto != null ? Number(presupuesto.toFixed(2)) : null;

  let resolvedCurrency: string | null = null;
  if (resolvedBudget !== null) {
    const projectMonedas =
      Array.isArray(projectOwned.monedas) && projectOwned.monedas.length > 0
        ? projectOwned.monedas
        : ['USD'];
    const currencyCheck = resolveProjectBudgetCurrency(
      monedaPresupuesto,
      projectMonedas
    );
    if (!currencyCheck.ok) {
      return { data: null, error: currencyCheck.error };
    }
    resolvedCurrency = currencyCheck.currency;
  }

  const { data: updated, error: updateErr } = await supabaseServer
    .from('proyectos')
    .update({
      presupuesto: resolvedBudget,
      moneda_presupuesto: resolvedCurrency,
    })
    .eq('id', proyectoId)
    .eq('empresa_id', session.empresaId)
    .select('id, presupuesto, moneda_presupuesto')
    .single();

  if (updateErr || !updated) {
    if (isPendingBudgetMigrationError(updateErr)) {
      return {
        data: null,
        error:
          'Falta ejecutar la migración SQL 022_proyectos_presupuesto_opcional.sql en Supabase (columnas presupuesto y moneda_presupuesto).',
      };
    }
    return {
      data: null,
      error: updateErr?.message || 'No se pudo actualizar el presupuesto del proyecto.',
    };
  }

  revalidatePath('/dashboard/configuracion');
  return {
    data: {
      id: updated.id,
      presupuesto:
        updated.presupuesto != null ? Number(updated.presupuesto) : null,
      moneda_presupuesto: updated.moneda_presupuesto ?? null,
    },
    error: null,
  };
}

/**
 * @name actualizarUsuariosProyecto
 * @description [Business Logic]: Synchronizes the assigned collaborators for an existing
 * project while keeping existing assignment history intact and enforcing strict tenant isolation.
 */
export async function actualizarUsuariosProyecto(rawInput: {
  proyectoId: string;
  usuarioIds: string[];
}) {
  const session = await requireAdminSession();
  const parsed = UpdateProjectUsersSchema.safeParse(rawInput);

  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message || 'Datos de asignación inválidos.';
    return { data: null, error: firstIssue };
  }

  const { proyectoId, usuarioIds } = parsed.data;

  // Verify target project belongs strictly to admin's organization
  const { data: projectOwned, error: projErr } = await supabaseServer
    .from('proyectos')
    .select('id')
    .eq('id', proyectoId)
    .eq('empresa_id', session.empresaId)
    .maybeSingle();

  if (projErr || !projectOwned) {
    return { data: null, error: 'Proyecto no encontrado en tu organización.' };
  }

  const userCheck = await resolveActiveTenantUsers(session.empresaId, usuarioIds);
  if (!userCheck.ok) {
    return { data: null, error: userCheck.error };
  }

  const { data: existingLinks, error: existingErr } = await supabaseServer
    .from('proyecto_usuarios')
    .select('usuario_id')
    .eq('empresa_id', session.empresaId)
    .eq('proyecto_id', proyectoId);

  if (existingErr) {
    if (isPendingProjectMigrationError(existingErr)) {
      return {
        data: null,
        error:
          'Falta ejecutar la migración SQL 019_proyectos_detalle_y_miembros.sql en Supabase.',
      };
    }
    return { data: null, error: 'No se pudo consultar los participantes actuales.' };
  }

  const existingIds = new Set((existingLinks ?? []).map((row) => row.usuario_id));
  const desiredIds = new Set(userCheck.uniqueIds);

  const idsToAdd = userCheck.uniqueIds.filter((id) => !existingIds.has(id));
  const idsToRemove = Array.from(existingIds).filter((id) => !desiredIds.has(id));

  if (idsToAdd.length > 0) {
    const { error: insertErr } = await supabaseServer.from('proyecto_usuarios').insert(
      idsToAdd.map((usuarioId) => ({
        empresa_id: session.empresaId,
        proyecto_id: proyectoId,
        usuario_id: usuarioId,
      }))
    );

    if (insertErr) {
      return {
        data: null,
        error: `No se pudieron agregar los colaboradores seleccionados: ${insertErr.message}`,
      };
    }
  }

  if (idsToRemove.length > 0) {
    const { error: deleteErr } = await supabaseServer
      .from('proyecto_usuarios')
      .delete()
      .eq('empresa_id', session.empresaId)
      .eq('proyecto_id', proyectoId)
      .in('usuario_id', idsToRemove);

    if (deleteErr) {
      return {
        data: null,
        error: `No se pudieron actualizar los colaboradores del proyecto: ${deleteErr.message}`,
      };
    }
  }

  revalidatePath('/dashboard/configuracion');
  return {
    data: {
      proyectoId,
      participantes: userCheck.participants,
    },
    error: null,
  };
}

/**
 * @name toggleProyecto
 * @description [Business Logic]: Activates or deactivates a project.
 */
export async function toggleProyecto(id: string, activo: boolean) {
  const session = await requireAdminSession();
  const { error } = await supabaseServer
    .from('proyectos')
    .update({ activo })
    .eq('id', id)
    .eq('empresa_id', session.empresaId);

  if (error) return { error: error.message };
  revalidatePath('/dashboard/configuracion');
  return { error: null };
}

/**
 * @name eliminarProyecto
 * @description [Business Logic]: Permanently removes a company project.
 */
export async function eliminarProyecto(id: string) {
  const session = await requireAdminSession();
  const { error } = await supabaseServer
    .from('proyectos')
    .delete()
    .eq('id', id)
    .eq('empresa_id', session.empresaId);

  if (error) return { error: error.message };
  revalidatePath('/dashboard/configuracion');
  return { error: null };
}

/**
 * @name crearMetodoPago
 * @description [Business Logic]: Registers a new corporate payment method with a
 * validated visual icon and tenant-verified user assignments inside the caller's company.
 */
export async function crearMetodoPago(rawInput: {
  nombre: string;
  icono: string;
  usuarioIds?: string[];
}) {
  const session = await requireAdminSession();
  const parsed = CreatePaymentMethodSchema.safeParse(rawInput);

  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message || 'Datos del método de pago inválidos.';
    return { data: null, error: firstIssue };
  }

  const userCheck = await resolveActiveTenantUsers(
    session.empresaId,
    parsed.data.usuarioIds
  );
  if (!userCheck.ok) {
    return { data: null, error: userCheck.error };
  }

  const { data: createdMethod, error: createError } = await supabaseServer
    .from('metodos_pago')
    .insert({
      empresa_id: session.empresaId,
      nombre: parsed.data.nombre,
      icono: parsed.data.icono,
      activo: true,
    })
    .select('id, nombre, icono, activo, creado_en')
    .single();

  if (createError || !createdMethod) {
    if (isPendingPaymentMethodMigrationError(createError)) {
      return {
        data: null,
        error:
          'Falta ejecutar la migración SQL 020_metodos_pago_detalle_y_miembros.sql en Supabase (columnas icono/activo y tabla metodo_pago_usuarios).',
      };
    }
    return {
      data: null,
      error: createError?.message || 'No se pudo crear el método de pago.',
    };
  }

  if (userCheck.uniqueIds.length > 0) {
    const linkRows = userCheck.uniqueIds.map((usuarioId) => ({
      empresa_id: session.empresaId,
      metodo_pago_id: createdMethod.id,
      usuario_id: usuarioId,
    }));

    const { error: linkError } = await supabaseServer
      .from('metodo_pago_usuarios')
      .insert(linkRows);

    if (linkError) {
      await supabaseServer
        .from('metodos_pago')
        .delete()
        .eq('id', createdMethod.id)
        .eq('empresa_id', session.empresaId);

      if (isPendingPaymentMethodMigrationError(linkError)) {
        return {
          data: null,
          error:
            'Falta ejecutar la migración SQL 020_metodos_pago_detalle_y_miembros.sql en Supabase (tabla metodo_pago_usuarios).',
        };
      }

      return {
        data: null,
        error: 'No se pudieron asignar los colaboradores seleccionados al método de pago.',
      };
    }
  }

  revalidatePath('/dashboard/configuracion');
  return {
    data: {
      ...createdMethod,
      participantes: userCheck.participants,
    },
    error: null,
  };
}

/**
 * @name actualizarUsuariosMetodoPago
 * @description [Business Logic]: Synchronizes collaborator assignments on an existing
 * payment method while preserving tenant isolation (`empresa_id`) and existing history.
 */
export async function actualizarUsuariosMetodoPago(rawInput: {
  metodoPagoId: string;
  usuarioIds: string[];
}) {
  const session = await requireAdminSession();
  const parsed = UpdatePaymentMethodUsersSchema.safeParse(rawInput);

  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message || 'Datos de asignación inválidos.';
    return { data: null, error: firstIssue };
  }

  const { metodoPagoId, usuarioIds } = parsed.data;

  const { data: methodOwned, error: methodErr } = await supabaseServer
    .from('metodos_pago')
    .select('id')
    .eq('id', metodoPagoId)
    .eq('empresa_id', session.empresaId)
    .maybeSingle();

  if (methodErr || !methodOwned) {
    return { data: null, error: 'Método de pago no encontrado en tu organización.' };
  }

  const userCheck = await resolveActiveTenantUsers(session.empresaId, usuarioIds);
  if (!userCheck.ok) {
    return { data: null, error: userCheck.error };
  }

  const { data: existingLinks, error: existingErr } = await supabaseServer
    .from('metodo_pago_usuarios')
    .select('usuario_id')
    .eq('empresa_id', session.empresaId)
    .eq('metodo_pago_id', metodoPagoId);

  if (existingErr) {
    if (isPendingPaymentMethodMigrationError(existingErr)) {
      return {
        data: null,
        error:
          'Falta ejecutar la migración SQL 020_metodos_pago_detalle_y_miembros.sql en Supabase.',
      };
    }
    return { data: null, error: 'No se pudo consultar los colaboradores actuales.' };
  }

  const existingIds = new Set((existingLinks ?? []).map((row) => row.usuario_id));
  const desiredIds = new Set(userCheck.uniqueIds);

  const idsToAdd = userCheck.uniqueIds.filter((id) => !existingIds.has(id));
  const idsToRemove = Array.from(existingIds).filter((id) => !desiredIds.has(id));

  if (idsToAdd.length > 0) {
    const { error: insertErr } = await supabaseServer.from('metodo_pago_usuarios').insert(
      idsToAdd.map((usuarioId) => ({
        empresa_id: session.empresaId,
        metodo_pago_id: metodoPagoId,
        usuario_id: usuarioId,
      }))
    );

    if (insertErr) {
      return {
        data: null,
        error: `No se pudieron asignar los colaboradores seleccionados: ${insertErr.message}`,
      };
    }
  }

  if (idsToRemove.length > 0) {
    const { error: deleteErr } = await supabaseServer
      .from('metodo_pago_usuarios')
      .delete()
      .eq('empresa_id', session.empresaId)
      .eq('metodo_pago_id', metodoPagoId)
      .in('usuario_id', idsToRemove);

    if (deleteErr) {
      return {
        data: null,
        error: `No se pudieron actualizar los colaboradores del método de pago: ${deleteErr.message}`,
      };
    }
  }

  revalidatePath('/dashboard/configuracion');
  return {
    data: {
      metodoPagoId,
      participantes: userCheck.participants,
    },
    error: null,
  };
}

/**
 * @name toggleMetodoPago
 * @description [Business Logic]: Activates or pauses availability of a corporate payment method.
 */
export async function toggleMetodoPago(id: string, activo: boolean) {
  const session = await requireAdminSession();
  const { error } = await supabaseServer
    .from('metodos_pago')
    .update({ activo })
    .eq('id', id)
    .eq('empresa_id', session.empresaId);

  if (error) {
    if (isPendingPaymentMethodMigrationError(error)) {
      return {
        error:
          'Falta ejecutar la migración SQL 020_metodos_pago_detalle_y_miembros.sql en Supabase.',
      };
    }
    return { error: error.message };
  }
  revalidatePath('/dashboard/configuracion');
  return { error: null };
}

/**
 * @name eliminarMetodoPago
 * @description [Business Logic]: Deletes a company payment method.
 */
export async function eliminarMetodoPago(id: string) {
  const session = await requireAdminSession();
  const { error } = await supabaseServer
    .from('metodos_pago')
    .delete()
    .eq('id', id)
    .eq('empresa_id', session.empresaId);

  if (error) return { error: error.message };
  revalidatePath('/dashboard/configuracion');
  return { error: null };
}

/**
 * @name actualizarMonedaEmpresa
 * @description [Business Logic]: Updates the primary corporate currency.
 */
export async function actualizarMonedaEmpresa(moneda: string) {
  const session = await requireAdminSession();
  const { error } = await supabaseServer
    .from('empresas')
    .update({ moneda })
    .eq('id', session.empresaId);

  if (error) return { error: error.message };

  revalidatePath('/dashboard/configuracion');
  revalidatePath('/dashboard');
  return { error: null };
}

/**
 * @name actualizarExencionFiscalUsa
 * @description [Business Logic]: Toggles the US Sales Tax Exemption status for the active company.
 */
export async function actualizarExencionFiscalUsa(usTaxExempt: boolean) {
  const session = await requireAdminSession();
  const { error } = await supabaseServer
    .from('empresas')
    .update({ us_tax_exempt: Boolean(usTaxExempt) })
    .eq('id', session.empresaId);

  if (error) return { error: error.message };

  revalidatePath('/dashboard/configuracion');
  return { error: null };
}

/**
 * @name subirCertificadoTaxExempt
 * @description [Business Logic]: Uploads a tax-exempt certificate (PDF, PNG, JPG) to Supabase Storage,
 * sets the company public certificate URL, and activates `us_tax_exempt = true`.
 */
export async function subirCertificadoTaxExempt(formData: FormData) {
  const session = await requireAdminSession();
  const file = formData.get('file') as File | null;

  if (!file || !(file instanceof File) || file.size === 0) {
    return { error: 'Por favor selecciona un archivo válido (PDF, PNG o JPG).' };
  }

  // File size limit: 10 MB
  if (file.size > 10 * 1024 * 1024) {
    return { error: 'El archivo excede el tamaño máximo permitido de 10 MB.' };
  }

  const allowedTypes = ['application/pdf', 'image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
  if (!allowedTypes.includes(file.type)) {
    return { error: 'Formato no permitido. Solo se aceptan archivos PDF, PNG o JPG.' };
  }

  const extension = file.name.split('.').pop() || 'pdf';
  const fileName = `${session.empresaId}/tax_exempt_certificate_${Date.now()}.${extension}`;
  const fileBuffer = Buffer.from(await file.arrayBuffer());

  const { error: uploadError } = await supabaseServer.storage
    .from('certificados_fiscales')
    .upload(fileName, fileBuffer, {
      contentType: file.type,
      upsert: true,
    });

  if (uploadError) {
    console.error('❌ [subirCertificadoTaxExempt] Storage upload error:', uploadError);
    return { error: `Error al subir el archivo: ${uploadError.message}` };
  }

  const { data: urlData } = supabaseServer.storage
    .from('certificados_fiscales')
    .getPublicUrl(fileName);

  const publicUrl = urlData.publicUrl;

  const { error: updateError } = await supabaseServer
    .from('empresas')
    .update({
      url_certificado_tax_exempt: publicUrl,
      us_tax_exempt: true,
    })
    .eq('id', session.empresaId);

  if (updateError) {
    return { error: updateError.message };
  }

  revalidatePath('/dashboard/configuracion');
  return { error: null, url: publicUrl };
}

/**
 * @name eliminarCertificadoTaxExempt
 * @description [Business Logic]: Removes the stored tax-exempt certificate URL for the company.
 */
export async function eliminarCertificadoTaxExempt() {
  const session = await requireAdminSession();
  const { error } = await supabaseServer
    .from('empresas')
    .update({
      url_certificado_tax_exempt: null,
    })
    .eq('id', session.empresaId);

  if (error) return { error: error.message };

  revalidatePath('/dashboard/configuracion');
  return { error: null };
}

/**
 * @name guardarCertificadoFiscalUsa
 * @description [Business Logic]: Uploads and updates the optional US fiscal certificate
 * (Tax-Exempt, Resale Certificate, 501(c)(3)) with a customizable business title.
 * Allows employees to query and download the document via WhatsApp during purchases in the US.
 */
export async function guardarCertificadoFiscalUsa(formData: FormData) {
  const session = await requireAdminSession();
  const nombre = ((formData.get('nombre') as string | null) || '').trim();
  const file = formData.get('file') as File | null;

  let publicUrl: string | null = null;

  if (file && file instanceof File && file.size > 0) {
    if (file.size > 10 * 1024 * 1024) {
      return { error: 'El archivo excede el tamaño máximo permitido de 10 MB.' };
    }

    const allowedTypes = ['application/pdf', 'image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
    if (!allowedTypes.includes(file.type)) {
      return { error: 'Formato no permitido. Solo se aceptan archivos PDF, PNG o JPG.' };
    }

    const extension = file.name.split('.').pop() || 'pdf';
    const fileName = `${session.empresaId}/usa_fiscal_cert_${Date.now()}.${extension}`;
    const fileBuffer = Buffer.from(await file.arrayBuffer());

    const { error: uploadError } = await supabaseServer.storage
      .from('certificados_fiscales')
      .upload(fileName, fileBuffer, {
        contentType: file.type,
        upsert: true,
      });

    if (uploadError) {
      console.error('❌ [guardarCertificadoFiscalUsa] Storage upload error:', uploadError);
      return { error: `Error al subir el archivo: ${uploadError.message}` };
    }

    const { data: urlData } = supabaseServer.storage
      .from('certificados_fiscales')
      .getPublicUrl(fileName);

    publicUrl = urlData.publicUrl;
  }

  // Build update payload defensively
  const updatePayload: Record<string, unknown> = {};
  if (nombre) {
    updatePayload.nombre_certificado_usa = nombre;
  }
  if (publicUrl) {
    updatePayload.url_certificado_usa = publicUrl;
    updatePayload.url_certificado_tax_exempt = publicUrl;
    updatePayload.us_tax_exempt = true;
  }

  if (Object.keys(updatePayload).length > 0) {
    let { error: updateError } = await supabaseServer
      .from('empresas')
      .update(updatePayload)
      .eq('id', session.empresaId);

    // If migration 010 hasn't been executed yet in remote DB, fallback to legacy columns
    if (updateError && (updateError.message?.includes('nombre_certificado_usa') || updateError.code === '42703')) {
      delete updatePayload.nombre_certificado_usa;
      delete updatePayload.url_certificado_usa;
      if (Object.keys(updatePayload).length > 0) {
        const retry = await supabaseServer
          .from('empresas')
          .update(updatePayload)
          .eq('id', session.empresaId);
        updateError = retry.error;
      } else {
        updateError = null;
      }
    }

    if (updateError) {
      return { error: updateError.message };
    }
  }

  revalidatePath('/dashboard/configuracion');
  return { error: null, url: publicUrl, nombre };
}

/**
 * @name eliminarCertificadoFiscalUsa
 * @description [Business Logic]: Removes the optional US fiscal certificate and its title
 * from the company configuration.
 */
export async function eliminarCertificadoFiscalUsa() {
  const session = await requireAdminSession();
  const updatePayload: Record<string, unknown> = {
    url_certificado_usa: null,
    nombre_certificado_usa: null,
    url_certificado_tax_exempt: null,
  };

  let { error } = await supabaseServer
    .from('empresas')
    .update(updatePayload)
    .eq('id', session.empresaId);

  if (error && (error.message?.includes('nombre_certificado_usa') || error.code === '42703')) {
    delete updatePayload.nombre_certificado_usa;
    delete updatePayload.url_certificado_usa;
    const retry = await supabaseServer
      .from('empresas')
      .update(updatePayload)
      .eq('id', session.empresaId);
    error = retry.error;
  }

  if (error) return { error: error.message };

  revalidatePath('/dashboard/configuracion');
  return { error: null };
}

import {
  obtenerCategoriasEmpresa as _obtenerCategoriasEmpresa,
  crearCategoriaPersonalizada as _crearCategoriaPersonalizada,
  actualizarLimiteDiarioCategoria as _actualizarLimiteDiarioCategoria,
  toggleCategoriaActiva as _toggleCategoriaActiva,
  eliminarCategoriaPersonalizada as _eliminarCategoriaPersonalizada,
} from '@/app/actions/categorias.actions';

// Re-export category actions for unified organizational dashboard usage
export async function obtenerCategoriasEmpresa(empresaId: string) {
  return await _obtenerCategoriasEmpresa(empresaId);
}

export async function crearCategoriaPersonalizada(input: {
  nombre: string;
  descripcion?: string;
  icono?: string;
  limiteDiarioUsd?: number;
}) {
  return await _crearCategoriaPersonalizada(input);
}

export async function actualizarLimiteDiarioCategoria(input: {
  categoriaId: string;
  limiteDiarioUsd: number;
}) {
  return await _actualizarLimiteDiarioCategoria(input);
}

export async function toggleCategoriaActiva(input: {
  categoriaId: string;
  activa: boolean;
}) {
  return await _toggleCategoriaActiva(input);
}

export async function eliminarCategoriaPersonalizada(input: { categoriaId: string }) {
  return await _eliminarCategoriaPersonalizada(input);
}

/**
 * @name darDeBajaMiembro
 * @description [Business Logic]: Deactivates a company member (`activo = false`, `status = 'INACTIVE'`),
 * immediately freeing up their WhatsApp phone number so it can be registered or claimed in another
 * tenant without uniqueness collision errors.
 */
export async function darDeBajaMiembro(usuarioId: string) {
  const session = await requireAdminSession();

  // Protect administrator against self-deactivation
  if (usuarioId === session.userId) {
    return { error: 'No puedes darte de baja a ti mismo como administrador activo.' };
  }

  const { error } = await supabaseServer
    .from('usuarios')
    .update({
      activo: false,
      status: 'INACTIVE',
    })
    .eq('id', usuarioId)
    .eq('empresa_id', session.empresaId);

  if (error) {
    return { error: `Error al dar de baja al colaborador: ${error.message}` };
  }

  revalidatePath('/dashboard/configuracion');
  return { error: null };
}

/**
 * @name reactivarMiembro
 * @description [Business Logic]: Reactivates a deactivated company member (`activo = true`, `status = 'ACTIVE'`).
 * The DB trigger `trg_validar_unicidad_telefono_usuario` will verify if the phone number is still free or whitelisted.
 */
export async function reactivarMiembro(usuarioId: string) {
  const session = await requireAdminSession();

  const { error } = await supabaseServer
    .from('usuarios')
    .update({
      activo: true,
      status: 'ACTIVE',
    })
    .eq('id', usuarioId)
    .eq('empresa_id', session.empresaId);

  if (error) {
    if (error.code === '23505' || error.message?.includes('TELEFONO_DUPLICADO')) {
      return {
        error:
          'No se puede reactivar: el número de teléfono ya está en uso por otro usuario activo en Rendy.',
      };
    }
    return { error: `Error al reactivar al colaborador: ${error.message}` };
  }

  revalidatePath('/dashboard/configuracion');
  return { error: null };
}

