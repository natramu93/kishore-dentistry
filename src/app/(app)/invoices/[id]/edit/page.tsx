import { notFound, redirect } from "next/navigation";
import { getAuthContext } from "@/lib/auth/context";
import { canManageInvoiceRecord } from "@/lib/auth/guards";
import { getInvoice, listInvoiceEligibleTreatments, listInvoiceTreatmentCatalog } from "@/data/invoices";
import { ConsultationInvoiceEditor } from "@/components/invoices/consultation-invoice-editor";
import { InvoiceEditor } from "@/components/invoices/invoice-editor";
import { formatClinicalSite } from "@/lib/clinical";
import { fmtDate } from "@/lib/tz";

export const metadata = { title: "Edit Invoice — Dr. Kishor's Dentistry CRM" };

export default async function EditInvoicePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const ctx = await getAuthContext();
  const invoice = await getInvoice(ctx, id);
  if (!invoice) notFound();
  if (!canManageInvoiceRecord(ctx, { branch_id: invoice.branch_id, assignee_id: invoice.lead?.assignee_id ?? null },
    invoice.lead?.branch_id ?? invoice.branch_id)) redirect(`/invoices/${invoice.id}`);
  if (invoice.invoice_kind === "opening_balance" || (!invoice.code_enforced && invoice.invoice_kind !== "consultation") || invoice.status === "cancelled") redirect(`/invoices/${invoice.id}`);
  const legacyPaidTotal = invoice.status === "paid" && invoice.payments.length === 0 && invoice.total > 0 ? Number(invoice.total) : undefined;
  if (invoice.invoice_kind === "consultation" && !invoice.code_enforced) return <div className="max-w-2xl space-y-4">
    <h1 className="text-2xl font-bold">Edit consultation invoice</h1>
    <p className="text-sm text-muted-foreground">{invoice.invoice_number}</p>
    <ConsultationInvoiceEditor invoiceId={invoice.id} version={invoice.version} initialAmount={invoice.subtotal} initialNotes={invoice.notes ?? ""} initialInvoiceDate={invoice.billing_date}
      amountReceived={invoice.amount_paid} legacyPaidTotal={legacyPaidTotal} taxRate={invoice.tax_rate} discount={invoice.discount_amount} />
  </div>;
  const [eligible, treatmentOptions] = await Promise.all([
    listInvoiceEligibleTreatments(ctx, invoice.lead_id, invoice.branch_id),
    listInvoiceTreatmentCatalog(ctx, invoice.branch_id),
  ]);
  const currentCatalog = invoice.items
    .filter((item) => item.treatment_id)
    .map((item) => ({
      id: item.treatment_id!,
      code: item.treatment_code,
      name: item.treatment_name ?? item.description,
      site_label: formatClinicalSite(item),
      quantity: item.quantity,
      unit_price: item.unit_price,
    }));
  const catalog = [
    ...currentCatalog,
    ...eligible
      .filter((treatment) => !currentCatalog.some((current) => current.id === treatment.id))
      .map((treatment) => ({
        id: treatment.id,
        code: treatment.treatment_code,
        name: treatment.treatment_name,
        site_label: formatClinicalSite(treatment),
        visit_label: fmtDate(treatment.performed_at),
        quantity: treatment.quantity,
        unit_price: treatment.cost ?? 0,
      })),
  ];

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Edit invoice</h1>
        <p className="text-sm text-muted-foreground">
          {invoice.invoice_number}{invoice.lead?.name ? ` · ${invoice.lead.name}` : ""}
        </p>
      </div>
      <InvoiceEditor
        mode="edit"
        invoiceId={invoice.id}
        initialVersion={invoice.version}
        initialInvoiceDate={invoice.billing_date}
        amountReceived={invoice.amount_paid}
        legacyPaidTotal={legacyPaidTotal}
        primaryTreatmentId={invoice.treatment_id}
        leadId={invoice.lead_id}
        treatmentCatalog={catalog}
        treatmentOptions={treatmentOptions}
        initialItems={invoice.items.map((item) => ({
          invoice_item_id: item.id,
          treatment_id: item.treatment_id,
          treatment_type_id: item.treatment_type_id,
          treatment_code: item.treatment_code,
          description: item.treatment_name ?? item.description,
          site_label: item.treatment_id ? formatClinicalSite(item) : item.treatment_category ?? "Additional invoice item",
          quantity: item.quantity,
          unit_price: item.unit_price,
          tooth_numbers: item.tooth_numbers ?? (item.tooth_number ? [item.tooth_number] : []),
          line_note: item.line_note ?? "",
        }))}
        initialTaxRate={invoice.tax_rate}
        initialNotes={invoice.notes ?? ""}
        initialDiscount={invoice.discount_amount}
        initialDiscountGivenBy={invoice.discount_given_by ?? ""}
        initialMention={invoice.mention ?? ""}
      />
    </div>
  );
}
