import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache, type ReactNode } from "react";
import { getAuthContext } from "@/lib/auth/context";
import { canAccessBranch, canDelete, canReadLead } from "@/lib/auth/guards";
import { getLeadRelated } from "@/data/leads";
import { listComments } from "@/data/comments";
import { listCaseSheetsForLead } from "@/data/case-sheets";
import { getPatientTreatmentProgress } from "@/data/treatment-progress";
import { listLegacyPatientBills } from "@/data/legacy-patient-bills";
import { LegacyBillHistory } from "@/components/patients/legacy-bill-history";
import { TreatmentProgressSummary } from "@/components/clinical/treatment-progress-summary";
import { VisitHistory } from "@/components/clinical/visit-history";
import { CaseSheetEditLink } from "@/components/clinical/case-sheet-edit-link";
import { PatientSectionNav } from "@/components/patients/patient-section-nav";
import { listAssignableUsers } from "@/data/users";
import { listDoctors, listTreatmentTypes, listLeadSources } from "@/data/catalogs";
import { LeadStatusBadge } from "@/components/lead-status-badge";
import { StatusStepper } from "@/components/leads/status-stepper";
import { TransitionActions } from "@/components/leads/transition-actions";
import { AppointmentReschedule } from "@/components/leads/appointment-reschedule";
import {
  ToothAssessmentHistory,
  type ToothAssessmentHistoryItem,
} from "@/components/clinical/tooth-assessment-history";
import { MedicalHistorySummary } from "@/components/clinical/medical-history-summary";
import { PatientIdentityFields } from "@/components/leads/patient-identity-fields";
import { patientDisplayName } from "@/lib/patient-demographics";
import { PrescriptionHistory } from "@/components/clinical/prescription-history";
import { ClinicalAttachmentPanel } from "@/components/clinical/clinical-attachment-panel";
import { LeadDeleteButton } from "@/components/leads/lead-delete-button";
import { ContactActions } from "@/components/contact-actions";
import { RowEditDialog } from "@/components/admin/row-edit-dialog";
import { updateLeadAction } from "@/actions/leads";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { CommentThread } from "@/components/comment-thread";
import { PaginationNav } from "@/components/pagination-nav";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { groupByCategory } from "@/lib/dental";
import { fmt, fmtDate, formatINR, toClinicInputValue } from "@/lib/tz";
import { ClipboardPlus } from "lucide-react";
import type {
  PatientMedicalHistoryVersion,
  PrescriptionItem,
} from "@/lib/database.types";
import type { ClinicalAttachmentView } from "@/lib/clinical-files";

const getLeadPageData = cache(async (id: string) => {
  const ctx = await getAuthContext();
  const related = await getLeadRelated(ctx, id);
  return { ctx, related };
});

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const { related } = await getLeadPageData(id);
  const leadName = related?.lead.name.replace(/\s+/g, " ").trim().slice(0, 80);
  return {
    title: related
      ? `${leadName || "Patient"} — Patient — Dr. Kishor's Dentistry CRM`
      : "Patient not found — Dr. Kishor's Dentistry CRM",
  };
}

export default async function PatientDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { id } = await params;
  const queryParams = await searchParams;
  const { ctx, related } = await getLeadPageData(id);
  if (!related) notFound();
  const {
    lead,
    appointments: appointmentRows,
    treatments: treatmentRows,
    followUps: followUpRows,
    invoices: invoiceRows,
    invoiceSummary,
    invoiceTotal,
    callLogs: callLogRows,
  } = related;
  const appointments = appointmentRows ?? [];
  const treatments = treatmentRows ?? [];
  const followUps = followUpRows ?? [];
  const invoices = invoiceRows ?? [];
  const callLogs = callLogRows ?? [];
  const localPatient = canReadLead(ctx, lead);
  const otherCenter = !canAccessBranch(ctx, lead.branch_id);

  const [comments, caseSheetResult, assignableUsers, doctors, treatmentTypes, sources, treatmentProgress, legacyBills] = await Promise.all([
    listComments(ctx, id),
    listCaseSheetsForLead(ctx, id, { page: Number(queryParams.page) }),
    localPatient ? listAssignableUsers(ctx, lead.branch_id) : Promise.resolve([]),
    localPatient ? listDoctors(ctx, { branchId: lead.branch_id }) : Promise.resolve([]),
    localPatient ? listTreatmentTypes(ctx, { branchId: lead.branch_id }) : Promise.resolve([]),
    localPatient ? listLeadSources(ctx) : Promise.resolve([]),
    getPatientTreatmentProgress(ctx, id),
    listLegacyPatientBills(ctx, id, Number(queryParams.legacyPage)),
  ]);
  const {
    caseSheets,
    currentToothAssessments,
    currentMedicalHistory,
    total: caseSheetTotal,
    page: caseSheetPage,
    pageSize: caseSheetPageSize,
  } = caseSheetResult;
  const canManage = localPatient && canDelete(ctx.role);
  const canAuthorCaseSheet = localPatient;
  const canViewClinicalNarrative = ctx.role !== "doctor";

  const scheduledAppointments = appointments
    .filter((appointment) => appointment.status === "scheduled")
    .sort((a, b) => Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at));
  // With multiple visits, let staff choose the appointment instead of opening
  // an unrelated future visit merely because it was first in the history list.
  const activeAppointment = scheduledAppointments[0] ?? null;
  const newCaseSheetHref = scheduledAppointments.length === 1 && activeAppointment
    ? `/case-sheets/new?lead=${lead.id}&appointment=${activeAppointment.id}`
    : "#patient-appointments";
  const interestGroups = groupByCategory(treatmentTypes).map((g) => ({
    category: g.category,
    items: g.items.map((t) => ({ id: t.id, name: t.name })),
  }));
  const canModerate = localPatient && ctx.role !== "front_office" && ctx.role !== "doctor";
  const canWriteComments =
    localPatient && ctx.role !== "doctor" &&
    (ctx.role !== "front_office" || lead.assignee_id === ctx.userId);
  const commentsByScope = new Map<string, typeof comments>();
  for (const comment of comments) {
    const key = `${comment.entity_type}:${comment.entity_id ?? ""}`;
    const bucket = commentsByScope.get(key);
    if (bucket) bucket.push(comment);
    else commentsByScope.set(key, [comment]);
  }
  const commentsFor = (entityType: string, entityId: string | null) =>
    commentsByScope.get(`${entityType}:${entityId ?? ""}`) ?? [];
  const commentProps = {
    leadId: lead.id,
    currentUserId: ctx.userId,
    canModerate,
    canWrite: canWriteComments,
  } as const;

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-bold tracking-tight">{patientDisplayName(lead)}</h1>
            <LeadStatusBadge status={lead.status} />
          </div>
          <p className="text-sm text-muted-foreground mt-1">
            {lead.branch?.name} · {lead.source?.name ?? "Unknown source"} · Added {fmtDate(lead.created_at)}
            {lead.gender && <> · Gender: {lead.gender[0].toUpperCase() + lead.gender.slice(1)}</>}
          </p>
        </div>
        <div className="flex w-full flex-col items-stretch gap-2 sm:w-auto sm:items-end">
          <div className="flex flex-wrap gap-2" aria-label="Patient quick actions">
            {otherCenter && (
              <Button asChild size="sm">
                <Link href={`/case-sheets/new?lead=${encodeURIComponent(lead.id)}`}>
                  <ClipboardPlus aria-hidden="true" /> Add treatment
                </Link>
              </Button>
            )}
            {canAuthorCaseSheet && activeAppointment && (
              <Button asChild size="sm">
                <Link href={newCaseSheetHref}>
                  <ClipboardPlus aria-hidden="true" />
                  {scheduledAppointments.length === 1 ? "Start case sheet" : "Choose visit for case sheet"}
                </Link>
              </Button>
            )}
            {(localPatient || otherCenter) && (
              <Button asChild size="sm" variant="outline">
                <Link href={`/invoices/new?lead=${encodeURIComponent(lead.id)}`}>Create invoice</Link>
              </Button>
            )}
          </div>
          {localPatient && <TransitionActions
            lead={{ id: lead.id, status: lead.status }}
            activeAppointmentId={scheduledAppointments.length === 1 ? activeAppointment?.id ?? null : null}
            appointmentOptions={scheduledAppointments.map((appointment) => ({
              id: appointment.id,
              label: `${fmt(appointment.scheduled_at)} · ${(appointment.doctor as { full_name: string } | null)?.full_name ?? "Doctor not assigned"}`,
            }))}
            assignableUsers={assignableUsers.map((u) => ({
              id: u.id,
              label: `${u.full_name || u.email} (${u.role})`,
            }))}
            doctors={doctors.map((d) => ({ id: d.id, label: d.full_name }))}
            role={ctx.role}
            userId={ctx.userId}
          />}
          {localPatient && <div className="flex flex-wrap items-center gap-1">
            <RowEditDialog title="Edit patient details" action={updateLeadAction.bind(null, lead.id)} contentClassName="sm:max-w-2xl">
              <div className="grid gap-3 sm:grid-cols-2">
                <PatientIdentityFields initialName={lead.name} initialTitle={lead.title} initialGender={lead.gender} />
                <div className="space-y-2">
                  <Label htmlFor="edit-mobile">Mobile</Label>
                  <Input id="edit-mobile" name="mobile" type="tel" inputMode="tel" autoComplete="tel" defaultValue={lead.mobile ?? ""} required={lead.mobile !== null} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-email">Email (optional)</Label>
                  <Input
                    id="edit-email"
                    name="email"
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    autoCapitalize="none"
                    autoCorrect="off"
                    enterKeyHint="next"
                    spellCheck={false}
                    defaultValue={lead.email ?? ""}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-source">Source</Label>
                  <select
                    id="edit-source"
                    name="source_id"
                    defaultValue={lead.source_id ?? ""}
                    className="h-11 w-full rounded-md border border-input bg-transparent px-3 text-sm"
                  >
                    <option value="">— None —</option>
                    {sources.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-interest">Treatment interest</Label>
                  <select
                    id="edit-interest"
                    name="interest_id"
                    defaultValue={lead.interest_id ?? ""}
                    className="h-11 w-full rounded-md border border-input bg-transparent px-3 text-sm"
                  >
                    <option value="">— None —</option>
                    {interestGroups.map((g) => (
                      <optgroup key={g.category} label={g.category}>
                        {g.items.map((t) => (
                          <option key={t.id} value={t.id}>{t.name}</option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-age">Age (years)</Label>
                  <Input id="edit-age" name="age" type="number" min="0" max="120" step="any" inputMode="decimal" aria-describedby="edit-age-help" defaultValue={lead.age ?? ""} />
                  <p id="edit-age-help" className="text-xs text-muted-foreground">Enter years, including decimals (for example, 2.5 or 25.5).</p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-dob">Date of birth</Label>
                  <Input id="edit-dob" name="dob" type="date" defaultValue={lead.dob ?? ""} />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-notes">Notes</Label>
                <Textarea id="edit-notes" name="notes" rows={3} defaultValue={lead.notes ?? ""} />
              </div>
            </RowEditDialog>
            {canManage && <LeadDeleteButton leadId={lead.id} />}
          </div>}
        </div>
      </div>
      {otherCenter && <p className="rounded-md border bg-muted/40 p-3 text-sm" role="status">
        This patient is registered at {lead.branch?.name ?? "another center"}. Existing records are read-only.
        You can add an invoice or record treatment at your own center.
      </p>}

      <StatusStepper status={lead.status} />

      <PatientSectionNav sections={[
        { id: "patient-overview", label: "Overview" },
        { id: "patient-appointments", label: "Appointments" },
        { id: "patient-clinical", label: "Clinical" },
        { id: "patient-invoices", label: "Invoices" },
        ...(legacyBills.total ? [{ id: "legacy-bill-history", label: "Historical bills" }] : []),
        ...(followUps.length ? [{ id: "patient-follow-ups", label: "Past follow-up history" }] : []),
        { id: "patient-notes", label: "Notes" },
        { id: "visit-history", label: "Visit History" },
      ]} />

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(17rem,1fr)]">
        <div className="min-w-0 space-y-4">
          {/* Contact details */}
          <Card id="patient-overview" className="scroll-mt-20 border-l-4 border-l-gold">
            <CardHeader>
                <CardTitle className="text-base">Patient details</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="grid gap-x-4 gap-y-3 text-sm sm:grid-cols-2 md:grid-cols-3">
                <Field
                  label="Mobile"
                  value={
                    lead.mobile ? <a href={`tel:${lead.mobile}`} className="underline-offset-2 hover:underline">
                      {lead.mobile}
                    </a> : null
                  }
                />
                <Field
                  label="Email"
                  value={
                    lead.email ? (
                      <a href={`mailto:${lead.email}`} className="break-all underline-offset-2 hover:underline">
                        {lead.email}
                      </a>
                    ) : null
                  }
                />
                <Field label="Age" value={lead.age?.toString()} />
                <Field label="Date of birth" value={lead.dob ? fmtDate(lead.dob) : null} />
                <Field label="Assignee" value={lead.assignee?.full_name ?? "Unassigned"} />
                <Field label="Center" value={lead.branch?.name} />
                <Field label="Treatment interest" value={lead.interest?.name} />
                <Field label="Source" value={lead.source?.name} />
              </dl>
              {localPatient && <ContactActions mobile={lead.mobile} email={lead.email} />}
              {lead.notes && (
                <p className="mt-4 text-sm whitespace-pre-wrap border-t pt-3 text-muted-foreground">
                  {lead.notes}
                </p>
              )}
            </CardContent>
          </Card>

          {canViewClinicalNarrative && (
            <Card className="border-l-4 border-l-rose-400">
              <CardHeader>
                <CardTitle className="text-base">Medical history</CardTitle>
              </CardHeader>
              <CardContent>
                {currentMedicalHistory ? (
                  <MedicalHistorySummary
                    reviewStatus={currentMedicalHistory.review_status}
                    conditions={currentMedicalHistory.conditions}
                    description={currentMedicalHistory.description}
                  />
                ) : (
                  <p className="text-sm text-muted-foreground">
                    Medical history has not yet been reviewed. It will be recorded with the next digital case sheet.
                  </p>
                )}
              </CardContent>
            </Card>
          )}

          {/* Appointments */}
          <Card id="patient-appointments" className="scroll-mt-20 border-l-4 border-l-violet-400">
            <CardHeader>
              <CardTitle className="text-base">Appointments</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {appointments.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  {localPatient ? "None yet — book one from the actions above when the patient is assigned." : "No appointments recorded."}
                </p>
              )}
              {appointments.map((a) => (
                <div key={a.id} className="rounded-lg border p-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="text-sm font-medium">{fmt(a.scheduled_at)}</div>
                    <Badge
                      variant={a.status === "scheduled" ? "default" : "secondary"}
                      className="capitalize"
                    >
                      {a.status.replaceAll("_", " ")}
                    </Badge>
                  </div>
                  <p className="text-sm text-muted-foreground mt-1">
                    {(a.doctor as { full_name: string } | null)?.full_name ?? "Doctor TBD"}
                    {a.notes ? ` · ${a.notes}` : ""}
                  </p>
                  {a.referring_doctor_name && <p className="text-sm [overflow-wrap:anywhere]">Referred by: {a.referring_doctor_name}</p>}
                  {a.purpose && <p className="text-sm [overflow-wrap:anywhere]">Visit purpose: {a.purpose}</p>}
                  {localPatient && a.status === "scheduled" && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {canAuthorCaseSheet && (
                        <Button asChild size="sm">
                          <Link href={`/case-sheets/new?lead=${lead.id}&appointment=${a.id}`}>
                            Start case sheet for this visit
                          </Link>
                        </Button>
                      )}
                      <AppointmentReschedule
                        appointmentId={a.id}
                        leadId={lead.id}
                        doctors={doctors.map((d) => ({ id: d.id, label: d.full_name }))}
                        defaultScheduledAt={toClinicInputValue(a.scheduled_at)}
                        defaultDoctorId={a.doctor_id}
                        defaultNotes={a.notes}
                        defaultReferringDoctor={a.referring_doctor_name}
                        defaultPurpose={a.purpose}
                      />
                    </div>
                  )}
                  <CommentThread
                    {...commentProps}
                    comments={commentsFor("appointment", a.id)}
                    entityType="appointment"
                    entityId={a.id}
                    compact
                  />
                </div>
              ))}
            </CardContent>
          </Card>

          {/* Treatments */}
          <Card id="patient-clinical" className="scroll-mt-20 border-l-4 border-l-emerald-400">
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base">Digital case sheets &amp; treatment history</CardTitle>
              </div>
              {canAuthorCaseSheet && activeAppointment && (
                <Button asChild size="sm" variant="outline">
                  <Link href={newCaseSheetHref}>
                    <ClipboardPlus aria-hidden="true" />
                    {scheduledAppointments.length === 1 ? "Add case sheet" : "Choose appointment"}
                  </Link>
                </Button>
              )}
            </CardHeader>
            <CardContent className="space-y-4">
              <TreatmentProgressSummary leadId={id} planned={treatmentProgress.planned} />
              {caseSheets.length === 0 && treatments.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  No case sheet has been recorded yet.
                </p>
              )}
              {canViewClinicalNarrative && currentToothAssessments.length > 0 && (
                <section className="space-y-2 rounded-lg border border-primary/20 bg-primary/5 p-3" aria-labelledby="current-tooth-summary">
                  <div>
                    <h3 id="current-tooth-summary" className="text-sm font-semibold">Latest recorded whole-mouth tooth summary</h3>
                    <p className="text-xs text-muted-foreground">Most recent signed assessment for each recorded tooth, with its examination date and clinician.</p>
                  </div>
                  <ToothAssessmentHistory assessments={currentToothAssessments} />
                </section>
              )}
              {caseSheets.map((sheet) => {
                const doctor = sheet.doctor as { full_name: string } | null;
                const careBranch = sheet.branch as { name: string } | null;
                const hasTreatments = Array.isArray(sheet.treatments) && sheet.treatments.length > 0;
                const toothAssessments = ((sheet.tooth_assessments ?? []) as ToothAssessmentHistoryItem[]).map(
                  (assessment) => ({ ...assessment, doctor_name: doctor?.full_name ?? null })
                );
                const historyLink = sheet.medical_history as {
                  history: PatientMedicalHistoryVersion | null;
                } | null | undefined;
                const visitMedicalHistory = historyLink?.history ?? null;
                const prescriptionItems = (sheet.prescription_items ?? []) as PrescriptionItem[];
                const amendments = (sheet.amendments ?? []) as Array<{
                  id: string;
                  revision: number;
                  reason: string;
                  changed_by_name: string;
                  changed_at: string;
                }>;
                const clinicalAttachments = (
                  (sheet.case_sheet_attachments ?? []) as ClinicalAttachmentView[]
                ).filter((attachment) => attachment.status === "ready" && !attachment.treatment_id);
                return (
                  <section key={sheet.id} id={`case-${sheet.id}`} className="scroll-mt-20 rounded-lg border p-3" aria-labelledby={`case-heading-${sheet.id}`}>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <h3 id={`case-heading-${sheet.id}`} className="text-sm font-semibold">
                          Visit {fmt(sheet.visit_at)}
                        </h3>
                        <p className="text-xs text-muted-foreground">
                          {doctor?.full_name ?? "Doctor not recorded"}{careBranch?.name && ` · ${careBranch.name}`} · Digitally finalized {fmt(sheet.finalized_at)}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <CaseSheetEditLink caseSheetId={sheet.id} canEdit={canAuthorCaseSheet && sheet.branch_id === lead.branch_id} />
                        <Badge variant="secondary">Finalized · v{sheet.version ?? 1}</Badge>
                      </div>
                    </div>
                    {amendments.length > 0 && (
                      <details className="mt-3 rounded-md border bg-muted/20 p-3">
                        <summary className="cursor-pointer text-sm font-semibold">
                          Amendment history ({amendments.length})
                        </summary>
                        <ol className="mt-2 space-y-2 text-sm">
                          {amendments.map((amendment) => (
                            <li key={amendment.id} className="border-l-2 border-primary/30 pl-3">
                              <p className="font-medium">Revision {amendment.revision} · {fmt(amendment.changed_at)} · {amendment.changed_by_name}</p>
                              <p className="text-muted-foreground">{amendment.reason}</p>
                            </li>
                          ))}
                        </ol>
                      </details>
                    )}
                    {canViewClinicalNarrative && (
                      <>
                        <dl className="mt-3 grid gap-2 rounded-md bg-muted/40 p-3 text-sm sm:grid-cols-2">
                          <Field label="Chief complaint" value={sheet.chief_complaint} />
                          <Field label="Clinical remarks" value={sheet.findings} />
                          {sheet.diagnosis && <Field label="Previously recorded diagnosis" value={sheet.diagnosis} />}
                          {sheet.plan && <Field label="Previously recorded plan" value={sheet.plan} />}
                        </dl>
                        <div className="mt-3">
                          <p className="mb-2 text-sm font-semibold">Medical history at this visit</p>
                          {visitMedicalHistory ? (
                            <MedicalHistorySummary
                              reviewStatus={visitMedicalHistory.review_status}
                              conditions={visitMedicalHistory.conditions}
                              description={visitMedicalHistory.description}
                              compact
                            />
                          ) : (
                            <dl>
                              <Field label="Medical history" value={sheet.medical_alerts} />
                            </dl>
                          )}
                        </div>
                        {toothAssessments.length > 0 && (
                          <details className="mt-3 rounded-md border bg-muted/20 p-3">
                            <summary className="cursor-pointer text-sm font-semibold">
                              General tooth examination ({toothAssessments.length})
                            </summary>
                            <ToothAssessmentHistory assessments={toothAssessments} className="mt-3" />
                          </details>
                        )}
                        <div className="mt-3">
                          <PrescriptionHistory items={prescriptionItems} />
                        </div>
                        <div className="mt-3">
                          <ClinicalAttachmentPanel
                            caseSheetId={sheet.id}
                            initialAttachments={clinicalAttachments}
                            canUpload={canAuthorCaseSheet && sheet.branch_id === lead.branch_id}
                          />
                        </div>
                      </>
                    )}
                    {!hasTreatments && <p className="mt-3 rounded-md border border-dashed p-3 text-sm text-muted-foreground">
                      Examination-only visit — no treatment was recorded.
                    </p>}
                  </section>
                );
              })}
              <PaginationNav
                pathname={`/patients/${id}`}
                searchParams={queryParams}
                page={caseSheetPage}
                pageSize={caseSheetPageSize}
                total={caseSheetTotal}
              />
              {treatments.filter((t) => !t.case_sheet_id).length > 0 && (
                <section className="rounded-lg border border-dashed p-3">
                  <h3 className="text-sm font-semibold">Legacy treatment history</h3>
                  <p className="mt-1 text-xs text-muted-foreground">
                    These records predate digital treatment codes and remain available for reference. Create any new invoice separately in the invoice section.
                  </p>
                  <ul className="mt-3 space-y-2">
                    {treatments.filter((t) => !t.case_sheet_id).map((t) => (
                      <li key={t.id} className="text-sm">
                        {(t.treatment_type as { name: string } | null)?.name ?? "Legacy treatment"} · {fmt(t.treated_at)}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </CardContent>
          </Card>

          {/* Preserve historical reminders without an active follow-up workflow. */}
          {followUps.length > 0 && <Card id="patient-follow-ups" className="scroll-mt-20 border-l-4 border-l-amber-400">
            <CardHeader>
              <CardTitle className="text-base">Past follow-up history</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-sm text-muted-foreground">Historical reminders only. Use Book appointment to schedule a visit.</p>
              {followUps.map((f) => (
                <div key={f.id} className="rounded-lg border p-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="text-sm font-medium">Due {fmt(f.due_at)}</div>
                    <Badge
                      variant={f.status === "pending" ? "default" : "secondary"}
                      className="capitalize"
                    >
                      {f.status}
                    </Badge>
                  </div>
                  {(f.reason || f.outcome_notes) && (
                    <p className="text-sm text-muted-foreground mt-1">
                      {f.reason}
                      {f.outcome_notes ? ` — ${f.outcome_notes}` : ""}
                    </p>
                  )}
                  <CommentThread
                    {...commentProps}
                    comments={commentsFor("follow_up", f.id)}
                    entityType="follow_up"
                    entityId={f.id}
                    compact
                  />
                </div>
              ))}
            </CardContent>
          </Card>}

          {/* Invoices */}
          <Card id="patient-invoices" className="scroll-mt-20 border-l-4 border-l-blue-400">
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <CardTitle className="text-base">Invoices</CardTitle>
                {(localPatient || otherCenter) && (
                  <div className="flex flex-wrap gap-2">
                    <Button asChild size="sm" variant="outline">
                      <Link href={`/invoices/new?lead=${encodeURIComponent(lead.id)}&preset=consultation`}>Consultation invoice</Link>
                    </Button>
                    <Button asChild size="sm">
                      <Link href={`/invoices/new?lead=${encodeURIComponent(lead.id)}`}>Create invoice</Link>
                    </Button>
                  </div>
                )}
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex flex-wrap gap-x-6 gap-y-1 rounded-md bg-muted/40 px-3 py-2 text-sm" aria-label="CRM invoice and payment totals">
                <span>CRM invoices: <strong>{formatINR(invoiceSummary.total_invoiced)}</strong></span>
                <span>Paid on CRM invoices: <strong>{formatINR(invoiceSummary.amount_paid)}</strong></span>
                <span>Outstanding on CRM invoices: <strong>{formatINR(invoiceSummary.balance_due)}</strong></span>
              </div>
              {invoiceTotal !== null && invoiceTotal > invoices.length && (
                <p className="text-sm text-muted-foreground">
                  Showing {invoices.length} of {invoiceTotal} invoices. <Link className="font-medium text-primary underline underline-offset-4" href={`/invoices?lead=${encodeURIComponent(lead.id)}`} target="_blank" rel="noopener noreferrer" title="Opens in a new tab">View all patient invoices</Link>
                </p>
              )}
              {invoices.map((inv) => (
                <div key={inv.id} className="rounded-lg border p-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                    <Link href={`/invoices/${inv.id}`} target="_blank" rel="noopener noreferrer" title="Opens in a new tab" className="text-sm font-medium hover:underline">
                      {inv.invoice_number}
                    </Link>
                    <div className="flex flex-wrap items-center gap-2">
                      {inv.invoice_kind === "consultation" && <Badge variant="outline">Consultation</Badge>}
                      {inv.invoice_kind === "opening_balance" && <Badge variant="outline">Opening balance</Badge>}
                      <span className="text-sm font-semibold">{formatINR(inv.status === "cancelled" ? 0 : inv.total)}</span>
                      <Badge variant={inv.status === "paid" ? "default" : "secondary"} className="capitalize">
                        {inv.status}
                      </Badge>
                    </div>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
                    {inv.branch?.name && <span>Billing center: {inv.branch.name}</span>}
                    <span>Paid: {formatINR(inv.amount_paid)}</span>
                    <span>Pending: {formatINR(inv.balance_due)}</span>
                  </div>
                  <CommentThread
                    {...commentProps}
                    comments={commentsFor("invoice", inv.id)}
                    canWrite={commentProps.canWrite && inv.branch_id === lead.branch_id}
                    canModerate={commentProps.canModerate && inv.branch_id === lead.branch_id}
                    entityType="invoice"
                    entityId={inv.id}
                    compact
                  />
                </div>
              ))}
              <LegacyBillHistory history={legacyBills} pathname={`/patients/${id}`} query={queryParams} />
            </CardContent>
          </Card>

          {/* Calls linked by the provider webhook */}
          {callLogs.length > 0 && (
            <Card className="border-l-4 border-l-violet-400">
              <CardHeader>
                <CardTitle className="text-base">Call history</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {callLogs.map((call) => (
                  <div key={call.id} className="flex flex-wrap items-start justify-between gap-2 border-b pb-3 last:border-0 last:pb-0">
                    <div>
                      <Link className="font-medium hover:underline" href={`/call-logs/${call.id}`}>
                        {call.caller_name ?? call.phone ?? "Provider call"}
                      </Link>
                      <div className="text-xs text-muted-foreground">{call.source_system} · {call.external_call_id}</div>
                    </div>
                    <div className="text-right text-sm"><Badge variant={call.status === "completed" ? "default" : "secondary"}>{call.status.replace("_", " ")}</Badge><div className="mt-1 text-xs text-muted-foreground">{call.started_at ? fmt(call.started_at) : "Time unavailable"}</div></div>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {/* General comments — bottom of the patient page */}
          <Card id="patient-notes" className="scroll-mt-20 border-l-4 border-l-muted-foreground/30">
            <CardHeader>
              <CardTitle className="text-base">Patient notes &amp; comments</CardTitle>
            </CardHeader>
            <CardContent>
              <CommentThread
                {...commentProps}
                comments={commentsFor("lead", null)}
                entityType="lead"
                entityId={null}
              />
            </CardContent>
          </Card>
        </div>

        <aside className="min-w-0 space-y-4" aria-label="Visit history">
          <VisitHistory leadId={id} completed={treatmentProgress.completed} />
        </aside>
      </div>
    </div>
  );
}

function Field({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="whitespace-pre-wrap break-words font-medium">{value || "—"}</dd>
    </div>
  );
}
