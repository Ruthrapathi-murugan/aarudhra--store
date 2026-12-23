import type { Metadata } from "next";
import { getFirebaseWebConfig } from "@/lib/env";
import { AdminPasswordResetForm } from "@/components/admin/admin-password-reset-form";
import { LogoFull } from "@/components/layout/logo";

export const metadata: Metadata = { title: "Reset admin password", robots: { index: false, follow: false } };

export default async function AdminPasswordResetPage({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string; oobCode?: string }>;
}) {
  const { mode, oobCode } = await searchParams;
  const code = mode === "resetPassword" ? oobCode ?? "" : "";

  return (
    <div className="flex min-h-dvh items-center justify-center bg-[radial-gradient(70%_60%_at_50%_0%,var(--primary-soft)_0%,transparent_70%)] px-4">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <LogoFull priority className="w-60" />
          <h1 className="mt-6 font-display text-2xl font-semibold">Reset admin password</h1>
          <p className="mt-1 text-sm text-muted-foreground">Choose a new password for your staff account.</p>
        </div>
        <AdminPasswordResetForm code={code} firebase={getFirebaseWebConfig()} />
      </div>
    </div>
  );
}
