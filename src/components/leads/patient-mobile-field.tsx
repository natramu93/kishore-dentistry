"use client";

import type { FocusEventHandler } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { isPatientMobile, PATIENT_MOBILE_ERROR, PATIENT_MOBILE_PATTERN } from "@/lib/leads/mobile";

export function PatientMobileField({ id, existingMobile, required = false, statusId, onChange, onBlur }: {
  id: string;
  existingMobile?: string | null;
  required?: boolean;
  statusId?: string;
  onChange?: () => void;
  onBlur?: FocusEventHandler<HTMLInputElement>;
}) {
  const hasValidNumber = isPatientMobile(existingMobile);
  const hasLegacyNumber = Boolean(existingMobile) && !hasValidNumber;
  const needsNumber = required || hasValidNumber;
  const helpId = `${id}-help`;

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{needsNumber ? "Mobile *" : "Mobile"}</Label>
      <Input
        id={id}
        name="mobile"
        type="tel"
        inputMode="numeric"
        autoComplete="tel-national"
        pattern={PATIENT_MOBILE_PATTERN}
        defaultValue={hasValidNumber ? existingMobile : ""}
        required={needsNumber}
        aria-describedby={statusId ? `${helpId} ${statusId}` : helpId}
        onInvalid={(event) => event.currentTarget.setCustomValidity(PATIENT_MOBILE_ERROR)}
        onInput={(event) => event.currentTarget.setCustomValidity("")}
        onChange={onChange}
        onBlur={onBlur}
      />
      <p id={helpId} className="break-words text-xs text-muted-foreground">
        {PATIENT_MOBILE_ERROR}
        {hasLegacyNumber && <> Saved number: {existingMobile}. Leave blank to keep it.</>}
      </p>
    </div>
  );
}
