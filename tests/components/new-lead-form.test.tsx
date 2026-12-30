import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NewLeadForm } from "@/app/(app)/patients/new/new-lead-form";
import { PatientMobileField } from "@/components/leads/patient-mobile-field";
import { checkDuplicateMobile } from "@/actions/leads";

vi.mock("@/actions/leads", () => ({
  checkDuplicateMobile: vi.fn().mockResolvedValue([]),
  createLeadAndRedirect: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("new lead form", () => {
  it("presents patient email as optional with mobile-friendly input hints", () => {
    render(
      <NewLeadForm
        branches={[
          {
            id: "11111111-1111-4111-8111-111111111111",
            name: "Tirupur",
            code: "TIR",
            address: null,
            phone: null,
            company_name: null,
            invoice_email: null,
            gst_number: null,
            appointment_whatsapp_enabled: true,
            timezone: "Asia/Kolkata",
            is_active: true,
            created_at: "2026-09-03T00:00:00.000Z",
            updated_at: "2026-09-03T00:00:00.000Z",
          },
        ]}
        sources={[]}
        treatmentOptions={[]}
      />
    );

    const email = screen.getByRole("textbox", { name: "Email (optional)" });
    expect(email).not.toBeRequired();
    expect(email).toHaveAttribute("type", "email");
    expect(email).toHaveAttribute("inputmode", "email");
    expect(email).toHaveAttribute("autocomplete", "email");
    expect(email).toHaveAttribute("autocapitalize", "none");
    expect(email).toHaveAttribute("autocorrect", "off");
    expect(email).toHaveAttribute("enterkeyhint", "next");
    expect(email).toHaveAttribute("spellcheck", "false");
  });

  it("accepts decimal ages with a decimal keyboard and no native integer-step restriction", () => {
    render(<NewLeadForm branches={[]} sources={[]} treatmentOptions={[]} />);
    const age = screen.getByRole("spinbutton", { name: "Age (years)" });
    expect(age).toHaveAttribute("step", "any");
    expect(age).toHaveAttribute("inputmode", "decimal");
    expect(age).toHaveAccessibleDescription(/Enter years, including decimals/);
    for (const value of ["0.2", "2.5", "4.3", "25.5", "119.99"]) {
      fireEvent.change(age, { target: { value } });
      expect(age).toHaveValue(Number(value));
      expect((age as HTMLInputElement).checkValidity()).toBe(true);
    }
  });

  it("blocks malformed mobile numbers without truncating them and checks duplicates only at 10 digits", async () => {
    render(<NewLeadForm branches={[]} sources={[]} />);
    const mobile = screen.getByRole("textbox", { name: "Mobile *" }) as HTMLInputElement;
    expect(mobile).toBeRequired();
    expect(mobile).toHaveAttribute("inputmode", "numeric");
    expect(mobile).toHaveAccessibleDescription(/exactly 10 digits/);
    for (const value of ["987654321", "98765432101", "+919876543210", "98765 43210", "987654321A"]) {
      fireEvent.input(mobile, { target: { value } });
      expect(mobile).toHaveValue(value);
      expect(mobile.checkValidity()).toBe(false);
      expect(mobile.validationMessage).toMatch(/exactly 10 digits/);
      fireEvent.blur(mobile);
    }
    expect(checkDuplicateMobile).not.toHaveBeenCalled();
    fireEvent.input(mobile, { target: { value: "0987654321" } });
    expect(mobile.checkValidity()).toBe(true);
    fireEvent.blur(mobile);
    expect(checkDuplicateMobile).toHaveBeenCalledWith("0987654321");
    await waitFor(() => expect(screen.getByRole("status")).not.toHaveTextContent("Checking"));
  });

  it.each([null, "+919876543210"])("allows unrelated edits when the saved mobile is %j", (existingMobile) => {
    render(<PatientMobileField id="edit-mobile" existingMobile={existingMobile} />);
    const mobile = screen.getByRole("textbox", { name: "Mobile" }) as HTMLInputElement;
    expect(mobile).toHaveValue("");
    expect(mobile.checkValidity()).toBe(true);
    if (existingMobile) expect(mobile).toHaveAccessibleDescription(/leave blank to keep it/i);
    fireEvent.input(mobile, { target: { value: "987654321" } });
    expect(mobile.checkValidity()).toBe(false);
    fireEvent.input(mobile, { target: { value: "9876543210" } });
    expect(mobile.checkValidity()).toBe(true);
  });
});
