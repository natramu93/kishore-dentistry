import { describe, expect, it } from "vitest";
import { PAYMENT_METHODS, summarizeCollections } from "@/lib/reports/collections";

const tirupur = { branch_id: "c3300000-0000-4000-8000-000000000001", branch_name: "Tirupur" };
const chennai = { branch_id: "c3300000-0000-4000-8000-000000000002", branch_name: "Chennai" };

describe("payment-method revenue", () => {
  it("reconciles split receipts, dates and months without floating-point drift", () => {
    const result = summarizeCollections([{ ...tirupur, receipts: [
      { day: "2026-10-01", method: "upi", amount: 0.1 },
      { day: "2026-10-01", method: "upi", amount: 0.2 },
      { day: "2026-10-01", method: "cash", amount: 200 },
      { day: "2026-09-30", method: "card", amount: 300 },
      { day: "2026-10-02", method: "neft", amount: 400 },
    ] }]);
    expect(result.total).toEqual({ key: "Total", upi: 0.3, cash: 200, card: 300, neft: 400, amount: 900.3 });
    expect(result.byDay[0].key).toBe("2026-09-30");
    expect(result.byMonth[1].amount).toBe(600.3);
  });
  it("includes zero balances for every method when there are no receipts", () => {
    const result = summarizeCollections([{ ...tirupur, receipts: [] }]);
    const empty = { byDay: [], byMonth: [], total: { key: "Total", upi: 0, cash: 0, card: 0, neft: 0, amount: 0 } };
    expect(result).toEqual({ ...empty, byCenter: [{ branchId: tirupur.branch_id, branchName: "Tirupur", ...empty }] });
  });
  it("keeps same-day payments in their own center even when center names match", () => {
    const day = "2026-11-01";
    const result = summarizeCollections([
      { ...tirupur, receipts: [{ day, method: "cash", amount: 25.81 }] },
      { ...chennai, branch_name: "Tirupur", receipts: [{ day, method: "upi", amount: 200 }] },
    ]);
    expect(result.byCenter).toMatchObject([
      { branchId: tirupur.branch_id, total: { cash: 25.81, upi: 0 }, byDay: [{ key: day, amount: 25.81 }] },
      { branchId: chennai.branch_id, total: { cash: 0, upi: 200 }, byMonth: [{ key: "2026-11", amount: 200 }] },
    ]);
    expect(result.total.amount).toBe(225.81);
  });
  it("handles a full year of receipts across methods and centers", () => {
    const receipts = Array.from({ length: 366 }, (_, index) => {
      const day = new Date(Date.UTC(2024, 0, 1 + index)).toISOString().slice(0, 10);
      return PAYMENT_METHODS.map((method) => ({ day, method, amount: 1 }));
    }).flat();
    const result = summarizeCollections([{ ...tirupur, receipts }, { ...chennai, receipts }]);
    expect(result.byDay).toHaveLength(366);
    expect(result.byMonth).toHaveLength(12);
    expect(result.byCenter.map((center) => center.total.amount)).toEqual([1464, 1464]);
    expect(result.total.amount).toBe(2928);
  });
  it.each([
    [{ day: "2026-10-01", method: "other", amount: 10 }],
    [{ day: "2026-10-01", method: "cash", amount: -10 }],
    [{ day: "invalid", method: "cash", amount: 10 }],
  ])("rejects malformed receipt payloads", (row) => {
    expect(() => summarizeCollections([{ ...tirupur, receipts: [row] }])).toThrow();
  });
});
