import type { Metadata } from "next";
import { getAuthContext } from "@/lib/auth/context";
import { getCaseSheetForEdit, isCaseSheetAmendmentWindowOpen, listTreatmentCodes } from "@/data/case-sheets";
import { CaseSheetEditor } from "@/components/clinical/case-sheet-editor";
import { VisitHistory } from "@/components/clinical/visit-history";
import { listMedicationSuggestions } from "@/data/catalogs";
import { getPatientTreatmentProgress } from "@/data/treatment-progress";
import { fmt } from "@/lib/tz";

export const metadata: Metadata = {
  title: "Amend Digital Case Sheet — Dr. Kishor's Dentistry CRM",
};

export default async function EditCaseSheetPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const [{ id }, ctx] = await Promise.all([params, getAuthContext()]);
  const record = await getCaseSheetForEdit(ctx, id);
  const amendmentWindowOpen = await isCaseSheetAmendmentWindowOpen(ctx, id);
  if (!amendmentWindowOpen) {
    const finalizedAt = fmt(record.caseSheet.finalized_at);
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Case sheet is read-only</h1>
          <p className="text-sm text-muted-foreground">
            {record.lead.name} · {record.lead.branch?.name} · {record.doctorName ?? "Treating doctor"}
          </p>
        </div>
        <div role="status" className="rounded-lg border bg-muted/30 p-4 text-sm">
          Case sheets can only be amended within 24 hours of finalization. This case sheet was finalized {finalizedAt}.
        </div>
      </div>
    );
  }
  const [treatmentCodes, medicationSuggestions, progress] = await Promise.all([
    listTreatmentCodes(ctx), listMedicationSuggestions(ctx, record.lead.branch_id),
    getPatientTreatmentProgress(ctx, record.lead.id, { planBranchId: record.caseSheet.branch_id }),
  ]);
  const doctors = [{
    id: record.caseSheet.doctor_id,
    label: ctx.role === "doctor" ? "Treating doctor (you)" : record.doctorName ?? "Treating doctor",
  }];

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Amend digital case sheet</h1>
        <p className="text-sm text-muted-foreground">
          {record.lead.name} · {record.lead.branch?.name} · {record.doctorName ?? "Treating doctor"}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          Visit time remains unchanged. Every amendment requires a reason and is retained with its prior version.
        </p>
      </div>
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(17rem,22rem)]">
        <div className="min-w-0">
          <CaseSheetEditor
            key={`${record.caseSheet.id}-${record.caseSheet.version}`}
            leadId={record.lead.id}
            appointmentId={record.caseSheet.appointment_id}
            doctors={doctors}
            doctorLocked
            treatmentCodes={treatmentCodes}
            pendingPlans={progress.planned}
            medicationSuggestions={medicationSuggestions}
            caseSheetId={record.caseSheet.id}
            expectedVersion={record.caseSheet.version}
            initialValues={{
              doctorId: record.caseSheet.doctor_id,
              visitAt: record.caseSheet.visit_at,
              chiefComplaint: record.caseSheet.chief_complaint ?? "",
              findings: record.caseSheet.findings ?? "",
              diagnosis: record.caseSheet.diagnosis ?? "",
              plan: record.caseSheet.plan ?? "",
              medicalHistory: record.medicalHistory,
              prescriptions: record.prescriptions,
              toothAssessments: record.toothAssessments,
              treatments: record.treatments,
            }}
            successHref={ctx.role === "doctor" ? `/my-patients/${record.lead.id}` : `/patients/${record.lead.id}`}
          />
        </div>
        <VisitHistory leadId={record.lead.id} completed={progress.completed} />
      </div>
    </div>
  );
}
