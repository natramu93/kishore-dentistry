import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";

export function RecordCenterPicker({ branches, href }: {
  branches: { id: string; name: string }[];
  href: (branchId: string) => string;
}) {
  return <section className="max-w-2xl space-y-3">
    <h1 className="text-2xl font-bold">Choose the center providing the service</h1>
    {branches.length ? <div className="flex flex-wrap gap-2">
      {branches.map((branch) => <Link key={branch.id} href={href(branch.id)}
        className={buttonVariants({ variant: "outline" })}>{branch.name}</Link>)}
    </div> : <p>No active center is available for your account.</p>}
  </section>;
}
