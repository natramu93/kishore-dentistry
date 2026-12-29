import "server-only";

import { db } from "./db";
import {
  recordLeadActivity,
  requireActiveDoctorForBranch,
  throwMappedDatabaseError,
} from "./helpers";
import type { AuthContext } from "@/lib/auth/context";
import {
  assertBranchAccess,
  assertLeadWriteAccess,
} from "@/lib/auth/guards";
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "@/lib/errors";
import {
  EMPTY_UUID,
  assertAppointmentStatus,
  assertIsoDateTime,
  assertUuid,
  normalizePagination,
} from "@/lib/validation";
import type { Appointment, Json } from "@/lib/database.types";
import { buildAppointmentWhatsAppUrl } from "@/lib/appointments/whatsapp";
import { appointmentDisplayPurpose, type AppointmentDetails } from "@/lib/appointments/details";

export type AppointmentWithRefs = Pick<Appointment, "id" | "lead_id" | "scheduled_at" | "status" | "referring_doctor_name"> & {
  displayPurpose: string;
  lead: {
    id: string;
    name: string;
    mobile?: string | null;
    status: string;
    assignee_id: string | null;
  } | null;
  doctor: { full_name: string } | null;
  branch: { name: string; code: string } | null;
};

export async function listAppointments(
  ctx: AuthContext,
  opts: {
    from?: string;
    to?: string;
    branchId?: string;
    doctorId?: string;
    status?: Appointment["status"];
    page?: number;
    pageSize?: number;
  } = {}
): Promise<{
  appointments: AppointmentWithRefs[];
  total: number;
  page: number;
  pageSize: number;
}> {
  const { page, pageSize } = normalizePagination(opts.page, opts.pageSize);
  const leadProjection = ctx.role === "doctor"
    ? "id, name, status, assignee_id"
    : "id, name, mobile, status, assignee_id";
  let query = db
    .from("appointments")
    .select(
      `id, lead_id, scheduled_at, status, referring_doctor_name, purpose,
       treatments!treatments_appointment_id_fkey(treatment_name, catalog:treatment_types!treatments_treatment_type_id_fkey(name)),
       lead:leads!inner(${leadProjection}), doctor:doctors(full_name), branch:branches(name, code)`,
      { count: "exact" }
    )
    .order("scheduled_at");

  if (ctx.role !== "admin") {
    query = query.in(
      "branch_id",
      ctx.branchIds.length ? [...ctx.branchIds] : [EMPTY_UUID]
    );
  }
  if (opts.branchId) {
    const branchId = assertUuid(opts.branchId, "Branch");
    assertBranchAccess(ctx, branchId);
    query = query.eq("branch_id", branchId);
  }
  if (opts.from) query = query.gte("scheduled_at", assertIsoDateTime(opts.from, "Start date"));
  if (opts.to) query = query.lt("scheduled_at", assertIsoDateTime(opts.to, "End date"));
  if (opts.status) query = query.eq("status", assertAppointmentStatus(opts.status));
  if (opts.doctorId) query = query.eq("doctor_id", assertUuid(opts.doctorId, "Doctor"));
  if (ctx.role === "doctor") {
    query = query.eq("doctor_id", ctx.doctorId ?? EMPTY_UUID);
  }
  if (ctx.role === "front_office") {
    query = query.or(`assignee_id.eq.${ctx.userId},assignee_id.is.null`, {
      referencedTable: "lead",
    });
  }

  const from = (page - 1) * pageSize;
  const { data, error, count } = await query.range(
    from,
    from + pageSize - 1
  );
  if (error) throw error;
  return {
    appointments: data.map(({ purpose, treatments, ...row }) => ({
      ...row,
      displayPurpose: appointmentDisplayPurpose(purpose, treatments.map((item) => item.treatment_name || item.catalog?.name || null)),
    })) as AppointmentWithRefs[],
    total: count ?? 0,
    page,
    pageSize,
  };
}

export async function updateAppointment(
  ctx: AuthContext,
  id: string,
  input: AppointmentDetails & {
    scheduled_at?: string;
    doctor_id?: string | null;
    notes?: string | null;
  },
  expectedLeadId?: string
): Promise<{ lead_id: string }> {
  const appointmentId = assertUuid(id, "Appointment");
  const lookup = await db
    .from("appointments")
    .select("branch_id, status, lead_id, lead:leads(assignee_id)")
    .eq("id", appointmentId)
    .maybeSingle();
  if (lookup.error) throw lookup.error;
  const appointment = lookup.data;
  if (!appointment) throw new NotFoundError("Appointment");
  if (
    expectedLeadId &&
    appointment.lead_id !== assertUuid(expectedLeadId, "Patient")
  ) {
    throw new ValidationError("Appointment does not belong to this patient");
  }
  if (ctx.role === "doctor") {
    throw new AuthorizationError("Ask Front Office or Operations to reschedule an appointment");
  }
  const assignee = (appointment.lead as { assignee_id: string | null } | null)?.assignee_id;
  assertLeadWriteAccess(ctx, {
    branch_id: appointment.branch_id,
    assignee_id: assignee ?? null,
  });
  if (appointment.status !== "scheduled") {
    throw new ConflictError("Only scheduled appointments can be rescheduled");
  }

  const patch: Partial<
    Pick<Appointment, "scheduled_at" | "doctor_id" | "notes" | "referring_doctor_name" | "purpose">
  > = {};
  if (input.scheduled_at !== undefined) {
    patch.scheduled_at = assertIsoDateTime(input.scheduled_at, "Appointment date");
  }
  if (input.doctor_id !== undefined) {
    if (input.doctor_id) {
      await requireActiveDoctorForBranch(input.doctor_id, appointment.branch_id);
      patch.doctor_id = input.doctor_id;
    } else {
      patch.doctor_id = null;
    }
  }
  if (input.notes !== undefined) {
    if (input.notes && input.notes.length > 4_000) {
      throw new ValidationError("Appointment notes are too long");
    }
    patch.notes = input.notes;
  }
  if (input.referring_doctor_name !== undefined) patch.referring_doctor_name = input.referring_doctor_name;
  if (input.purpose !== undefined) patch.purpose = input.purpose;
  if (!Object.keys(patch).length) return { lead_id: appointment.lead_id };

  const updateResult = await db
    .from("appointments")
    .update(patch)
    .eq("id", appointmentId)
    .eq("status", "scheduled")
    .select("id")
    .maybeSingle();
  if (updateResult.error) throwMappedDatabaseError(updateResult.error, "Appointment");
  if (!updateResult.data) {
    throw new ConflictError("Appointment changed while you were editing it");
  }

  await recordLeadActivity({
    lead_id: appointment.lead_id,
    actor_id: ctx.userId,
    type: "appointment",
    detail: {
      event: "rescheduled",
      appointment_id: appointmentId,
      ...(patch.scheduled_at ? { scheduled_at: patch.scheduled_at } : {}),
      ...(input.doctor_id !== undefined ? { doctor_id: input.doctor_id } : {}),
    },
  });
  return { lead_id: appointment.lead_id };
}

/** Create an additional appointment when the lead already has a booking. */
export async function createAdditionalAppointment(
  ctx: AuthContext,
  leadIdValue: string,
  input: AppointmentDetails & {
    scheduled_at: string;
    doctor_id?: string | null;
    notes?: string | null;
  }
): Promise<{ lead_id: string; scheduled_at: string }> {
  const leadId = assertUuid(leadIdValue, "Patient");
  const { data: lead, error: leadError } = await db
    .from("leads")
    .select("id, branch_id, assignee_id, status")
    .eq("id", leadId)
    .is("deleted_at", null)
    .maybeSingle();
  if (leadError) throw leadError;
  if (!lead) throw new NotFoundError("Patient");
  assertLeadWriteAccess(ctx, lead);
  if (lead.status !== "appointment_booked") {
    throw new ConflictError("The patient no longer has a booked appointment. Refresh and try again.");
  }

  const scheduledAt = assertIsoDateTime(input.scheduled_at, "Appointment date");
  const doctorId = input.doctor_id ? assertUuid(input.doctor_id, "Doctor") : null;
  if (doctorId) await requireActiveDoctorForBranch(doctorId, lead.branch_id);

  const { data: created, error } = await db
    .from("appointments")
    .insert({
      lead_id: leadId,
      doctor_id: doctorId,
      scheduled_at: scheduledAt,
      notes: input.notes ?? null,
      referring_doctor_name: input.referring_doctor_name ?? null,
      purpose: input.purpose ?? null,
      created_by: ctx.userId,
    })
    .select("id, scheduled_at")
    .single();
  if (error) throwMappedDatabaseError(error, "Appointment");

  await recordLeadActivity({
    lead_id: leadId,
    actor_id: ctx.userId,
    type: "appointment",
    detail: {
      event: "booked",
      appointment_id: created.id,
      scheduled_at: created.scheduled_at,
    },
  });
  return { lead_id: leadId, scheduled_at: created.scheduled_at };
}

/** Build a patient message from saved CRM contact and branch details. */
export async function appointmentWhatsAppUrl(
  ctx: AuthContext,
  leadIdValue: string,
  scheduledAt: string
): Promise<string | undefined> {
  const leadId = assertUuid(leadIdValue, "Patient");
  const { data: lead, error: leadError } = await db
    .from("leads")
    .select("id, branch_id, assignee_id, name, title, mobile")
    .eq("id", leadId)
    .is("deleted_at", null)
    .maybeSingle();
  if (leadError) throw leadError;
  if (!lead) throw new NotFoundError("Patient");
  assertLeadWriteAccess(ctx, lead);
  if (!lead.mobile) return undefined;

  const { data: branch, error: branchError } = await db
    .from("branches")
    .select("name, address, phone, company_name, appointment_whatsapp_enabled")
    .eq("id", lead.branch_id)
    .maybeSingle();
  if (branchError) throw branchError;
  if (!branch) throw new NotFoundError("Center");
  if (!branch.appointment_whatsapp_enabled) return undefined;

  return buildAppointmentWhatsAppUrl({
    patientName: lead.name,
    patientTitle: lead.title,
    patientMobile: lead.mobile,
    scheduledAt,
    centerName: branch.company_name
      ? `${branch.company_name} — ${branch.name}`
      : branch.name,
    centerAddress: branch.address,
    centerPhone: branch.phone,
  });
}

async function loadOwnScheduledAppointment(ctx: AuthContext, appointmentIdValue: string) {
  const appointmentId = assertUuid(appointmentIdValue, "Appointment");
  if (ctx.role !== "doctor" || !ctx.doctorId) {
    throw new AuthorizationError("Only a linked doctor can update this appointment");
  }
  const result = await db
    .from("appointments")
    .select("id, lead_id, branch_id, doctor_id, status")
    .eq("id", appointmentId)
    .maybeSingle();
  if (result.error) throw result.error;
  if (!result.data) throw new NotFoundError("Appointment");
  if (result.data.doctor_id !== ctx.doctorId) {
    throw new AuthorizationError("This appointment is not on your schedule");
  }
  if (result.data.status !== "scheduled") {
    throw new ConflictError("Only a scheduled appointment can be updated");
  }
  return result.data;
}

export async function doctorMarkNoShow(
  ctx: AuthContext,
  appointmentId: string
): Promise<{ lead_id: string }> {
  const appointment = await loadOwnScheduledAppointment(ctx, appointmentId);
  const { error } = await db.rpc("transition_lead", {
    p_lead_id: appointment.lead_id,
    p_to: "missed",
    p_actor: ctx.userId,
    p_payload: { appointment_id: appointment.id } as Json,
  });
  if (error) throwMappedDatabaseError(error, "Appointment");
  return { lead_id: appointment.lead_id };
}
