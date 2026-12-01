import type { ReportsData, ReportRow } from "@/data/reports";
import type { CollectionRow } from "./collections";

type CsvValue = string | number;

const FORMULA_PREFIX = /^[\t\r\n]|^\s*[=+\-@]/;

/**
 * Quote every field and neutralize spreadsheet formula prefixes in
 * user-controlled labels. Numeric values remain numeric for spreadsheet use.
 */
export function csvCell(value: CsvValue): string {
  const text = String(value);
  const safe =
    typeof value === "string" && FORMULA_PREFIX.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

function reportRows(section: string, rows: ReportRow[]): CsvValue[][] {
  return rows.map((row) => [
    section,
    row.label,
    row.leads,
    row.appointments,
    "",
    "", "", "", "", "",
  ]);
}

function collectionRow(section: string, center: string, row: CollectionRow): CsvValue[] {
  return [section, row.key, "", "", "", row.upi, row.cash, row.card, row.neft, row.amount, "", "", "", center];
}

/** Build a patient-safe aggregate export that opens cleanly in Excel. */
export function buildReportCsv(data: ReportsData): string {
  const rows: CsvValue[][] = [
    [
      "Section",
      "Name",
      "Patients",
      "Appointments",
      "Treatment value (INR)",
      "UPI (INR)", "Cash (INR)", "Card (INR)", "NEFT / Net banking (INR)", "Revenue received (INR)",
    ],
    ...reportRows("By doctor", data.byDoctor),
    ...reportRows("By center", data.byCenter),
    ...reportRows("By day", data.byDay),
    ...data.invoiceValues.rows.map((row) => [`Invoice value by ${row.dimension}`, row.label, "", "", row.value, "", "", "", "", ""] as CsvValue[]),
    ...data.collections.byCenter.flatMap((center) => [
      collectionRow("Receipts by center", center.branchName, center.total),
      ...center.byDay.map((row) => collectionRow("Receipts by date", center.branchName, row)),
      ...center.byMonth.map((row) => collectionRow("Receipts by month", center.branchName, row)),
    ]),
    [
      "Overall",
      "Total",
      data.totals.leads,
      data.totals.appointments,
      data.invoiceValues.subtotal,
      data.collections.total.upi, data.collections.total.cash, data.collections.total.card,
      data.collections.total.neft, data.totals.revenue,
    ],
  ];

  // Separate columns for invoice adjustments; do not mislabel them as treatment value.
  rows[0].push("Invoice discounts (INR)", "Invoice tax (INR)", "Net billed (INR)", "Center");
  for (const row of rows.slice(1)) while (row.length < rows[0].length) row.push("");
  rows[rows.length - 1].splice(10, 3, data.invoiceValues.discounts, data.invoiceValues.tax, data.invoiceValues.net);

  return `\uFEFF${rows
    .map((row) => row.map((value) => csvCell(value)).join(","))
    .join("\r\n")}\r\n`;
}
