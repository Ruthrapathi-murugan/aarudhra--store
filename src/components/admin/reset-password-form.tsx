"use client";

import * as React from "react";
import Link from "next/link";
import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/display";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/checkout/address-fields";
import {
  confirmStaffPasswordReset,
  staffFirebaseErrorMessage,
  verifyStaffPasswordResetCode,
  type FirebaseWebConfig,
} from "@/lib/firebase-client";

export function ResetPasswordForm({
  firebase,
  actionCode,
}: {
  firebase: FirebaseWebConfig | null;
  actionCode: string;
}) {
  const [email, setEmail] = React.useState<string | null>(null);
  const [password, setPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [checking, setChecking] = React.useState(true);
  const [complete, setComplete] = React.useState(false);

  React.useEffect(() => {
    let active = true;

    async function verifyCode() {
      if (!firebase) {
        setError("Password reset is not configured for this store.");
        setChecking(false);
        return;
      }
      if (!actionCode) {
        setError("This email link doesn't contain a reset code. Request a new reset email or contact the store administrator.");
        setChecking(false);
        return;
      }

      try {
        const verifiedEmail = await verifyStaffPasswordResetCode(firebase, actionCode);
        if (active) setEmail(verifiedEmail);
      } catch (err) {
        if (active) setError(staffFirebaseErrorMessage(err));
      } finally {
        if (active) setChecking(false);
      }
    }

    void verifyCode();
    return () => {
      active = false;
    };
  }, [actionCode, firebase]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!firebase || !actionCode) return;
    setError(null);
    if (password !== confirmPassword) {
      setError("The passwords do not match.");
      return;
    }

    setLoading(true);
    try {
      await confirmStaffPasswordReset(firebase, actionCode, password);
      setComplete(true);
    } catch (err) {
      setError(staffFirebaseErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Card className="p-6">
      {checking ? (
        <p role="status" className="text-sm text-muted-foreground">Checking your reset link…</p>
      ) : complete ? (
        <div className="space-y-4">
          <div>
            <h2 className="font-display text-lg font-semibold">Password updated</h2>
            <p role="status" className="mt-1 text-sm text-muted-foreground">
              Your password has been changed. Sign in with your new password.
            </p>
          </div>
          <Button asChild className="w-full">
            <Link href="/admin/login">Back to sign in</Link>
          </Button>
        </div>
      ) : email ? (
        <form onSubmit={submit} className="space-y-4">
          <div>
            <h2 className="font-display text-lg font-semibold">Choose a new password</h2>
            <p className="mt-1 text-sm text-muted-foreground">Resetting password for {email}</p>
          </div>
          <Field id="new-password" label="New password">
            <Input
              id="new-password"
              type="password"
              autoComplete="new-password"
              minLength={6}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
              autoFocus
              aria-describedby={error ? "reset-error" : undefined}
            />
          </Field>
          <Field id="confirm-password" label="Confirm new password">
            <Input
              id="confirm-password"
              type="password"
              autoComplete="new-password"
              minLength={6}
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              required
              aria-describedby={error ? "reset-error" : undefined}
            />
          </Field>
          {error && <p id="reset-error" role="alert" className="text-sm text-danger">{error}</p>}
          <Button type="submit" className="w-full" loading={loading}><Lock /> Update password</Button>
        </form>
      ) : (
        <div className="space-y-4">
          <p role="alert" className="text-sm text-danger">{error ?? "This reset link is invalid."}</p>
          <Button asChild variant="outline" className="w-full">
            <Link href="/admin/login">Return to sign in and request a new link</Link>
          </Button>
        </div>
      )}
    </Card>
  );
}
