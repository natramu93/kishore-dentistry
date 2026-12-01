import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { BrandLogo } from "@/components/brand";
import { CLINIC_LOGO_PATH, CLINIC_LOGO_SIZE } from "@/lib/brand-assets";
import { TIRUPUR_CLINIC } from "@/lib/clinic";

afterEach(cleanup);

describe("clinic logo", () => {
  it("keeps the supplied PNG byte for byte", () => {
    const source = readFileSync(path.join(process.cwd(), "public", CLINIC_LOGO_PATH.slice(1)));
    expect(createHash("sha256").update(source).digest("hex"))
      .toBe("de7bbee35bbd1dc78ee195156fbbaa75a9fe32ad147d9deba09feb6080fcdd48");
  });

  it("uses the original URL without optimized variants, at a stable square aspect ratio", () => {
    render(<BrandLogo className="size-16" preload />);
    const logo = screen.getByRole("img", { name: TIRUPUR_CLINIC.brandName });
    expect(logo).toHaveAttribute("src", CLINIC_LOGO_PATH);
    expect(logo).not.toHaveAttribute("srcset");
    expect(logo).toHaveAttribute("width", String(CLINIC_LOGO_SIZE));
    expect(logo).toHaveAttribute("height", String(CLINIC_LOGO_SIZE));
    expect(logo).toHaveClass("object-contain", "size-16");
    expect(logo).not.toHaveClass("size-12");
    expect(logo).toHaveAttribute("draggable", "false");
    expect(document.head.querySelector(`link[rel="preload"][as="image"][href="${CLINIC_LOGO_PATH}"]`)).not.toBeNull();
  });

  it("does not announce the logo where an adjacent label already names its purpose", () => {
    const { container } = render(<BrandLogo decorative />);
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(container.querySelector("img")).toHaveAttribute("alt", "");
    expect(container.querySelector("img")).toHaveAttribute("aria-hidden", "true");
  });
});
