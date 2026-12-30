export const PATIENT_MOBILE_PATTERN = "[0-9]{10}";
export const PATIENT_MOBILE_ERROR = "Enter exactly 10 digits for the mobile number, without spaces or a country code.";

const mobileSyntax = new RegExp(`^${PATIENT_MOBILE_PATTERN}$`);

export function isPatientMobile(value: unknown): value is string {
  return typeof value === "string" && value.length === 10 && mobileSyntax.test(value);
}
