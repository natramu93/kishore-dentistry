import { z } from "zod";
import type { LeadStatus } from "@/lib/database.types";
import { appointmentDetailsSchema } from "@/lib/appointments/details";

// Single source of truth for the pipeline (mirrored by the DB trigger
// crm.validate_lead_transition — keep both in sync).
export const ALLOWED_TRANSITIONS: Record<LeadStatus, LeadStatus[]> = {
  open: ["assigned", "dropped"],
  assigned: ["open", "appointment_booked", "dropped"],
  appointment_booked: ["appointment_booked", "visited_treated", "missed", "assigned", "dropped"],
  visited_treated: ["appointment_booked", "dropped"],
  // Historical records can return to booking, but no transition creates this stage.
  follow_up: ["appointment_booked", "dropped"],
  missed: ["assigned", "dropped"],
  closed: [],
  dropped: [],
};

export function canTransition(from: LeadStatus, to: LeadStatus): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

export const STATUS_LABELS: Record<LeadStatus, string> = {
  open: "Open",
  assigned: "Assigned",
  appointment_booked: "Appointment Booked",
  visited_treated: "Visited / Treated",
  follow_up: "Awaiting appointment (legacy)",
  closed: "Closed",
  dropped: "Dropped",
  missed: "Missed",
};

// Pipeline order for the status stepper (terminal states shown separately)
export const PIPELINE_ORDER: LeadStatus[] = [
  "open",
  "assigned",
  "appointment_booked",
  "visited_treated",
];

// Per-transition payload schemas, validated in the server action
export const transitionPayloadSchemas = {
  assigned: z
    .object({
      assignee_id: z.string().uuid().optional(),
      cancelled_appointment_id: z.string().uuid().optional(),
    })
    .refine((value) => value.assignee_id || value.cancelled_appointment_id, {
      message: "An assignee or appointment to cancel is required",
    }),
  appointment_booked: appointmentDetailsSchema.extend({
    scheduled_at: z.string().min(1).max(64),
    doctor_id: z.string().uuid().optional().or(z.literal("")),
    notes: z.string().trim().max(4_000).optional(),
  }),
  visited_treated: z.object({
    appointment_id: z.string().uuid().optional(),
    treatment_type_id: z.string().uuid().optional().or(z.literal("")),
    doctor_id: z.string().uuid().optional().or(z.literal("")),
    cost: z.coerce.number().finite().min(0).max(100_000_000).optional(),
    notes: z.string().trim().max(4_000).optional(),
  }),
  missed: z.object({
    appointment_id: z.string().uuid().optional(),
  }),
  closed: z.object({}),
  dropped: z.object({
    reason: z.string().trim().max(1_000).optional(),
    appointment_id: z.string().uuid().optional(),
  }),
  open: z.object({}),
} satisfies Partial<Record<LeadStatus, z.ZodTypeAny>>;
