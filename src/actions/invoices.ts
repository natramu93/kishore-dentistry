"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getAuthContext } from "@/lib/auth/context";
import * as invoices from "@/data/invoices";
import { assertActionRateLimit } from "@/lib/rate-limit";
import {
  invoiceStatusSchema,
  uuidSchema,
} from "@/lib/validation";
import type { InvoicePaymentMethod } from "@/lib/database.types";
import { invoiceLineDetailsSchema } from "@/lib/invoice-lines";
import { paymentDiscountSchema, paymentReceiptSchema, receiptDateSchema } from "@/lib/invoice-receipts";
import type { PatientInvoiceBalance } from "@/lib/patient-invoice-balance";
import {
  runAction,
  runActionWithValue,
  type ActionResult,
  type ActionValueResult,
} from "./util";

const MAX_UNIT_PRICE = 99_999_999.99;
const MAX_INVOICE_TOTAL = 9_999_999_999.99;

function hasAtMostTwoDecimals(value: number): boolean {
  const scaled = value * 100;
  return Math.abs(scaled - Math.round(scaled)) < 1e-6;
}

const money = z.coerce
  .number<string | number>()
  .finite()
  .min(0)
  .max(MAX_UNIT_PRICE)
  .refine(hasAtMostTwoDecimals, "Amounts support at most two decimals");
// A complimentary consultation must explicitly specify zero, not an empty value.
const consultationAmount = z.union([z.number(), z.string().trim().min(1)]).pipe(money);
const invoiceItemSchema = invoiceLineDetailsSchema.extend({
  invoice_item_id: uuidSchema.optional(),
  treatment_id: uuidSchema.nullable().optional(),
  treatment_type_id: uuidSchema.nullable().optional(),
  quantity: z.coerce
    .number()
    .finite()
    .positive()
    .max(100_000)
    .refine(hasAtMostTwoDecimals, "Quantity supports at most two decimals"),
  unit_price: money,
}).refine(
  (item) => Boolean(item.treatment_id) !== Boolean(item.treatment_type_id),
  "Choose either a case-sheet treatment or a catalog treatment for each line"
);
const invoiceDetailsSchema = z.object({
  tax_rate: z.coerce
    .number()
    .finite()
    .min(0)
    .max(100)
    .refine(hasAtMostTwoDecimals, "Tax rate supports at most two decimals")
    .default(0),
  notes: z.string().trim().max(4_000).optional(),
  discount_amount: money.default(0),
  discount_given_by: z.string().trim().max(200).optional(),
  mention: z.string().trim().max(1_000).optional(),
  items: z
    .array(invoiceItemSchema)
    .min(1, "At least one line item is required")
    .max(100, "An invoice can contain at most 100 line items"),
});

function validateInvoiceTotal(
  invoice: z.infer<typeof invoiceDetailsSchema>,
  context: z.RefinementCtx
): void {
  const subtotal = invoice.items.reduce(
    (sum, item) => sum + item.quantity * item.unit_price,
    0
  );
  const total = subtotal + (subtotal * invoice.tax_rate) / 100;
  if (
    !Number.isFinite(subtotal) ||
    !Number.isFinite(total) ||
    subtotal > MAX_INVOICE_TOTAL ||
    total > MAX_INVOICE_TOTAL
  ) {
    context.addIssue({
      code: "custom",
      path: ["items"],
      message: "Invoice total is too large",
    });
  }
}

const invoiceSchema = invoiceDetailsSchema
  .extend({
    lead_id: uuidSchema,
    branch_id: uuidSchema.optional(),
    invoice_date: z.iso.date("Enter a valid invoice date").optional(),
    consulting_doctor_name: z.string().trim().min(1, "Enter the consulting doctor").max(200),
    referring_doctor_name: z.string().trim().min(1).max(200).default("No referring doctor"),
  })
  .superRefine(validateInvoiceTotal);
const invoiceUpdateSchema = invoiceDetailsSchema
  .extend({
    invoice_date: z.iso.date("Enter a valid invoice date").optional(),
    expected_version: z.coerce.number().int().positive(),
  })
  .superRefine(validateInvoiceTotal);
const consultationInvoiceSchema = z.object({
  consulting_doctor_name: z.string().trim().min(1, "Enter the consulting doctor").max(200),
  referring_doctor_name: z.string().trim().min(1).max(200).default("No referring doctor"),
  lead_id: uuidSchema,
  amount: consultationAmount.default(200),
  notes: z.string().trim().max(4_000).optional(),
});
const invoicePaymentSchema = z.object({
  amount: z.coerce.number().finite().positive().max(MAX_INVOICE_TOTAL).refine(hasAtMostTwoDecimals, "Amounts support at most two decimals"),
  method: z.enum(["upi", "cash", "card", "neft"] satisfies [InvoicePaymentMethod, ...InvoicePaymentMethod[]]),
  reference: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(1000).optional(),
});

async function invoiceMutationLimit(userId: string): Promise<void> {
  await assertActionRateLimit(userId, "invoice:mutation", {
    limit: 30,
    windowMs: 5 * 60_000,
  });
}

export async function createInvoiceAction(
  input: unknown
): Promise<ActionResult & { id?: string }> {
  const ctx = await getAuthContext();
  const parsed = invoiceSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid invoice" };
  }
  return runActionWithValue(async () => {
    await invoiceMutationLimit(ctx.userId);
    const invoice = await invoices.createInvoice(ctx, {
      lead_id: parsed.data.lead_id,
      ...(parsed.data.branch_id && { branch_id: parsed.data.branch_id }),
      invoice_date: parsed.data.invoice_date,
      consulting_doctor_name: parsed.data.consulting_doctor_name,
      referring_doctor_name: parsed.data.referring_doctor_name,
      tax_rate: parsed.data.tax_rate,
      notes: parsed.data.notes || null,
      discount_amount: parsed.data.discount_amount,
      discount_given_by: parsed.data.discount_given_by || null,
      mention: parsed.data.mention || null,
      items: parsed.data.items,
    });
    revalidatePath(`/patients/${parsed.data.lead_id}`);
    revalidatePath("/invoices");
    return { id: invoice.id };
  });
}

export async function cancelInvoiceAction(id: string, reason: unknown, expectedVersion: unknown, archive: unknown = false): Promise<ActionResult> {
  const ctx = await getAuthContext();
  const parsed = z.object({ id: uuidSchema, reason: z.string().trim().min(1).max(1000), expected_version: z.number().int().positive(), archive: z.boolean() })
    .safeParse({ id, reason, expected_version: expectedVersion, archive });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Cancellation reason is required" };
  return runAction(async () => {
    await invoiceMutationLimit(ctx.userId);
    await invoices.cancelInvoice(ctx, parsed.data.id, parsed.data.reason, parsed.data.expected_version, parsed.data.archive);
    revalidatePath(`/invoices/${parsed.data.id}`);
    revalidatePath("/invoices");
    revalidatePath("/patients", "layout");
    revalidatePath("/dashboard");
    revalidatePath("/reports");
  });
}

export async function createConsultationInvoiceAction(
  input: unknown
): Promise<ActionResult & { id?: string }> {
  const ctx = await getAuthContext();
  const parsed = consultationInvoiceSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid consultation invoice" };
  }
  return runActionWithValue(async () => {
    await invoiceMutationLimit(ctx.userId);
    const invoice = await invoices.createConsultationInvoice(ctx, {
      lead_id: parsed.data.lead_id,
      amount: parsed.data.amount,
      consulting_doctor_name: parsed.data.consulting_doctor_name,
      referring_doctor_name: parsed.data.referring_doctor_name,
      notes: parsed.data.notes || null,
    });
    revalidatePath(`/patients/${parsed.data.lead_id}`);
    revalidatePath("/invoices");
    return { id: invoice.id };
  });
}

export async function updateInvoiceStatusAction(
  id: string,
  status: unknown,
  expectedVersion: unknown
): Promise<ActionResult> {
  const ctx = await getAuthContext();
  const parsed = z
    .object({
      id: uuidSchema,
      status: invoiceStatusSchema,
      expectedVersion: z.coerce.number().int().positive(),
    })
    .safeParse({ id, status, expectedVersion });
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid invoice status" };
  }
  return runAction(async () => {
    await invoiceMutationLimit(ctx.userId);
    await invoices.updateInvoiceStatus(
      ctx,
      parsed.data.id,
      parsed.data.status,
      parsed.data.expectedVersion
    );
    revalidatePath(`/invoices/${parsed.data.id}`);
    revalidatePath("/invoices");
  });
}

export async function recordInvoicePaymentAction(id: string, input: unknown): Promise<ActionResult> {
  const ctx = await getAuthContext();
  const invoiceId = uuidSchema.safeParse(id);
  const parsed = invoicePaymentSchema.safeParse(input);
  if (!invoiceId.success) return { ok: false, error: "Invoice is invalid" };
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid payment" };
  return runAction(async () => {
    await invoiceMutationLimit(ctx.userId);
    await invoices.recordInvoicePayment(ctx, invoiceId.data, parsed.data);
    revalidatePath(`/invoices/${invoiceId.data}`);
    revalidatePath("/invoices");
    revalidatePath("/patients", "layout");
  });
}

export async function recordInvoicePaymentsAction(id: string, input: unknown): Promise<ActionResult> {
  const ctx = await getAuthContext();
  const parsed = z.object({ invoice_id: uuidSchema, request_key: uuidSchema, receipt_date: receiptDateSchema.optional(), receipts: z.array(paymentReceiptSchema).max(10), discount: paymentDiscountSchema.optional() })
    .refine((value) => value.receipts.length > 0 || Boolean(value.discount), "Add a payment or a discount")
    .safeParse({ ...(typeof input === "object" && input !== null ? input : {}), invoice_id: id });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid payment" };
  return runAction(async () => {
    await invoiceMutationLimit(ctx.userId);
    await invoices.recordInvoicePayments(ctx, parsed.data.invoice_id, parsed.data.receipts, parsed.data.request_key, parsed.data.receipt_date, parsed.data.discount);
    revalidatePath(`/invoices/${id}`);
    revalidatePath("/invoices");
    revalidatePath("/patients", "layout");
    revalidatePath("/dashboard");
    revalidatePath("/reports");
  });
}

export async function confirmInvoiceCarryForwardAction(id: string): Promise<ActionValueResult<{ balance: PatientInvoiceBalance }>> {
  const ctx = await getAuthContext();
  const invoiceId = uuidSchema.safeParse(id);
  if (!invoiceId.success) return { ok: false, error: "Invoice is invalid" };
  return runActionWithValue(async () => {
    await invoiceMutationLimit(ctx.userId);
    const balance = await invoices.confirmInvoiceCarryForward(ctx, invoiceId.data);
    return { balance };
  });
}

export async function updateInvoicePaymentAction(id: string, paymentId: string, input: unknown): Promise<ActionResult> {
  const ctx = await getAuthContext();
  const parsed = paymentReceiptSchema.extend({ invoice_id: uuidSchema, payment_id: uuidSchema, receipt_date: receiptDateSchema.optional(),
    expected_version: z.number().int().positive(), reason: z.string().trim().min(1, "Enter a reason for the correction").max(1000) })
    .safeParse({ ...(typeof input === "object" && input !== null ? input : {}), invoice_id: id, payment_id: paymentId });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid receipt correction" };
  return runAction(async () => {
    await invoiceMutationLimit(ctx.userId);
    await invoices.updateInvoicePayment(ctx, parsed.data.invoice_id, parsed.data.payment_id, parsed.data);
    revalidatePath(`/invoices/${id}`);
    revalidatePath("/invoices");
    revalidatePath("/patients", "layout");
    revalidatePath("/dashboard");
    revalidatePath("/reports");
  });
}

export async function updateConsultationInvoiceAction(id: string, input: unknown): Promise<ActionResult> {
  const ctx = await getAuthContext();
  const parsed = z.object({
    amount: consultationAmount,
    notes: z.string().trim().max(4000).optional(),
    invoice_date: z.iso.date("Enter a valid invoice date").optional(),
    expected_version: z.number().int().positive(),
  }).safeParse(input);
  if (!uuidSchema.safeParse(id).success || !parsed.success) return { ok: false, error: "Enter valid consultation invoice details" };
  return runAction(async () => {
    await invoiceMutationLimit(ctx.userId);
    await invoices.updateConsultationInvoice(ctx, id, parsed.data);
    revalidatePath(`/invoices/${id}`);
    revalidatePath("/invoices");
    revalidatePath("/patients", "layout");
    revalidatePath("/reports");
  });
}

export async function updateInvoiceAction(
  id: string,
  input: unknown
): Promise<ActionResult> {
  const ctx = await getAuthContext();
  const invoiceId = uuidSchema.safeParse(id);
  const parsed = invoiceUpdateSchema.safeParse(input);
  if (!invoiceId.success) return { ok: false, error: "Invoice is invalid" };
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid invoice" };
  }
  return runAction(async () => {
    await invoiceMutationLimit(ctx.userId);
    await invoices.updateInvoice(ctx, invoiceId.data, {
      invoice_date: parsed.data.invoice_date,
      tax_rate: parsed.data.tax_rate,
      notes: parsed.data.notes || null,
      items: parsed.data.items,
      discount_amount: parsed.data.discount_amount,
      discount_given_by: parsed.data.discount_given_by || null,
      mention: parsed.data.mention || null,
      expected_version: parsed.data.expected_version,
    });
    revalidatePath(`/invoices/${invoiceId.data}`);
    revalidatePath("/invoices");
    revalidatePath("/patients", "layout");
    revalidatePath("/reports");
  });
}

export async function deleteInvoiceAction(
  id: string,
  expectedVersion: unknown
): Promise<ActionResult> {
  const ctx = await getAuthContext();
  const invoice = z
    .object({
      id: uuidSchema,
      expectedVersion: z.coerce.number().int().positive(),
    })
    .safeParse({ id, expectedVersion });
  if (!invoice.success) return { ok: false, error: "Invoice is invalid" };
  return runAction(async () => {
    await invoiceMutationLimit(ctx.userId);
    await invoices.deleteInvoice(
      ctx,
      invoice.data.id,
      invoice.data.expectedVersion
    );
    revalidatePath("/invoices");
    revalidatePath(`/invoices/${invoice.data.id}`);
    revalidatePath("/patients", "layout");
    revalidatePath("/dashboard");
    revalidatePath("/reports");
  });
}

export async function createInvoiceAndRedirect(input: unknown) {
  const result = await createInvoiceAction(input);
  if (result.ok && result.id) redirect(`/invoices/${result.id}`);
  return result;
}

export async function createConsultationInvoiceAndRedirect(input: unknown) {
  const result = await createConsultationInvoiceAction(input);
  if (result.ok && result.id) redirect(`/invoices/${result.id}`);
  return result;
}
