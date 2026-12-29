import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath:vi.fn() }));
vi.mock("next/navigation", () => ({ redirect:vi.fn() }));
vi.mock("@/lib/auth/context", () => ({ getAuthContext:vi.fn().mockResolvedValue({ userId:"staff-1",role:"operations" }) }));
vi.mock("@/lib/rate-limit", () => ({ assertActionRateLimit:vi.fn() }));
vi.mock("@/data/leads", () => ({ getLead:vi.fn(),transitionLead:vi.fn() }));
vi.mock("@/data/appointments", () => ({ updateAppointment:vi.fn(),createAdditionalAppointment:vi.fn(),appointmentWhatsAppUrl:vi.fn() }));
vi.mock("@/data/comments", () => ({}));
import * as appointments from "@/data/appointments";
import * as leads from "@/data/leads";
import { rescheduleAppointmentAction } from "@/actions/appointments";
import { transitionLeadAction } from "@/actions/leads";
const leadId="c2600000-0000-4000-8000-000000000003";
const appointmentId="c2600000-0000-4000-8000-000000000004";
function input() {
  const form=new FormData();form.set("scheduled_at","2026-10-15T09:30");return form;
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(appointments.updateAppointment).mockResolvedValue({ lead_id:leadId });
  vi.mocked(appointments.appointmentWhatsAppUrl).mockResolvedValue("https://wa.me/?text=test");
});
describe("start-only booking and rescheduling actions", () => {
  it.each([
    ["2026-10-18T00:00", "2026-10-17T18:30:00.000Z"],
    ["2026-10-18T07:15", "2026-10-18T01:45:00.000Z"],
    ["2026-10-18T23:59", "2026-10-18T18:29:00.000Z"],
  ])("books and reschedules an out-of-hours Sunday time: %s", async (localTime, utcTime) => {
    vi.mocked(leads.getLead).mockResolvedValue({ id:leadId,status:"assigned" } as Awaited<ReturnType<typeof leads.getLead>>);
    const form = input(); form.set("scheduled_at", localTime);
    expect(await transitionLeadAction(leadId,"appointment_booked",form)).toMatchObject({ ok:true });
    expect(leads.transitionLead).toHaveBeenCalledWith(expect.anything(),leadId,"appointment_booked",{ scheduled_at:utcTime });
    expect(await rescheduleAppointmentAction(appointmentId,leadId,form)).toMatchObject({ ok:true });
    expect(appointments.updateAppointment).toHaveBeenCalledWith(expect.anything(),appointmentId,expect.objectContaining({ scheduled_at:utcTime }),leadId);
  });
  it("reschedules with no duration field while retaining the WhatsApp handoff", async () => {
    const form=input();form.set("duration_minutes","invalid stale value");
    expect(await rescheduleAppointmentAction(appointmentId,leadId,form)).toEqual({ ok:true,whatsappUrl:"https://wa.me/?text=test" });
    expect(appointments.updateAppointment).toHaveBeenCalledWith(expect.anything(),appointmentId,{ scheduled_at:"2026-10-15T04:00:00.000Z",doctor_id:null,notes:null },leadId);
  });
  it.each(["assigned", "appointment_booked"] as const)("passes trimmed booking details through the %s flow", async (status) => {
    vi.mocked(leads.getLead).mockResolvedValue({ id: leadId, status } as Awaited<ReturnType<typeof leads.getLead>>);
    const form = input();
    form.set("referring_doctor_name", "  Dr. Example  ");
    form.set("purpose", "  Crown review  ");
    expect(await transitionLeadAction(leadId, "appointment_booked", form)).toMatchObject({ ok: true });
    const details = expect.objectContaining({ referring_doctor_name: "Dr. Example", purpose: "Crown review" });
    if (status === "assigned") expect(leads.transitionLead).toHaveBeenCalledWith(expect.anything(), leadId, "appointment_booked", details);
    else expect(appointments.createAdditionalAppointment).toHaveBeenCalledWith(expect.anything(), leadId, details);
    expect(appointments.appointmentWhatsAppUrl).toHaveBeenCalledWith(expect.anything(), leadId, "2026-10-15T04:00:00.000Z");
  });
  it("can clear the referral on reschedule and rejects an overlong purpose", async () => {
    const form = input();
    form.set("referring_doctor_name", "   ");
    form.set("purpose", "Review");
    expect(await rescheduleAppointmentAction(appointmentId, leadId, form)).toMatchObject({ ok: true });
    expect(appointments.updateAppointment).toHaveBeenCalledWith(expect.anything(), appointmentId,
      expect.objectContaining({ referring_doctor_name: null, purpose: "Review" }), leadId);
    form.set("purpose", "a".repeat(501));
    expect(await rescheduleAppointmentAction(appointmentId, leadId, form)).toEqual({ ok: false, error: "Appointment purpose is too long" });
    expect(appointments.updateAppointment).toHaveBeenCalledTimes(1);
  });
  it.each(["assigned","appointment_booked","visited_treated","follow_up"] as const)("books from %s with a start time only", async (status) => {
    vi.mocked(leads.getLead).mockResolvedValue({ id:leadId,status } as Awaited<ReturnType<typeof leads.getLead>>);
    const form=input();form.set("duration_minutes","0");
    expect(await transitionLeadAction(leadId,"appointment_booked",form)).toMatchObject({ ok:true });
    if(status!=="appointment_booked") {
      expect(leads.transitionLead).toHaveBeenCalledWith(expect.anything(),leadId,"appointment_booked",{ scheduled_at:"2026-10-15T04:00:00.000Z" });
    } else {
      expect(appointments.createAdditionalAppointment).toHaveBeenCalledWith(expect.anything(),leadId,{ scheduled_at:"2026-10-15T04:00:00.000Z",doctor_id:null,notes:null });
    }
  });
  it("rejects an old follow-up submission without creating reminders or preparing WhatsApp", async () => {
    const form = new FormData(); form.set("due_at", "2030-10-22T09:00");
    expect(await transitionLeadAction(leadId, "follow_up", form)).toEqual({
      ok: false, error: "Follow-up scheduling has been retired. Use Book appointment.",
    });
    expect(leads.transitionLead).not.toHaveBeenCalled();
    expect(appointments.createAdditionalAppointment).not.toHaveBeenCalled();
    expect(appointments.appointmentWhatsAppUrl).not.toHaveBeenCalled();
  });
});
