"use client";

import * as React from "react";
import Link from "next/link";
import {
  confirmStaffPasswordReset,
  staffPasswordResetErrorMessage,
  verifyStaffPasswordResetCode,
  type FirebaseWebConfig,
} from "@/lib/firebase-client";
import { passwordSchema } from "@/lib/validation/schemas";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/display";
import { Field } from "@/components/checkout/address-fields";

type ResetState = "checking" | "ready" | "failed" | "done";

function logResetError(phase: "verification" | "confirmation", err: unknown) {
  const code = (err as { code?: unknown })?.code;
  const message = err instanceof Error ? err.message : String(err);
  console.error(
    `Firebase admin password reset ${phase} failed`,
    `code=${typeof code === "string" ? code : "UNKNOWN"}`,
    `message=${message}`,
  );
}

export function AdminPasswordResetForm({ code, firebase }: { code: string; firebase: FirebaseWebConfig | null }) {
  const [state, setState] = React.useState<ResetState>("checking");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [confirmation, setConfirmation] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  React.useEffect(() => {
    let current = true;
    if (!firebase) {
      setError("Firebase password reset is not configured.");
      setState("failed");
      return;
    }
    if (!code) {
      setError("This reset link is missing its verification code. Request a new reset email.");
      setState("failed");
      return;
    }

    void verifyStaffPasswordResetCode(firebase, code)
      .then((verifiedEmail) => {
        if (!current) return;
        setEmail(verifiedEmail);
        setState("ready");
      })
      .catch((err: unknown) => {
        logResetError("verification", err);
        if (!current) return;
        setError(staffPasswordResetErrorMessage(err));
        setState("failed");
      });

    return () => {
      current = false;
    };
  }, [code, firebase]);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);

    const parsedPassword = passwordSchema.safeParse(password);
    if (!parsedPassword.success) {
      setError(parsedPassword.error.issues[0]?.message ?? "Choose a valid password.");
      return;
    }
    if (password !== confirmation) {
      setError("The passwords do not match.");
      return;
    }
    if (!firebase || !code) {
      setError("This reset link is no longer valid. Request a new reset email.");
      setState("failed");
      return;
    }

    setSubmitting(true);
    try {
      await confirmStaffPasswordReset(firebase, code, parsedPassword.data);
      setState("done");
      setPassword("");
      setConfirmation("");
    } catch (err) {
      logResetError("confirmation", err);
      setError(staffPasswordResetErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card className="p-6">
      {state === "checking" && <p role="status" className="text-sm text-muted-foreground">Checking your reset link…</p>}
      {state === "failed" && (
        <div className="space-y-4">
          <p role="alert" className="text-sm text-danger">{error}</p>
          <Button asChild className="w-full"><Link href="/admin/login">Back to admin sign in</Link></Button>
        </div>
      )}
      {state === "done" && (
        <div className="space-y-4">
          <p role="status" className="text-sm text-foreground">Your password has been updated. Sign in with your new password.</p>
          <Button asChild className="w-full"><Link href="/admin/login">Sign in</Link></Button>
        </div>
      )}
      {state === "ready" && (
        <form onSubmit={submit} className="space-y-4">
          <p className="text-sm text-muted-foreground">Set a new Firebase password for {email}.</p>
          <Field id="new-password" label="New password">
            <Input
              id="new-password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              aria-describedby={error ? "reset-error" : undefined}
            />
          </Field>
          <Field id="confirm-password" label="Confirm new password">
            <Input
              id="confirm-password"
              type="password"
              autoComplete="new-password"
              value={confirmation}
              onChange={(e) => setConfirmation(e.target.value)}
              required
              aria-describedby={error ? "reset-error" : undefined}
            />
          </Field>
          {error && <p id="reset-error" role="alert" className="text-sm text-danger">{error}</p>}
          <Button type="submit" className="w-full" loading={submitting}>Update password</Button>
        </form>
      )}
    </Card>
  );
}
