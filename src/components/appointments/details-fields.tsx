import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { APPOINTMENT_PURPOSE_MAX, REFERRING_DOCTOR_MAX } from "@/lib/appointments/details";

export function AppointmentDetailsFields({ idPrefix, referringDoctor, purpose }: {
  idPrefix: string;
  referringDoctor?: string | null;
  purpose?: string | null;
}) {
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-referring-doctor`}>Referring doctor (optional)</Label>
        <Input id={`${idPrefix}-referring-doctor`} name="referring_doctor_name"
          defaultValue={referringDoctor ?? ""} maxLength={REFERRING_DOCTOR_MAX} />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-purpose`}>Appointment purpose (optional)</Label>
        <Textarea id={`${idPrefix}-purpose`} name="purpose" rows={2}
          defaultValue={purpose ?? ""} maxLength={APPOINTMENT_PURPOSE_MAX}
          placeholder="e.g. Routine review or crown fitting" />
      </div>
    </>
  );
}
