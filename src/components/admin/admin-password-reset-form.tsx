"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowLeft, KeyRound, Mail } from "lucide-react";
import { ApiError, apiFetch } from "@/lib/client-api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/display";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/checkout/address-fields";

export function AdminPasswordResetForm({ initialEmail = "" }: { initialEmail?: string }) {
  const [email, setEmail] = React.useState(initialEmail);
  const [codeSent, setCodeSent] = React.useState(false);
  const [complete, setComplete] = React.useState(false);
  const [code, setCode] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [resendSeconds, setResendSeconds] = React.useState(0);

  React.useEffect(() => {
    if (resendSeconds <= 0) return;
    const timer = window.setTimeout(() => setResendSeconds((seconds) => seconds - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [resendSeconds]);

  async function requestCode() {
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      await apiFetch("/api/admin/auth/password-reset", { body: { email: email.trim() } });
      setCodeSent(true);
      setResendSeconds(60);
      setNotice("If this is an active staff email, a six-digit code has been sent. It expires in 10 minutes.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "We couldn't send a reset code. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  async function submitRequest(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await requestCode();
  }

  async function submitReset(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (password !== confirmPassword) {
      setError("The passwords do not match.");
      return;
    }
    setLoading(true);
    try {
      await apiFetch("/api/admin/auth/password-reset/confirm", {
        body: { email: email.trim(), code, password },
      });
      setComplete(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "We couldn't update your password. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  if (complete) {
    return (
      <Card className="space-y-4 p-6">
        <div>
          <h2 className="font-display text-lg font-semibold">Password updated</h2>
          <p role="status" className="mt-1 text-sm text-muted-foreground">
            Your password has been updated in both the store and Firebase. Sign in with your new password.
          </p>
        </div>
        <Button asChild className="w-full">
          <Link href="/admin/login">Back to sign in</Link>
        </Button>
      </Card>
    );
  }

  return (
    <Card className="p-6">
      {codeSent ? (
        <form onSubmit={submitReset} className="space-y-4">
          <div>
            <h2 className="font-display text-lg font-semibold">Enter your reset code</h2>
            <p className="mt-1 text-sm text-muted-foreground">Check your inbox and Spam folder for the six-digit code.</p>
          </div>
          <Field id="reset-email" label="Staff email">
            <Input id="reset-email" type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
          </Field>
          <Field id="reset-code" label="Six-digit code">
            <Input
              id="reset-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
              required
              autoFocus
              aria-describedby={error ? "reset-error" : undefined}
            />
          </Field>
          <Field id="new-password" label="New password">
            <Input id="new-password" type="password" autoComplete="new-password" minLength={12} value={password} onChange={(event) => setPassword(event.target.value)} required />
          </Field>
          <Field id="confirm-password" label="Confirm new password">
            <Input id="confirm-password" type="password" autoComplete="new-password" minLength={12} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} required />
          </Field>
          <p className="text-xs text-muted-foreground">Use at least 12 characters with uppercase, lowercase, and a number.</p>
          {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
          {error && <p id="reset-error" role="alert" className="text-sm text-danger">{error}</p>}
          <Button type="submit" className="w-full" loading={loading}><KeyRound /> Update password</Button>
          <Button type="button" variant="outline" className="w-full" disabled={loading || resendSeconds > 0} onClick={() => void requestCode()}>
            <Mail /> {resendSeconds > 0 ? `Send a new code in ${resendSeconds}s` : "Send a new code"}
          </Button>
        </form>
      ) : (
        <form onSubmit={submitRequest} className="space-y-4">
          <div>
            <h2 className="font-display text-lg font-semibold">Reset admin password</h2>
            <p className="mt-1 text-sm text-muted-foreground">Enter your staff email and we&apos;ll send a one-time code.</p>
          </div>
          <Field id="reset-email" label="Staff email">
            <Input
              id="reset-email"
              type="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
              autoFocus={!initialEmail}
              aria-describedby={error ? "reset-error" : undefined}
            />
          </Field>
          {error && <p id="reset-error" role="alert" className="text-sm text-danger">{error}</p>}
          <Button type="submit" className="w-full" loading={loading}><Mail /> Send reset code</Button>
        </form>
      )}
      <div className="mt-4 text-center">
        <Button asChild variant="link">
          <Link href="/admin/login"><ArrowLeft /> Back to sign in</Link>
        </Button>
      </div>
    </Card>
  );
}
