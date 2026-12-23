"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Lock } from "lucide-react";
import { apiFetch, ApiError } from "@/lib/client-api";
import { signInStaffWithPassword, staffFirebaseErrorMessage, type FirebaseWebConfig } from "@/lib/firebase-client";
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
        <div className="text-center">
          <Button asChild variant="link">
            <Link href={{ pathname: "/admin/forgot-password", query: login.includes("@") ? { email: login.trim() } : {} }}>Forgot password?</Link>
          </Button>
        </div>
      </form>
    </Card>
  );
}