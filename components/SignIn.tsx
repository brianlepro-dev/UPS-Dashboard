"use client";

import { signIn } from "next-auth/react";
import type { ProviderAvailability } from "@/auth";

export function SignIn({ available }: { available: ProviderAvailability }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center gap-6 px-6">
      <div className="text-center">
        <h1 className="text-3xl font-semibold text-sc-navy">Supply Chain Dashboard</h1>
        <p className="mt-2 text-sm text-sc-grey">UPS freight and Saddle Creek PPL per unit. Sign in with your Blueair Microsoft account.</p>
      </div>
      {available.microsoft ? (
        <button
          className="w-full rounded border border-sc-blue bg-sc-blue py-3 text-white hover:bg-sc-navy"
          onClick={() => signIn("microsoft-entra-id")}
        >
          Sign in with Microsoft
        </button>
      ) : (
        <p className="rounded border border-dashed border-sc-rule p-4 text-center text-sm text-sc-grey">
          Microsoft sign-in is not configured. Set AUTH_MICROSOFT_ENTRA_ID_ID and AUTH_MICROSOFT_ENTRA_ID_SECRET.
        </p>
      )}
    </main>
  );
}
