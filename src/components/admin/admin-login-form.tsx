"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Lock } from "lucide-react";
import { apiFetch, ApiError } from "@/lib/client-api";
import { sendStaffPasswordResetEmail, signInStaffWithPassword, staffFirebaseErrorMessage, type FirebaseWebConfig } from "@/lib/firebase-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/display";
import { Field } from "@/components/checkout/address-fields";

export function AdminLoginForm({ next, firebase }: { next: string; firebase: FirebaseWebConfig | null }) {
  const [login, setLogin] = React.useState("");
  return <SignIn next={next} firebase={firebase} login={login} setLogin={setLogin} />;
}

function SignIn({
  next,
  firebase,
  login,
  setLogin,
}: {
  next: string;
  firebase: FirebaseWebConfig | null;
  login: string;
  setLogin: (v: string) => void;
}) {
  const router = useRouter();
  const [password, setPassword] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [resetting, setResetting] = React.useState(false);

  function finish() {
    router.replace(next);
    router.refresh();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const email = login.trim();
      if (firebase && email.includes("@")) {
        try {
          const result = await signInStaffWithPassword(firebase, email, password);
          if ("unverified" in result) {
            setNotice(`Verify your email first. We've sent a link to ${email}. Open it, then sign in again.`);
            setPassword("");
            return;
          }
          await apiFetch("/api/admin/auth/firebase", { body: { idToken: result.idToken } });
          return finish();
        } catch (err) {
          const code = err instanceof ApiError ? err.code : (err as { code?: unknown })?.code;
          const message = err instanceof Error ? err.message : String(err);
          console.error(
            err instanceof ApiError ? "Firebase admin session exchange failed" : "Firebase admin sign-in failed",
            `code=${typeof code === "string" ? code : "UNKNOWN"}`,
            `message=${message}`,
            err,
          );
          if (err instanceof ApiError) throw err;
          setError(staffFirebaseErrorMessage(err));
          setPassword("");
          return;
        }
      }
      await apiFetch("/api/admin/auth/login", { body: { login, password } });
      finish();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign in failed");
      setPassword("");
    } finally {
      setLoading(false);
    }
  }

  async function requestPasswordReset() {
    setError(null);
    setNotice(null);
    const email = login.trim();
    if (!email) {
      setError("Enter your staff email to request a reset link.");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setError("Enter a valid email address.");
      return;
    }
    if (!firebase) {
      setError("Password reset is not configured for this sign-in.");
      return;
    }

    setResetting(true);
    try {
      await sendStaffPasswordResetEmail(firebase, email);
      setNotice("If this email is registered, a reset link has been sent.");
    } catch (err) {
      const code = (err as { code?: unknown })?.code;
      const message = err instanceof Error ? err.message : String(err);
      console.error(
        "Firebase admin password reset request failed",
        `code=${typeof code === "string" ? code : "UNKNOWN"}`,
        `message=${message}`,
      );
      if (code === "auth/user-not-found") {
        setNotice("If this email is registered, a reset link has been sent.");
      } else {
        setError(staffFirebaseErrorMessage(err));
      }
    } finally {
      setResetting(false);
    }
  }

  return (
    <Card className="p-6">
      <form onSubmit={submit} className="space-y-4">
        <Field id="login" label={firebase ? "Email or username" : "Username"}>
          <Input id="login" type="text" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={login} onChange={(e) => setLogin(e.target.value)} required autoFocus />
        </Field>
        <Field id="password" label="Password">
          <Input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required aria-describedby={error ? "login-error" : notice ? "login-notice" : undefined} />
        </Field>
        {error && <p id="login-error" role="alert" className="text-sm text-danger">{error}</p>}
        {notice && <p id="login-notice" role="status" className="text-sm text-foreground">{notice}</p>}
        <Button type="submit" className="w-full" loading={loading} disabled={resetting}><Lock /> Sign in</Button>
        {firebase && (
          <div className="text-center">
            <Button type="button" variant="link" loading={resetting} disabled={loading} onClick={requestPasswordReset}>
              Forgot password?
            </Button>
          </div>
        )}
      </form>
    </Card>
  );
}