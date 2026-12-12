import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import NewInvoicePage from "@/app/(app)/invoices/new/page";
import NewCaseSheetPage from "@/app/(app)/case-sheets/new/page";
import { listInvoiceEligibleTreatments, listInvoiceTreatmentCatalog } from "@/data/invoices";
import { getCaseSheetFormContext } from "@/data/case-sheets";
import { listDoctors } from "@/data/catalogs";
import { getAuthContext } from "@/lib/auth/context";
import { listMyBranches } from "@/data/branches";
import { listLeads } from "@/data/leads";

const ids = vi.hoisted(() => ({
  patient: "9e9b02d5-f1cc-4fdb-9b29-fb7561f97881",
  home: "7a85a987-2bc9-490d-af86-caf2874f3bf5",
  branch: "dc40bb60-01d0-4ddd-b36d-3a63c3223165",
  user: "0a7490f6-cde7-45e9-b4bc-d6c18e880948",
}));
const multiCenterContext = {
  role: "operations", userId: ids.user, branchIds: [ids.home, ids.branch],
  fullName: "Test Operations", email: "ops@example.test", doctorId: null,
} as unknown as Awaited<ReturnType<typeof getAuthContext>>;
const multiCenters = [
  { id: ids.home, name: "Home Center" },
  { id: ids.branch, name: "Care Center" },
] as Awaited<ReturnType<typeof listMyBranches>>;
const fixture = vi.hoisted(() => ({ name: "Synthetic Patient", branch: { name: "Home Center" }, assignee_id: "home-user" }));
vi.mock("@/lib/auth/context", () => ({ getAuthContext: vi.fn().mockResolvedValue({
  role: "front_office", userId: ids.user, branchIds: [ids.branch],
}) }));
vi.mock("@/data/leads", () => ({ getLead: vi.fn().mockResolvedValue({ id: ids.patient, branch_id: ids.home, ...fixture }), listLeads: vi.fn() }));
vi.mock("@/data/branches", () => ({ listMyBranches: vi.fn().mockResolvedValue([{ id: ids.branch, name: "Care Center" }]) }));
vi.mock("@/data/catalogs", () => ({ listDoctors: vi.fn().mockResolvedValue([]), listMedicationSuggestions: vi.fn().mockResolvedValue([]) }));
vi.mock("@/data/invoices", () => ({
  listInvoiceEligibleTreatments: vi.fn().mockResolvedValue([]),
  listInvoiceTreatmentCatalog: vi.fn().mockResolvedValue([]),
  getPatientInvoiceSummary: vi.fn().mockResolvedValue({ balance_due: 400 }),
}));
vi.mock("@/data/case-sheets", () => ({
  getCaseSheetFormContext: vi.fn().mockResolvedValue({ lead: { id: ids.patient, branch_id: ids.home, ...fixture }, appointment: null }),
  listTreatmentCodes: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/data/treatment-progress", () => ({ getPatientTreatmentProgress: vi.fn().mockResolvedValue({
  planned: { records: [], total: 0 }, completed: { records: [], total: 0 },
}) }));
vi.mock("@/components/clinical/visit-history", () => ({ VisitHistory: () => null }));
vi.mock("@/components/invoices/invoice-editor", () => ({
  InvoiceEditor: ({ branchId }: { branchId: string }) => <div data-testid="billing-branch">{branchId}</div>,
}));
vi.mock("@/components/clinical/case-sheet-editor", () => ({
  CaseSheetEditor: ({ branchId, appointmentId }: { branchId: string; appointmentId: string | null }) =>
    <div data-testid="treatment-branch">{branchId}:{appointmentId ?? "no booking"}</div>,
}));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("uses the visiting branch's invoice catalog without requiring reassignment", async () => {
  render(await NewInvoicePage({ searchParams: Promise.resolve({ lead: ids.patient }) }));
  expect(screen.getByTestId("billing-branch")).toHaveTextContent(ids.branch);
  expect(screen.getByText(/Billing center: Care Center/)).toBeVisible();
  expect(screen.queryByText(/not assigned to you/)).toBeNull();
  expect(listInvoiceTreatmentCatalog).toHaveBeenCalledWith(expect.any(Object), ids.branch);
  expect(listInvoiceEligibleTreatments).toHaveBeenCalledWith(expect.any(Object), ids.patient, ids.branch);
  expect(listDoctors).toHaveBeenCalledWith(expect.any(Object), { branchId: ids.branch });
});

it("asks a multi-center biller where to issue an invoice rather than assuming the registered center", async () => {
  vi.mocked(getAuthContext).mockResolvedValueOnce(multiCenterContext);
  vi.mocked(listMyBranches).mockResolvedValueOnce(multiCenters);
  render(await NewInvoicePage({ searchParams: Promise.resolve({ lead: ids.patient, preset: "consultation" }) }));
  expect(screen.getByRole("heading", { name: "Choose the billing center" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Care Center" })).toHaveAttribute("href",
    `/invoices/new?lead=${ids.patient}&branch=${ids.branch}&preset=consultation`);
  expect(screen.queryByTestId("billing-branch")).not.toBeInTheDocument();
  expect(listInvoiceTreatmentCatalog).not.toHaveBeenCalled();
});

it("keeps the explicitly selected billing center even when the user can access the registered center", async () => {
  vi.mocked(getAuthContext).mockResolvedValueOnce(multiCenterContext);
  vi.mocked(listMyBranches).mockResolvedValueOnce(multiCenters);
  render(await NewInvoicePage({ searchParams: Promise.resolve({ lead: ids.patient, branch: ids.branch }) }));
  expect(screen.getByText("Registered center: Home Center")).toBeVisible();
  expect(screen.getByTestId("billing-branch")).toHaveTextContent(ids.branch);
  expect(screen.getByRole("link", { name: "Change billing center" })).toHaveAttribute("href", `/invoices/new?lead=${ids.patient}`);
  expect(listInvoiceTreatmentCatalog).toHaveBeenCalledWith(expect.any(Object), ids.branch);
});

it("preserves the billing center from the filtered invoice list when searching for a patient", async () => {
  vi.mocked(listLeads).mockResolvedValueOnce({
    leads: [{ id: ids.patient, branch_id: ids.home, created_at: "2026-12-01T09:00:00Z", ...fixture }], total: 1,
  } as unknown as Awaited<ReturnType<typeof listLeads>>);
  render(await NewInvoicePage({ searchParams: Promise.resolve({ branch: ids.branch, q: "Synthetic" }) }));
  expect(screen.getByRole("searchbox").closest("form")?.querySelector('input[name="branch"]')).toHaveValue(ids.branch);
  expect(screen.getByRole("link", { name: "Create invoice" })).toHaveAttribute("href",
    `/invoices/new?lead=${ids.patient}&branch=${ids.branch}`);
});

it("records a visit at the visiting branch without needing a home-branch booking", async () => {
  render(await NewCaseSheetPage({ searchParams: Promise.resolve({ lead: ids.patient }) }));
  expect(screen.getByTestId("treatment-branch")).toHaveTextContent(`${ids.branch}:no booking`);
  expect(getCaseSheetFormContext).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({ leadId: ids.patient, branchId: ids.branch }));
  expect(listDoctors).toHaveBeenCalledWith(expect.any(Object), { branchId: ids.branch });
});
