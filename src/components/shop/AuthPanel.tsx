import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { PasswordField } from "@/components/ui/password-field";
import { customerPasswordLogin, registerCustomer } from "@/services/api";
import {
  customerPasswordIssue,
  emailIssue,
  phoneIssue,
  usernameIssue,
} from "@/lib/customer-auth";

type Mode = "login" | "register";

export function AuthPanel({ onDone }: { defaultName?: string; onDone?: () => void }) {
  const [mode, setMode] = useState<Mode>("login");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function go(next: Mode) {
    setMode(next);
    setError("");
    setPassword("");
  }

  const passwordError = mode === "register" && password.length > 0 ? customerPasswordIssue(password) : null;
  const registerReady =
    !usernameIssue(username) && !emailIssue(email) && !phoneIssue(phone) && !customerPasswordIssue(password);
  const loginReady = username.trim().length >= 1 && password.length >= 1;

  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        try {
          if (mode === "login") {
            await customerPasswordLogin(username, password);
            toast.success("Signed in");
          } else {
            await registerCustomer({ username, email, phone, password });
            toast.success("Account ready");
          }
          onDone?.();
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <label className="block text-sm font-semibold">
        {mode === "login" ? "Username, email or phone" : "Username"}
        <input
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          autoComplete="username"
          className="mt-1 h-11 w-full rounded-xl border-2 border-input bg-card px-3"
        />
      </label>
      {mode === "register" && (
        <>
          <label className="block text-sm font-semibold">
            Email
            <input
              value={email}
              type="email"
              autoComplete="email"
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 h-11 w-full rounded-xl border-2 border-input bg-card px-3"
            />
          </label>
          <label className="block text-sm font-semibold">
            Phone
            <input
              value={phone}
              inputMode="numeric"
              autoComplete="tel"
              onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 10))}
              className="mt-1 h-11 w-full rounded-xl border-2 border-input bg-card px-3"
            />
          </label>
        </>
      )}
      <PasswordField
        key={mode}
        value={password}
        onChange={setPassword}
        autoComplete={mode === "register" ? "new-password" : "current-password"}
      />
      {passwordError && (
        <p className="text-xs font-semibold text-primary" role="alert">
          {passwordError}
        </p>
      )}
      {mode === "register" && (
        <p className="text-xs text-muted-foreground">
          A phone number or email can only be registered once. WhatsApp codes are off for now — change your password
          from your account after you sign in.
        </p>
      )}
      {error && (
        <p className="text-sm font-semibold text-primary" role="alert">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy || (mode === "login" ? !loginReady : !registerReady)}>
        {mode === "login" ? "Sign in" : "Create account"}
      </Button>
      {mode === "login" ? (
        <button type="button" className="block text-sm font-semibold text-primary" onClick={() => go("register")}>
          New here? Create an account
        </button>
      ) : (
        <button type="button" className="block text-sm font-semibold text-primary" onClick={() => go("login")}>
          Already have an account? Sign in
        </button>
      )}
    </form>
  );
}
