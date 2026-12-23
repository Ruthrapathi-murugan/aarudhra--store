import type { Metadata } from "next";
import { AdminPasswordResetForm } from "@/components/admin/admin-password-reset-form";
import { LogoFull } from "@/components/layout/logo";

export const metadata: Metadata = { title: "Reset admin password", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function AdminForgotPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ email?: string }>;
}) {
  const { email } = await searchParams;
  const initialEmail = typeof email === "string" && email.length <= 200 ? email : "";
  return (
    <div className="flex min-h-dvh items-center justify-center bg-[radial-gradient(70%_60%_at_50%_0%,var(--primary-soft)_0%,transparent_70%)] px-4">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <LogoFull priority className="w-60" />
          <h1 className="mt-6 font-display text-2xl font-semibold">Admin password recovery</h1>
          <p className="mt-1 text-sm text-muted-foreground">Verify your staff email to choose a new password</p>
        </div>
        <AdminPasswordResetForm initialEmail={initialEmail} />
      </div>
    </div>
  );
}
