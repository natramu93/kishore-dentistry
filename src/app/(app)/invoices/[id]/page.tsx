import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { getAuthContext } from "@/lib/auth/context";
import { canManageInvoiceRecord } from "@/lib/auth/guards";
import { getInvoice } from "@/data/invoices";
import { Badge } from "@/components/ui/badge";
import { BrandLogo } from "@/components/brand";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { fmtDate, formatINR } from "@/lib/tz";
import { RecordPaymentForm } from "@/components/invoices/record-payment-form";
import { InvoiceActions } from "./status-buttons";
import { WhatsAppInvoiceShare } from "@/components/invoices/whatsapp-invoice-share";
import { Printer } from "lucide-react";
import { invoiceLineToothLabel } from "@/lib/invoice-lines";
import { invoiceStatusLabel } from "@/lib/invoice-policy";
import { receivedAmountInWords } from "@/lib/invoice-receipts";
import { EditPaymentReceipt } from "@/components/invoices/edit-payment-receipt";
import { PatientBalanceSummary } from "@/components/invoices/patient-balance-summary";

const getInvoicePageData = cache(async (id: string) => {
  const ctx = await getAuthContext();
  const invoice = await getInvoice(ctx, id);
  return { ctx, invoice };
});

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const { invoice } = await getInvoicePageData(id);
  return {
    title: invoice
      ? `${invoice.invoice_number} — Invoice — Dr. Kishor's Dentistry CRM`
      : "Invoice not found — Dr. Kishor's Dentistry CRM",
  };
}

export default async function InvoiceDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { ctx, invoice } = await getInvoicePageData(id);
  if (!invoice) notFound();
  const isOpeningBalance = invoice.invoice_kind === "opening_balance";
  const canCollect = invoice.code_enforced || invoice.invoice_kind === "consultation" || isOpeningBalance;
  const voided = invoice.status === "cancelled";
  const canManage = canManageInvoiceRecord(ctx, {
    branch_id: invoice.branch_id, assignee_id: invoice.lead?.assignee_id ?? null,
  }, invoice.lead?.branch_id ?? invoice.branch_id);

  return (
    <div className="max-w-2xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <BrandLogo className="size-16" decorative />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="break-all text-2xl font-bold tracking-tight">{invoice.invoice_number}</h1>
              <Badge variant={invoice.status === "paid" ? "default" : "secondary"} className="capitalize">
                {invoiceStatusLabel(invoice.status)}
              </Badge>
              <Badge variant={canCollect ? "outline" : "destructive"}>
                {isOpeningBalance ? "Opening balance" : invoice.code_enforced
                  ? invoice.items.some((item) => item.treatment_id) ? "Case-sheet billing" : "Treatment catalog"
                  : invoice.invoice_kind === "consultation"
                    ? "Consultation"
                    : "Legacy uncoded"}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground mt-1">
              {invoice.lead ? (
                <Link href={`/patients/${invoice.lead.id}`} target="_blank" rel="noopener noreferrer" title="Opens in a new tab" className="hover:underline">
                  {invoice.lead.name}
                </Link>
              ) : "—"}{" "}
              · Billing center: {invoice.branch?.name ?? "Not recorded"} · {fmtDate(invoice.invoice_date ?? invoice.issued_at ?? invoice.created_at)}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {!voided && (
            <>
              {canManage && <WhatsAppInvoiceShare
                invoiceId={invoice.id}
                invoiceNumber={invoice.invoice_number}
                patientName={invoice.lead?.name ?? null}
                patientMobile={invoice.lead?.mobile ?? null}
              />}
              <Button asChild variant="outline" size="sm">
                <Link href={`/invoices/${invoice.id}/print`} target="_blank" rel="noreferrer" prefetch={false}>
                  <Printer className="h-4 w-4 mr-1" />
                  Print / PDF
                  <span className="sr-only"> (opens in a new tab)</span>
                </Link>
              </Button>
            </>
          )}
          {canManage && <InvoiceActions
            invoiceId={invoice.id}
            status={invoice.status}
            role={ctx.role}
            version={invoice.version}
            codeEnforced={invoice.code_enforced}
            consultation={invoice.invoice_kind === "consultation"}
            hasPrimaryTreatment={Boolean(invoice.treatment_id)}
            hasPayments={invoice.payments.length > 0 || invoice.amount_paid > 0 || !!invoice.paid_at}
          />}
        </div>
      </div>
      {!canManage && <p className="rounded-md border bg-muted/40 p-3 text-sm">This invoice is read-only for your account.</p>}

      {voided && <div role="status" className="rounded-md border border-destructive p-3 text-sm">
        This invoice and its payments are excluded from totals. Any receipts below are retained for audit, not refunded. {invoice.void_reason && <>Reason: {invoice.void_reason}</>}
      </div>}
      {invoice.total === 0 && invoice.status !== "cancelled" && <p role="status" className="rounded-md border p-3 text-sm">
        This is a ₹0 invoice. No payment is required for this bill; earlier patient dues remain unchanged.
      </p>}
      <Card>
        <CardContent className="pt-6">
          {isOpeningBalance ? <p className="mb-4 text-sm text-muted-foreground">Balance carried forward from the old system. This is not a new treatment bill.</p> : <div className="mb-4 space-y-1 text-sm">
            <p>Consulting doctor: {invoice.consulting_doctor_name || "Not recorded"}</p>
          </div>}
          {!canCollect && (
            <div className="mb-4 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950/20 dark:text-amber-100">
              This historical invoice predates coded digital case sheets. It remains readable,
              but editing and payment changes are locked. It can still be printed or shared.
            </div>
          )}
          <Table aria-label={`Line items for invoice ${invoice.invoice_number}`}>
            <TableHeader>
              <TableRow>
                <TableHead>Description</TableHead>
                <TableHead className="text-right">Qty</TableHead>
                <TableHead className="text-right">Unit price</TableHead>
                <TableHead className="text-right">Amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {invoice.items.map((item) => (
                <TableRow key={item.id}>
                  <TableCell>
                    {item.description}
                    {invoiceLineToothLabel(item) && <span className="mt-1 block text-xs text-muted-foreground">{invoiceLineToothLabel(item)}</span>}
                    {item.line_note && <span className="mt-1 block whitespace-pre-wrap text-xs text-muted-foreground">{item.line_note}</span>}
                    {item.surfaces?.length ? (
                      <span className="mt-1 block text-xs text-muted-foreground">
                        Surfaces: {item.surfaces.join(", ")}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right">{item.quantity}</TableCell>
                  <TableCell className="text-right">{formatINR(item.unit_price)}</TableCell>
                  <TableCell className="text-right">{formatINR(item.amount)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="mt-4 ml-auto w-56 space-y-1 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Subtotal</span>
              <span>{formatINR(invoice.subtotal)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Discount</span>
              <span>−{formatINR(invoice.discount_amount ?? 0)}</span>
            </div>
            {invoice.discount_given_by && <div className="flex justify-between"><span className="text-muted-foreground">Discount given by</span><span>{invoice.discount_given_by}</span></div>}
            <div className="flex justify-between">
              <span className="text-muted-foreground">Tax ({invoice.tax_rate}%)</span>
              <span>{formatINR(invoice.tax_amount)}</span>
            </div>
            <div className="flex justify-between font-bold text-base border-t pt-1">
              <span>{voided ? "Original total" : "Total"}</span>
              <span>{formatINR(invoice.total)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Amount received</span>
              <span>{formatINR(invoice.amount_paid)}</span>
            </div>
            <div className="flex justify-between font-semibold">
              <span>Balance due</span>
              <span>{formatINR(invoice.balance_due)}</span>
            </div>
          </div>
          <p className="mt-3 text-sm">Received amount in words: {receivedAmountInWords(invoice.amount_paid)}</p>
          <PatientBalanceSummary balance={invoice.patient_balance} leadId={invoice.lead_id} />
          {invoice.payments.length > 0 && (
            <div className="mt-6 space-y-2 border-t pt-4">
              <h2 className="font-semibold">{voided ? "Original receipts (excluded from totals)" : "Payment history"}</h2>
              {invoice.lead && <p className="text-sm text-muted-foreground">
                These receipts are for this invoice. <Link href={`/patients/${invoice.lead.id}#patient-invoices`} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">
                  View the patient’s invoices and historical bills<span className="sr-only"> (opens in a new tab)</span>
                </Link>
              </p>}
              <Table aria-label={`Payments for invoice ${invoice.invoice_number}`}>
                <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Method</TableHead><TableHead>Reference</TableHead><TableHead>Remarks</TableHead><TableHead className="text-right">Amount</TableHead></TableRow></TableHeader>
                <TableBody>{invoice.payments.map((payment) => (
                  <TableRow key={payment.id}>
                    <TableCell>{fmtDate(payment.received_at)}</TableCell>
                    <TableCell className="uppercase">{payment.payment_method}</TableCell>
                    <TableCell className="break-all">{payment.reference ?? "—"}</TableCell>
                    <TableCell className="max-w-xs whitespace-pre-wrap break-words">{payment.notes || "—"}</TableCell>
                    <TableCell className="text-right">{formatINR(payment.amount)}</TableCell>
                  </TableRow>
                ))}</TableBody>
              </Table>
            </div>
          )}
          {canManage && invoice.status !== "cancelled" && canCollect && invoice.payments.length > 0 && (
            <div className="mt-3 space-y-2">
              {invoice.payments.map((payment) => <div key={`${payment.id}:${payment.version}`}>
                <p className="mb-1 text-xs text-muted-foreground">{fmtDate(payment.received_at)} · {payment.payment_method.toUpperCase()} · {formatINR(payment.amount)}</p>
                <EditPaymentReceipt payment={payment} canEditDate={ctx.role === "admin"}
                  maximumAmount={Math.max(0, invoice.total - invoice.amount_paid + Number(payment.amount))} />
              </div>)}
            </div>
          )}
          {invoice.amount_paid > 0 && <p className="text-sm text-muted-foreground">Editing the invoice does not change its receipts or refund payments.</p>}
          {canManage && invoice.status !== "cancelled" && invoice.balance_due > 0 && canCollect && (
            <div className="mt-6 border-t pt-4">
              <h2 className="mb-3 font-semibold">Record a payment</h2>
              <RecordPaymentForm key={invoice.version} invoiceId={invoice.id} balanceDue={invoice.balance_due}
                invoiceVersion={invoice.version} taxRate={invoice.tax_rate} availableDiscount={invoice.subtotal - invoice.discount_amount} />
            </div>
          )}
          {invoice.notes && (
            <p className="mt-4 text-sm text-muted-foreground border-t pt-3">{invoice.notes}</p>
          )}
          {invoice.mention && <p className="mt-2 text-sm text-muted-foreground">Mention: {invoice.mention}</p>}
        </CardContent>
      </Card>
    </div>
  );
}
