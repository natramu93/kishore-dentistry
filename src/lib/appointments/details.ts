import { z } from "zod";

export const REFERRING_DOCTOR_MAX = 200;
export const APPOINTMENT_PURPOSE_MAX = 500;

export const appointmentDetailsSchema = z.object({
  referring_doctor_name: z.string().trim().max(REFERRING_DOCTOR_MAX, "Referring doctor name is too long")
    .transform((value) => value || null).nullish(),
  purpose: z.string().trim().max(APPOINTMENT_PURPOSE_MAX, "Appointment purpose is too long")
    .transform((value) => value || null).nullish(),
});

export type AppointmentDetails = z.infer<typeof appointmentDetailsSchema>;

export function appointmentDisplayPurpose(purpose: string | null, treatmentNames: (string | null)[]): string {
  return purpose?.trim() || [...new Set(treatmentNames.map((name) => name?.trim()).filter(Boolean))].join("; ");
}
