import Link from "next/link";
import { notFound } from "next/navigation";
import { getAuthContext } from "@/lib/auth/context";
import { getLead, listLeads } from "@/data/leads";
import { listInvoiceEligibleTreatments, listInvoiceTreatmentCatalog, getPatientInvoiceSummary } from "@/data/invoices";
import { patientDisplayName } from "@/lib/patient-demographics";
import { listDoctors } from "@/data/catalogs";
import { listMyBranches } from "@/data/branches";
import { canCreateCrossBranchRecord } from "@/lib/auth/guards";
import { RecordCenterPicker } from "@/components/patients/record-center-picker";
import { InvoiceEditor } from "@/components/invoices/invoice-editor";
import { consultationInvoicePreset } from "@/lib/invoice-lines";
import { formatClinicalSite } from "@/lib/clinical";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { clinicToday, fmtDate } from "@/lib/tz";

export const metadata = { title: "New Invoice — Dr. Kishor's Dentistry CRM" };

export default async function NewInvoicePage({
  searchParams,
}: {
  searchParams: Promise<{ lead?: string; q?: string; preset?: string; branch?: string }>;
}) {
  const params = await searchParams;
  const ctx = await getAuthContext();
  if (ctx.role === "doctor") notFound();
  const branches = await listMyBranches(ctx);
  const selectedBranch = branches.find((branch) => branch.id === params.branch);
  if (params.branch && !selectedBranch) notFound();
  const billingHref = (lead: string, branch?: string) => `/invoices/new?${new URLSearchParams({
    lead, ...(branch && { branch }), ...(params.preset === "consultation" && { preset: params.preset }),
  })}`;

  if (!params.lead) {
    const { leads, total } = await listLeads(ctx, {
      search: params.q,
      shared: true,
      pageSize: 20,
    });

    return (
      <div className="max-w-3xl space-y-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Create invoice</h1>
          <p className="text-sm text-muted-foreground">
            Choose a patient to create an invoice from the center’s treatment list. No completed treatment or case sheet is required.
          </p>
        </div>
        <form action="/invoices/new" method="get" className="flex flex-wrap items-end gap-3">
          {selectedBranch && <input type="hidden" name="branch" value={selectedBranch.id} />}
          {params.preset === "consultation" && <input type="hidden" name="preset" value="consultation" />}
          <div className="min-w-60 flex-1 space-y-1">
            <Label htmlFor="invoice-patient-search">Find patient</Label>
            <Input
              id="invoice-patient-search"
              name="q"
              type="search"
              placeholder="Name, mobile, or email"
              defaultValue={params.q}
            />
          </div>
          <Button type="submit" variant="secondary">Search</Button>
        </form>
        <div className="divide-y rounded-md border">
          {leads.map((lead) => (
            <div key={lead.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div className="min-w-0">
                <p className="truncate font-medium">{patientDisplayName(lead)}</p>
                <p className="text-sm text-muted-foreground">
                  {lead.mobile && `${lead.mobile} · `}{lead.branch?.name ?? "Center not set"} · Added {fmtDate(lead.created_at)}
                </p>
              </div>
              <Button asChild size="sm">
                <Link href={billingHref(lead.id, selectedBranch?.id)}>Create invoice</Link>
              </Button>
            </div>
          ))}
          {leads.length === 0 && (
            <p className="p-6 text-center text-sm text-muted-foreground">
              {params.q ? "No patients match that search." : "No patients are available for invoicing."}
            </p>
          )}
        </div>
        {total > leads.length && (
          <p className="text-xs text-muted-foreground">Showing the 20 most recent matching patients. Search to find another patient.</p>
        )}
        <Button asChild variant="outline"><Link href="/invoices">Back to invoices</Link></Button>
      </div>
    );
  }

  const lead = await getLead(ctx, params.lead, true);
  if (!lead) notFound();
  const billingBranch = selectedBranch ?? (branches.length === 1 ? branches[0] : undefined);
  if (!billingBranch) {
    return <RecordCenterPicker branches={branches} href={(branch) => billingHref(lead.id, branch)}
      title="Choose the billing center"
      description={`Choose the center issuing the invoice for ${patientDisplayName(lead)}. The invoice and its payments are credited to that center, regardless of where the patient registered.`} />;
  }
  const branchId = billingBranch.id;
  const crossBranch = branchId !== lead.branch_id;
  if (crossBranch && !canCreateCrossBranchRecord(ctx, lead.branch_id, branchId)) notFound();
  const needsAssignment = !crossBranch && ctx.role === "front_office" && lead.assignee_id !== ctx.userId;
  const [treatmentOptions, doctors, invoiceSummary, completedVisits] = await Promise.all([
    listInvoiceTreatmentCatalog(ctx, branchId),
    listDoctors(ctx, { branchId }),
    getPatientInvoiceSummary(ctx, lead.id),
    needsAssignment ? [] : listInvoiceEligibleTreatments(ctx, lead.id, branchId),
  ]);
  const preset = params.preset === "consultation" ? consultationInvoicePreset(treatmentOptions) : null;

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">New invoice</h1>
        <p className="text-sm text-muted-foreground">
          For {patientDisplayName(lead)} · Billing center: {billingBranch.name}
        </p>
        {crossBranch && lead.branch?.name && <p className="text-sm text-muted-foreground">Registered center: {lead.branch.name}</p>}
        <p className="text-sm text-muted-foreground">This invoice and its payments are credited to the billing center.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline" size="sm"><Link href={`/patients/${lead.id}#patient-invoices`}>Back to patient invoices</Link></Button>
        {branches.length > 1 && <Button asChild variant="outline" size="sm">
          <Link href={billingHref(lead.id)}>Change billing center</Link>
        </Button>}
      </div>
      {needsAssignment && <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950/20 dark:text-amber-100" role="status">
        This patient is not assigned to you yet. <Link href={`/patients/${lead.id}`} className="font-medium underline underline-offset-4">Return to the patient and claim the patient record</Link> before creating an invoice.
      </p>}
      {params.preset === "consultation" && <p className="rounded-lg border bg-muted/40 p-3 text-sm" role="status">
        {preset ? "Consultation has been selected at this center’s default rate. Change the amount or add other treatments below."
          : "No active general consultation is configured for this center. Choose a treatment below, or ask the center admin to configure it."}
      </p>}
      {!needsAssignment && <InvoiceEditor
        key={`${lead.id}:${branchId}:${params.preset === "consultation" ? "consultation" : "standard"}`}
        mode="create"
        leadId={lead.id}
        branchId={branchId}
        treatmentCatalog={completedVisits.map((item) => ({
          id: item.id, code: item.treatment_code, name: item.treatment_name,
          site_label: formatClinicalSite(item), visit_label: fmtDate(item.performed_at),
          quantity: item.quantity, unit_price: item.cost ?? 0,
        }))}
        treatmentOptions={treatmentOptions}
        initialItems={preset ? [preset] : []}
        doctorNames={[...new Set(doctors.map((doctor) => doctor.full_name))]}
        initialInvoiceDate={clinicToday()}
        existingBalanceDue={Number(invoiceSummary.balance_due)}
      />}
    </div>
  );
}
