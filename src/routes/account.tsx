import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { BearMark, LoadingScreen } from "@/components/brand";
import { PageHead, ShopLayout, seo } from "@/components/shop/ShopLayout";
import { AuthPanel } from "@/components/shop/AuthPanel";
import { changeCustomerPassword, setWhatsAppMarketingConsent, signOutCustomer, updateProfile } from "@/services/api";
import { customerPasswordIssue } from "@/lib/customer-auth";
import { PasswordField } from "@/components/ui/password-field";
import { tierFor } from "@/services/pricing";
import { useDB, useSession, useStoreReady } from "@/services/store";

export const Route = createFileRoute("/account")({
  head: () =>
    seo(
      "Account · Grizzly Pizzeria",
      "Your Grizzly Pizzeria profile, saved details and loyalty.",
      "/account",
    ),
  component: AccountPage,
});

function AccountPage() {
  const db = useDB();
  const s = useSession();
  const ready = useStoreReady();
  if (!ready) return <LoadingScreen />;
  const me = db.customers.find((c) => c.phone === s.phone);
  if (!s.phone || !me) return <SignIn />;
  return (
    <Profile
      name={me.name}
      email={me.email ?? ""}
      phone={me.phone}
      points={me.points}
      visits={me.visits}
      tier={tierFor(me.lifetimePoints, db.loyalty).current?.name ?? "Cub"}
      waMarketingConsent={!!me.waMarketingConsent}
    />
  );
}

function SignIn() {
  return (
    <ShopLayout>
      <PageHead title="Your account" />
      <div className="mx-auto max-w-md px-4 py-10">
        <AuthPanel />
      </div>
    </ShopLayout>
  );
}

function Profile({
  name,
  email,
  phone,
  points,
  visits,
  tier,
  waMarketingConsent,
}: {
  name: string;
  email: string;
  phone: string;
  points: number;
  visits: number;
  tier: string;
  waMarketingConsent: boolean;
}) {
  const [formName, setName] = useState(name);
  const [formEmail, setEmail] = useState(email);
  const [marketing, setMarketing] = useState(waMarketingConsent);
  const [error, setError] = useState("");
  return (
    <ShopLayout>
      <PageHead title="Your account" sub={`Signed in as ${phone}`} />
      <div className="mx-auto grid max-w-3xl gap-6 px-4 py-10 sm:px-6 md:grid-cols-[minmax(0,180px)_minmax(0,1fr)]">
        <BearMark className="mx-auto h-36 w-auto" />
        <div className="space-y-4">
        <form
          className="space-y-3 rounded-3xl bg-card p-5 shadow-warm"
          onSubmit={async (e) => {
            e.preventDefault();
            setError("");
            try {
              await updateProfile({ name: formName, email: formEmail });
              if (marketing !== waMarketingConsent) {
                await setWhatsAppMarketingConsent(marketing, "account");
              }
              toast.success("Details saved");
            } catch (err) {
              setError((err as Error).message);
            }
          }}
        >
          <p className="text-sm font-semibold text-muted-foreground">
            {tier} · {points} points · {visits} visits
          </p>
          <label className="block text-sm font-semibold">
            Name
            <input
              value={formName}
              onChange={(e) => setName(e.target.value)}
              className="mt-1 h-11 w-full rounded-xl border-2 border-input px-3"
            />
          </label>
          <label className="block text-sm font-semibold">
            Email
            <input
              value={formEmail}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 h-11 w-full rounded-xl border-2 border-input px-3"
            />
          </label>
          <label className="block text-sm font-semibold">
            Phone
            <input
              value={phone}
              readOnly
              className="mt-1 h-11 w-full rounded-xl border-2 border-input bg-muted px-3"
            />
          </label>
          <label className="flex items-start gap-2 text-sm font-semibold">
            <input
              type="checkbox"
              className="mt-1"
              checked={marketing}
              onChange={(e) => setMarketing(e.target.checked)}
            />
            <span>
              WhatsApp offers
              <span className="mt-0.5 block font-normal text-muted-foreground">
                Occasional deals on WhatsApp. Order updates still send when that is connected.
              </span>
            </span>
          </label>
          {error && (
            <p className="text-sm font-semibold text-primary" role="alert">
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit">Save details</Button>
            <Button type="button" variant="outline" onClick={signOutCustomer}>
              Sign out
            </Button>
            <Button asChild variant="secondary">
              <Link to="/orders">My orders</Link>
            </Button>
            <Button asChild variant="secondary">
              <Link to="/rewards">Rewards</Link>
            </Button>
          </div>
        </form>
        <PasswordChange />
        </div>
      </div>
    </ShopLayout>
  );
}

function PasswordChange() {
  const [currentPassword, setCurrent] = useState("");
  const [newPassword, setNext] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const issue = newPassword.length > 0 ? customerPasswordIssue(newPassword) : null;
  return (
    <form
      className="space-y-3 rounded-3xl bg-card p-5 shadow-warm"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        try {
          await changeCustomerPassword(currentPassword, newPassword);
          setCurrent("");
          setNext("");
          toast.success("Password updated");
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="font-semibold">Change password</p>
      <PasswordField label="Current password" value={currentPassword} onChange={setCurrent} autoComplete="current-password" />
      <PasswordField label="New password" value={newPassword} onChange={setNext} autoComplete="new-password" />
      {issue && (
        <p className="text-xs font-semibold text-primary" role="alert">
          {issue}
        </p>
      )}
      {error && (
        <p className="text-sm font-semibold text-primary" role="alert">
          {error}
        </p>
      )}
      <Button type="submit" variant="outline" disabled={busy || !currentPassword || !!customerPasswordIssue(newPassword)}>
        Update password
      </Button>
    </form>
  );
}
