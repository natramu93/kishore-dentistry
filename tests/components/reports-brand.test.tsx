import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import ReportsPage from "@/app/(app)/reports/page";
import { CLINIC_LOGO_PATH } from "@/lib/brand-assets";
import { TIRUPUR_CLINIC } from "@/lib/clinic";
import { summarizeCollections } from "@/lib/reports/collections";
import type { ReportsData } from "@/data/reports";

vi.mock("@/lib/auth/context", () => ({ getAuthContext: vi.fn().mockResolvedValue({ role: "admin" }) }));
vi.mock("@/actions/finance-details", () => ({ financeDetailsAction: vi.fn() }));
vi.mock("@/data/reports", () => ({
  defaultReportRange: () => ({ from: "2026-11-30T18:30:00Z", to: "2026-12-01T18:29:59Z" }),
  getReportFilterOptions: vi.fn().mockResolvedValue({
    branches: [{ id: "test-branch", name: "Test Center" }],
    doctors: [{ id: "test-doctor", full_name: "Dr. Test", branch_id: "test-branch" }],
  }),
  getReportsData: vi.fn(async (): Promise<ReportsData> => ({
    byDoctor: [], byCenter: [], byDay: [], byTreatment: [], collectedByDay: [],
    collections: summarizeCollections([]),
    invoiceValues: { rows: [], subtotal: 0, discounts: 0, tax: 0, net: 0, invoices: 0 },
    totals: { leads: 0, appointments: 0, followUps: 0, revenue: 0 },
    range: { from: "2026-11-30T18:30:00Z", to: "2026-12-01T18:29:59Z" },
  })),
}));

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("prints the branded report for the selected center and doctor and still offers the data CSV", async () => {
  const print = vi.spyOn(window, "print").mockImplementation(() => {});
  render(await ReportsPage({ searchParams: Promise.resolve({
    from: "2026-12-01", to: "2026-12-01", branch: "test-branch", doctor: "test-doctor",
  }) }));
  expect(screen.getByRole("img", { name: TIRUPUR_CLINIC.brandName })).toHaveAttribute("src", CLINIC_LOGO_PATH);
  expect(screen.getByText("1 Dec 2026 to 1 Dec 2026 · Center: Test Center · Doctor: Dr. Test")).toHaveClass("print:block");
  expect(screen.getByRole("link", { name: "Download the filtered aggregate report as CSV" }))
    .toHaveAttribute("href", expect.stringContaining("/reports/export?"));
  fireEvent.click(screen.getByRole("button", { name: "Print / Save as PDF" }));
  expect(print).toHaveBeenCalledOnce();
});
