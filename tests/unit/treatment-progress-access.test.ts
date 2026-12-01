import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@/lib/auth/context";

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({ from: vi.fn(), comments: vi.fn(), attachments: vi.fn() }));
vi.mock("@/data/db", () => ({ db: { from: mocks.from } }));
vi.mock("@/data/comments", () => ({ listComments: mocks.comments }));
vi.mock("@/data/clinical-attachments", () => ({ listClinicalAttachmentsForTreatment: mocks.attachments }));
import { getPatientTreatmentProgress, getTreatmentDetails, TREATMENT_PROGRESS_LIMIT } from "@/data/treatment-progress";

const leadId = "10000000-0000-4000-8000-000000000001";
const branchId = "10000000-0000-4000-8000-000000000002";
const userId = "10000000-0000-4000-8000-000000000003";
function context(role: AuthContext["role"]): AuthContext {
  return { role, userId, branchIds: [branchId], doctorId: role === "doctor" ? "doctor-id" : null } as unknown as AuthContext;
}

function chain(result: { data: unknown; error: unknown; count?: number }) {
  const query = {
    select: vi.fn(), eq: vi.fn(), is: vi.fn(), in: vi.fn(), limit: vi.fn(), order: vi.fn(),
    range: vi.fn().mockResolvedValue(result), maybeSingle: vi.fn().mockResolvedValue(result),
  };
  for (const key of ["select", "eq", "is", "in", "limit", "order"] as const) query[key].mockReturnValue(query);
  return query;
}

beforeEach(() => { vi.clearAllMocks(); mocks.comments.mockResolvedValue([]); mocks.attachments.mockResolvedValue([]); });

describe("patient treatment progress access", () => {
  it("loads visit remarks once for shared case sheets matched to the patient across centers", async () => {
    const lead = chain({ data: { branch_id: branchId, assignee_id: userId }, error: null });
    const planned = chain({ data: [], error: null, count: 0 });
    const completed = chain({ data: [
      { id: "one", case_sheet_id: "shared-sheet", notes: "Treatment description", doctor_name: "Dr Test" },
      { id: "two", case_sheet_id: "shared-sheet", notes: "Another description", doctor_name: "Dr Test" },
    ], error: null, count: 2 });
    const sheets = chain({ data: [], error: null });
    sheets.in.mockResolvedValue({ data: [{ id: "shared-sheet", findings: "Doctor's clinical comment" }], error: null });
    mocks.from.mockReturnValueOnce(lead).mockReturnValueOnce(planned).mockReturnValueOnce(completed).mockReturnValueOnce(sheets);
    const result = await getPatientTreatmentProgress(context("operations"), leadId);
    expect(sheets.select).toHaveBeenCalledWith("id, findings");
    expect(sheets.eq).toHaveBeenCalledWith("lead_id", leadId);
    expect(sheets.eq).not.toHaveBeenCalledWith("branch_id", expect.anything());
    expect(sheets.in).toHaveBeenCalledExactlyOnceWith("id", ["shared-sheet"]);
    expect(result.completed.records.map((row) => row.visit_remarks)).toEqual(["Doctor's clinical comment", "Doctor's clinical comment"]);
  });
  const treatmentId = "10000000-0000-4000-8000-000000000004";
  const detailRow = { id: treatmentId, branch_id: branchId, case_sheet_id: "sheet", notes: "Clinical note", doctor: { full_name: "Dr Test" },
    invoice_items: [{ active_billing: true }],
    case_sheet: { doctor_id: "doctor-id", finalized_at: "2026-10-27T09:00:00Z" } };

  it.each(["admin", "operations", "front_office", "clinical_head"] as const)("loads only a clicked patient's signed treatment for %s", async (role) => {
    const lead = chain({ data: { branch_id: branchId, assignee_id: userId }, error: null });
    const treatment = chain({ data: detailRow, error: null });
    mocks.from.mockReturnValueOnce(lead).mockReturnValueOnce(treatment);
    const result = await getTreatmentDetails(context(role), leadId, treatmentId);
    expect(treatment.eq).toHaveBeenCalledWith("id", treatmentId);
    expect(treatment.eq).toHaveBeenCalledWith("lead_id", leadId);
    expect(treatment.eq).not.toHaveBeenCalledWith("branch_id", expect.anything());
    expect(treatment.select.mock.calls[0]?.[0]).not.toMatch(/mobile|email|cost/);
    expect(mocks.attachments).toHaveBeenCalledWith(context(role), treatmentId);
    expect(mocks.comments).toHaveBeenCalledWith(context(role), leadId, { type: "treatment", id: treatmentId });
    expect(result.canUpload).toBe(true);
    expect(result.invoiced).toBe(true);
    expect(result.treatment).not.toHaveProperty("case_sheet");
  });

  it("shows treatment read-only to another front-desk assignee", async () => {
    mocks.from.mockReturnValueOnce(chain({ data: { branch_id: branchId, assignee_id: "other" }, error: null }));
    mocks.from.mockReturnValueOnce(chain({ data: detailRow, error: null }));
    const result = await getTreatmentDetails(context("front_office"), leadId, treatmentId);
    expect(result.treatment.id).toBe(treatmentId);
    expect(result.canUpload).toBe(false);
    expect(result.canWriteComments).toBe(false);
    expect(result.canModerate).toBe(false);
  });

  it("rejects missing or unsigned treatment records before loading their children", async () => {
    mocks.from.mockReturnValueOnce(chain({ data: { branch_id: branchId, assignee_id: userId }, error: null }))
      .mockReturnValueOnce(chain({ data: null, error: null }));
    await expect(getTreatmentDetails(context("operations"), leadId, treatmentId)).rejects.toThrow("Finalized treatment");
    expect(mocks.attachments).not.toHaveBeenCalled();
  });

  it.each([true, false])("preserves doctor file ownership and excludes comments/contact/billing (own visit: %s)", async (own) => {
    mocks.from.mockReturnValueOnce(chain({ data: { branch_id: branchId, assignee_id: userId }, error: null }))
      .mockReturnValueOnce(chain({ data: { id: "appointment" }, error: null }))
      .mockReturnValueOnce(chain({ data: null, error: null }))
      .mockReturnValueOnce(chain({ data: { ...detailRow, case_sheet: { ...detailRow.case_sheet, doctor_id: own ? "doctor-id" : "another-doctor" } }, error: null }));
    const result = await getTreatmentDetails(context("doctor"), leadId, treatmentId);
    expect(result.filesAvailable).toBe(own);
    expect(result.canUpload).toBe(own);
    expect(result.showComments).toBe(false);
    expect(result).not.toHaveProperty("invoiced");
    expect(mocks.comments).not.toHaveBeenCalled();
    expect(mocks.attachments.mock.calls).toHaveLength(own ? 1 : 0);
  });
  it.each(["operations", "front_office", "clinical_head", "admin"] as const)("loads independently counted planned/completed history for %s", async (role) => {
    const lead = chain({ data: { branch_id: branchId, assignee_id: userId }, error: null });
    const planned = chain({ data: [], error: null, count: 130 });
    const completed = chain({ data: [], error: null, count: 15 });
    mocks.from.mockReturnValueOnce(lead).mockReturnValueOnce(planned).mockReturnValueOnce(completed);
    const result = await getPatientTreatmentProgress(context(role), leadId, { planBranchId: branchId });
    expect(result.planned.total).toBe(130);
    expect(result.completed.total).toBe(15);
    expect(planned.select).toHaveBeenCalledWith(expect.not.stringMatching(/mobile|email|invoices/), { count: "exact" });
    expect(planned.eq).toHaveBeenCalledWith("lead_id", leadId);
    expect(planned.eq).toHaveBeenCalledWith("branch_id", branchId);
    expect(planned.eq).toHaveBeenCalledWith("is_pending", true);
    expect(mocks.from).toHaveBeenCalledWith("clinical_treatment_progress");
    expect(planned.range).toHaveBeenCalledWith(0, TREATMENT_PROGRESS_LIMIT - 1);
    expect(completed.eq).toHaveBeenCalledWith("clinical_status", "completed");
    expect(completed.eq).not.toHaveBeenCalledWith("branch_id", expect.anything());
  });

  it("denies access to front desk staff without a center allocation", async () => {
    mocks.from.mockReturnValue(chain({ data: { branch_id: branchId, assignee_id: "other-user" }, error: null }));
    await expect(getPatientTreatmentProgress({ ...context("front_office"), branchIds: [] }, leadId)).rejects.toThrow("Patient");
    expect(mocks.from).toHaveBeenCalledTimes(1);
  });

  it("denies a doctor without a patient relationship before loading clinical narrative", async () => {
    mocks.from.mockReturnValueOnce(chain({ data: { branch_id: branchId, assignee_id: userId }, error: null }))
      .mockReturnValueOnce(chain({ data: null, error: null }))
      .mockReturnValueOnce(chain({ data: null, error: null }));
    await expect(getPatientTreatmentProgress(context("doctor"), leadId)).rejects.toThrow("Patient history");
    expect(mocks.from).toHaveBeenCalledTimes(3);
  });

  it("checks the doctor's clinical relationship rather than the patient's registered branch", async () => {
    const appointment = chain({ data: null, error: null });
    const treatment = chain({ data: null, error: null });
    mocks.from.mockReturnValueOnce(chain({ data: { branch_id: "another-branch", assignee_id: userId }, error: null }))
      .mockReturnValueOnce(appointment).mockReturnValueOnce(treatment);
    await expect(getPatientTreatmentProgress(context("doctor"), leadId)).rejects.toThrow("Patient history");
    expect(appointment.in).toHaveBeenCalledWith("branch_id", [branchId]);
    expect(treatment.in).toHaveBeenCalledWith("branch_id", [branchId]);
  });

  it("loads whole patient history for a linked doctor without projecting contact details", async () => {
    const lead = chain({ data: { branch_id: branchId, assignee_id: userId }, error: null });
    const appointment = chain({ data: { id: "appointment" }, error: null });
    const relationship = chain({ data: null, error: null });
    const planned = chain({ data: [], error: null, count: 0 });
    const completed = chain({ data: [], error: null, count: 0 });
    mocks.from.mockReturnValueOnce(lead).mockReturnValueOnce(appointment).mockReturnValueOnce(relationship)
      .mockReturnValueOnce(planned).mockReturnValueOnce(completed);
    await getPatientTreatmentProgress(context("doctor"), leadId);
    expect(appointment.eq).toHaveBeenCalledWith("doctor_id", "doctor-id");
    expect(appointment.in).toHaveBeenCalledWith("branch_id", [branchId]);
    expect(lead.select).toHaveBeenCalledWith("branch_id, assignee_id");
    expect(planned.select.mock.calls[0]?.[0]).not.toMatch(/mobile|email/);
  });
});
