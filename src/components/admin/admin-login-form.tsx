"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Lock, Mail } from "lucide-react";
import { apiFetch, ApiError } from "@/lib/client-api";
import { sendStaffPasswordReset, signInStaffWithPassword, staffFirebaseErrorMessage, type FirebaseWebConfig } from "@/lib/firebase-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/display";
import { Field } from "@/components/checkout/address-fields";

export function AdminLoginForm({ next, firebase }: { next: string; firebase: FirebaseWebConfig | null }) {
  const [view, setView] = React.useState<"login" | "reset">("login");
  const [login, setLogin] = React.useState("");

  if (view === "reset" && firebase) {
    return <ResetPassword firebase={firebase} initialEmail={login.includes("@") ? login.trim() : ""} onBack={() => setView("login")} />;
  }
  return <SignIn next={next} firebase={firebase} login={login} setLogin={setLogin} onForgot={() => setView("reset")} />;
}

function SignIn({
  next,
  firebase,
  login,
  setLogin,
  onForgot,
}: {
  next: string;
  firebase: FirebaseWebConfig | null;
  login: string;
  setLogin: (v: string) => void;
  onForgot: () => void;
}) {
  const router = useRouter();
  const [password, setPassword] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);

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
      let firebaseError: unknown = null;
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
          if (err instanceof ApiError) throw err; // Firebase accepted the password, but the store refused it
          firebaseError = err; // not a Firebase login (or Firebase unreachable): try the store password
        }
      }
      try {
        await apiFetch("/api/admin/auth/login", { body: { login, password } });
      } catch (err) {
        if ((firebaseError as { code?: string } | null)?.code === "auth/too-many-requests") throw new Error(staffFirebaseErrorMessage(firebaseError));
        throw err;
      }
      finish();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign in failed");
      setPassword("");
    } finally {
      setLoading(false);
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
        <Button type="submit" className="w-full" loading={loading}><Lock /> Sign in</Button>
        {firebase && (
          <div className="text-center">
            <Button type="button" variant="link" onClick={onForgot}>Forgot password?</Button>
          </div>
        )}
      </form>
    </Card>
  );
}

function ResetPassword({ firebase, initialEmail, onBack }: { firebase: FirebaseWebConfig; initialEmail: string; onBack: () => void }) {
  const [email, setEmail] = React.useState(initialEmail);
  const [sentTo, setSentTo] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const to = email.trim();
      await sendStaffPasswordReset(firebase, to);
      setSentTo(to);
    } catch (err) {
      setError(staffFirebaseErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  if (sentTo) {
    return (
      <Card className="space-y-4 p-6">
        <div>
          <h2 className="font-display text-lg font-semibold">Check your email</h2>
          <p role="status" className="mt-1 text-sm text-muted-foreground">
            If <strong className="text-foreground">{sentTo}</strong> has a staff login, a link to set a new password is on its way. It can take a minute, so check your Spam folder too.
          </p>
        </div>
        <Button type="button" variant="outline" className="w-full" onClick={onBack}>Back to sign in</Button>
      </Card>
    );
  }

  return (
    <Card className="p-6">
      <form onSubmit={submit} className="space-y-4">
        <div>
          <h2 className="font-display text-lg font-semibold">Reset password</h2>
          <p className="mt-1 text-sm text-muted-foreground">Enter your staff email and we&apos;ll send you a link to set a new password.</p>
        </div>
        <Field id="reset-email" label="Staff email">
          <Input id="reset-email" type="email" autoComplete="email" autoCapitalize="none" spellCheck={false} value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus aria-describedby={error ? "reset-error" : undefined} />
        </Field>
        {error && <p id="reset-error" role="alert" className="text-sm text-danger">{error}</p>}
        <Button type="submit" className="w-full" loading={loading}><Mail /> Send reset link</Button>
        <div className="text-center">
          <Button type="button" variant="link" onClick={onBack}>Back to sign in</Button>
        </div>
      </form>
    </Card>
  );
}
