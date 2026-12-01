import { describe, expect, it } from "vitest";
import { buildReportCsv, csvCell } from "@/lib/reports/csv";
import type { ReportsData } from "@/data/reports";
import { summarizeCollections } from "@/lib/reports/collections";

describe("report CSV export", () => {
  it.each([
    ["=SUM(1,1)", "\"'=SUM(1,1)\""],
    ["  +CMD", "\"'  +CMD\""],
    ["-2+3", "\"'-2+3\""],
    ["@danger", "\"'@danger\""],
    ["\tformula", "\"'\tformula\""],
  ])("neutralizes spreadsheet formula label %j", (input, expected) => {
    expect(csvCell(input)).toBe(expected);
  });

  it("keeps numeric values numeric and escapes CSV punctuation", () => {
    expect(csvCell(1250.5)).toBe("\"1250.5\"");
    expect(csvCell("Dr. \"A\", B")).toBe("\"Dr. \"\"A\"\", B\"");
  });

  it("exports only aggregate fields with Excel-compatible line endings", () => {
    const data: ReportsData = {
      byDoctor: [
        {
          key: "doctor-id",
          label: "=HYPERLINK(\"https://example.test\")",
          leads: 2,
          appointments: 3,
          followUps: 1,
        },
      ],
      byCenter: [],
      byDay: [],
      byTreatment: [],
      collectedByDay: [{ day: "2026-07-02", amount: 300 }],
      collections: summarizeCollections([
        { branch_id: "c3300000-0000-4000-8000-000000000001", branch_name: "Tirupur", receipts: [{ day: "2026-07-02", method: "upi", amount: 250 }] },
        { branch_id: "c3300000-0000-4000-8000-000000000002", branch_name: "=Chennai", receipts: [{ day: "2026-07-02", method: "cash", amount: 50 }] },
      ]),
      invoiceValues: { rows: [{ dimension: "doctor", key: "doctor-id", label: "Doctor A", invoices: 1, value: 500 }], subtotal: 500, discounts: 50, tax: 0, net: 450, invoices: 1 },
      totals: {
        leads: 2,
        appointments: 3,
        followUps: 1,
        revenue: 300,
      },
      range: {
        from: "2026-07-01T18:30:00.000Z",
        to: "2026-07-03T18:30:00.000Z",
      },
    };

    const csv = buildReportCsv(data);

    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain(
      "\"By doctor\",\"'=HYPERLINK(\"\"https://example.test\"\")\",\"2\",\"3\",\"\""
    );
    expect(csv).not.toContain('"Follow-ups"');
    expect(csv).toContain("\"Overall\",\"Total\",\"2\",\"3\",\"500\"");
    expect(csv).toContain('"Receipts by date","2026-07-02","","","","250","0","0","0","250","","","","Tirupur"');
    expect(csv).toContain('"Receipts by month","2026-07","","","","250","0","0","0","250","","","","Tirupur"');
    expect(csv).toContain(`"Receipts by center","Total","","","","0","50","0","0","50","","","","'=Chennai"`);
    expect(csv).toContain('"Invoice value by doctor","Doctor A","","","500"');
    expect(csv).toContain('"Overall","Total","2","3","500","250","50","0","0","300","50","0","450"');
    expect(csv).not.toContain("doctor-id");
    expect(csv.endsWith("\r\n")).toBe(true);
    expect(csv.replaceAll("\r\n", "")).not.toContain("\n");
  });
});
