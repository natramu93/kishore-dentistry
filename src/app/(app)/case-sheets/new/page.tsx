import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getAuthContext } from "@/lib/auth/context";
import {
  getCaseSheetFormContext,
  listTreatmentCodes,
} from "@/data/case-sheets";
import { listDoctors, listMedicationSuggestions } from "@/data/catalogs";
import { CaseSheetEditor } from "@/components/clinical/case-sheet-editor";
import { VisitHistory } from "@/components/clinical/visit-history";
import { getPatientTreatmentProgress } from "@/data/treatment-progress";
import { listMyBranches } from "@/data/branches";
import { getLead } from "@/data/leads";
import { RecordCenterPicker } from "@/components/patients/record-center-picker";

export const metadata: Metadata = {
  title: "New Digital Case Sheet — Dr. Kishor's Dentistry CRM",
};

export default async function NewCaseSheetPage({
  searchParams,
}: {
  searchParams: Promise<{ lead?: string; appointment?: string; branch?: string }>;
}) {
  const params = await searchParams;
  const ctx = await getAuthContext();
  let branchId: string | undefined;
  let centerName: string | undefined;
  if (!params.appointment) {
    if (!params.lead || ctx.role === "doctor") notFound();
    const [patient, allBranches] = await Promise.all([getLead(ctx, params.lead, true), listMyBranches(ctx)]);
    if (!patient) notFound();
    const branches = allBranches.filter((branch) => branch.id !== patient.branch_id);
    if (params.branch && !branches.some((branch) => branch.id === params.branch)) notFound();
    branchId = params.branch ?? (branches.length === 1 ? branches[0].id : undefined);
    if (!branchId) return <RecordCenterPicker branches={branches} href={(branch) =>
      `/case-sheets/new?${new URLSearchParams({ lead: patient.id, branch })}`} />;
    centerName = branches.find((branch) => branch.id === branchId)?.name;
  }
  const scope = await getCaseSheetFormContext(ctx, {
    leadId: params.lead,
    appointmentId: params.appointment,
    ...(branchId && { branchId }),
  });
  const [treatmentCodes, branchDoctors, medicationSuggestions, progress] = await Promise.all([
    listTreatmentCodes(ctx),
    ctx.role === "doctor"
      ? Promise.resolve([])
      : listDoctors(ctx, { branchId: branchId ?? scope.lead.branch_id }),
    listMedicationSuggestions(ctx, branchId ?? scope.lead.branch_id),
    getPatientTreatmentProgress(ctx, scope.lead.id, { planBranchId: branchId ?? scope.lead.branch_id }),
  ]);
  const doctors =
    ctx.role === "doctor" && ctx.doctorId
      ? [{ id: ctx.doctorId, label: "Treating doctor (you)" }]
      : branchDoctors
          .filter((doctor) => (
            !scope.appointment?.doctor_id || doctor.id === scope.appointment.doctor_id
          ))
          .map((doctor) => ({ id: doctor.id, label: doctor.full_name }));

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Digital case sheet</h1>
        <p className="text-sm text-muted-foreground">
          {scope.lead.name} · {centerName ?? scope.lead.branch?.name}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          Use the Indian Standard tooth chart for general findings and future planning. Any
          treatment added must use an approved ICD-10 diagnosis or ICD-9-CM dental procedure code. Multiple teeth can be selected
          for one treatment, and pricing is entered only when the invoice is generated.
        </p>
      </div>
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(17rem,22rem)]">
        <div className="min-w-0">
          <CaseSheetEditor
            key={scope.appointment?.id ?? scope.lead.id}
            leadId={scope.lead.id}
            appointmentId={scope.appointment?.id ?? null}
            branchId={branchId}
            doctors={doctors}
            doctorLocked={Boolean(scope.appointment?.doctor_id)}
            treatmentCodes={treatmentCodes}
            pendingPlans={branchId ? { records: [], total: 0 } : progress.planned}
            medicationSuggestions={medicationSuggestions}
            initialMedicalHistory={scope.medicalHistory}
            successHref={ctx.role === "doctor" ? `/my-patients/${scope.lead.id}` : `/patients/${scope.lead.id}`}
          />
        </div>
        <VisitHistory leadId={scope.lead.id} completed={progress.completed} />
      </div>
    </div>
  );
}
