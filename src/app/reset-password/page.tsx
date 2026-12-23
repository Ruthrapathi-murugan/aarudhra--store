import type { Metadata } from "next";
import { getFirebaseWebConfig } from "@/lib/env";
import { LogoFull } from "@/components/layout/logo";
import { ResetPasswordForm } from "@/components/admin/reset-password-form";

export const metadata: Metadata = { title: "Reset password", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

type SearchParams = Promise<{ mode?: string; oobCode?: string }>;

export default async function ResetPasswordPage({ searchParams }: { searchParams: SearchParams }) {
  const { mode, oobCode } = await searchParams;
  const actionCode = mode === "resetPassword" ? oobCode ?? "" : "";

  return (
    <div className="flex min-h-dvh items-center justify-center bg-[radial-gradient(70%_60%_at_50%_0%,var(--primary-soft)_0%,transparent_70%)] px-4">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <LogoFull priority className="w-60" />
          <h1 className="mt-6 font-display text-2xl font-semibold">Reset your password</h1>
          <p className="mt-1 text-sm text-muted-foreground">Choose a new password for your staff account</p>
        </div>
        <ResetPasswordForm firebase={getFirebaseWebConfig()} actionCode={actionCode} />
      </div>
    </div>
  );
}
