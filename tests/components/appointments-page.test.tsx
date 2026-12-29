import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import AppointmentsPage from "@/app/(app)/appointments/page";
import { getAuthContext } from "@/lib/auth/context";

vi.mock("@/lib/auth/context", () => ({ getAuthContext: vi.fn().mockResolvedValue({ role: "operations" }) }));
vi.mock("@/data/appointments", () => ({ listAppointments: vi.fn().mockResolvedValue({
  appointments: [{
    id: "visit-1", lead_id: "patient-1", scheduled_at: "2026-10-15T04:00:00Z", status: "completed",
    referring_doctor_name: "Dr. Referral", displayPurpose: "Crown review",
    lead: { id: "patient-1", name: "Test Patient", mobile: "9000000000", status: "visited_treated" },
    doctor: { full_name: "Dr. Treating" }, branch: { name: "Test Center" },
  }],
  total: 1, page: 1, pageSize: 20,
}) }));
vi.mock("@/data/branches", () => ({ listMyBranches: vi.fn().mockResolvedValue([]) }));
vi.mock("@/data/catalogs", () => ({ listDoctors: vi.fn().mockResolvedValue([]) }));
vi.mock("@/components/appointments/date-picker", () => ({ AppointmentDatePicker: () => null }));
vi.mock("@/components/appointments/doctor-actions", () => ({ DoctorAppointmentActions: () => null }));

afterEach(cleanup);

it("shows referral and purpose in the status table and in the compact patient cell", async () => {
  render(await AppointmentsPage({ searchParams: Promise.resolve({ view: "all" }) }));
  const table = within(screen.getByRole("table", { name: "Appointments" }));
  expect(table.getByRole("columnheader", { name: /referring doctor/i })).toBeInTheDocument();
  expect(table.getByRole("columnheader", { name: /purpose \/ treatment/i })).toBeInTheDocument();
  expect(table.getByRole("cell", { name: "Dr. Referral" })).toBeInTheDocument();
  expect(table.getByRole("cell", { name: "Crown review" })).toBeInTheDocument();
  expect(table.getByText("Referred by: Dr. Referral")).toBeInTheDocument();
  expect(table.getByText("Purpose / treatment: Crown review")).toBeInTheDocument();
});

it("shows the visit details to the assigned doctor's view without rendering the patient number", async () => {
  vi.mocked(getAuthContext).mockResolvedValueOnce({ role: "doctor" } as Awaited<ReturnType<typeof getAuthContext>>);
  render(await AppointmentsPage({ searchParams: Promise.resolve({ view: "all" }) }));
  const table = within(screen.getByRole("table", { name: "My appointments" }));
  expect(table.getByRole("cell", { name: "Dr. Referral" })).toBeInTheDocument();
  expect(table.getByRole("cell", { name: "Crown review" })).toBeInTheDocument();
  expect(table.queryByText("9000000000")).not.toBeInTheDocument();
});
