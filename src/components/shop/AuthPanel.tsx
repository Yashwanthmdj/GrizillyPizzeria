import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { identifyCustomer } from "@/services/api";
import { phoneIssue } from "@/lib/customer-auth";

/** Simple name + phone sign-in — no password. Used for account and checkout. */
export function AuthPanel({
  defaultName = "",
  defaultPhone = "",
  onDone,
  submitLabel = "Continue",
}: {
  defaultName?: string;
  defaultPhone?: string;
  onDone?: (user: { name: string; phone: string }) => void;
  submitLabel?: string;
}) {
  const [name, setName] = useState(defaultName);
  const [phone, setPhone] = useState(defaultPhone.replace(/\D/g, "").slice(0, 10));
  const [waMarketingConsent, setWaMarketingConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const phoneError = phone.length > 0 ? phoneIssue(phone) : null;
  const ready = name.trim().length >= 2 && !phoneIssue(phone);

  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        try {
          const user = await identifyCustomer({
            name: name.trim(),
            phone,
            ...(waMarketingConsent ? { waMarketingConsent: true } : {}),
          });
          toast.success("You're in");
          onDone?.({ name: user.name, phone: user.phone });
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <label className="block text-sm font-semibold">
        Name
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoComplete="name"
          placeholder="Your name"
          className="mt-1 h-11 w-full rounded-xl border-2 border-input bg-card px-3"
        />
      </label>
      <label className="block text-sm font-semibold">
        Phone
        <input
          value={phone}
          inputMode="numeric"
          autoComplete="tel"
          placeholder="10-digit mobile"
          onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 10))}
          className="mt-1 h-11 w-full rounded-xl border-2 border-input bg-card px-3"
        />
      </label>
      {phoneError && (
        <p className="text-xs font-semibold text-primary" role="alert">
          {phoneError}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        We use your number to find your orders and count visits. No password needed.
      </p>
      <label className="flex items-start gap-2 text-xs text-muted-foreground">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={waMarketingConsent}
          onChange={(e) => setWaMarketingConsent(e.target.checked)}
        />
        <span>
          Optional: send me WhatsApp offers from Grizzly Pizzeria. Unchecked by default. You can change this anytime
          in your account.
        </span>
      </label>
      {error && (
        <p className="text-sm font-semibold text-primary" role="alert">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy || !ready}>
        {busy ? "Saving…" : submitLabel}
      </Button>
    </form>
  );
}
