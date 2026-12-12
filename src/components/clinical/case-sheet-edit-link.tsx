import Link from "next/link";
import { Button } from "@/components/ui/button";

/** The page and database enforce access to the audited amendment workflow. */
export function CaseSheetEditLink({ caseSheetId, canEdit }: { caseSheetId: string; canEdit: boolean }) {
  if (!canEdit) return null;

  return (
    <Button asChild size="sm" variant="outline">
      <Link href={`/case-sheets/${caseSheetId}/edit`}>Edit case sheet</Link>
    </Button>
  );
}
