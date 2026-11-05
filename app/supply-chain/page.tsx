import { auth, getProviderAvailability } from "@/auth";
import { SignIn } from "@/components/SignIn";
import { SupplyChainPortal } from "@/components/SupplyChainPortal";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Supply Chain Unit Cost",
  description: "Freight and PPL cost per unit by SKU and channel.",
};

export default async function SupplyChainPage() {
  const session = await auth();
  const anyLinked = session?.linked?.microsoft || session?.linked?.asana;
  if (!session || !anyLinked) {
    return <SignIn available={getProviderAvailability()} />;
  }
  return <SupplyChainPortal />;
}
