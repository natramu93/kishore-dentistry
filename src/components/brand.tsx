import Image from "next/image";
import { CLINIC_LOGO_PATH, CLINIC_LOGO_SIZE } from "@/lib/brand-assets";
import { TIRUPUR_CLINIC } from "@/lib/clinic";
import { cn } from "@/lib/utils";

type BrandImageProps = {
  className?: string;
  decorative?: boolean;
  preload?: boolean;
};

export function BrandLogo({
  className,
  decorative = false,
  preload = false,
}: BrandImageProps) {
  return (
    <Image
      src={CLINIC_LOGO_PATH}
      unoptimized
      alt={decorative ? "" : TIRUPUR_CLINIC.brandName}
      aria-hidden={decorative || undefined}
      width={CLINIC_LOGO_SIZE}
      height={CLINIC_LOGO_SIZE}
      className={cn("size-12 shrink-0 object-contain select-none", className)}
      draggable={false}
      preload={preload}
    />
  );
}
