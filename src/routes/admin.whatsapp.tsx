import { createFileRoute } from "@tanstack/react-router";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type TextareaHTMLAttributes,
} from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { StoreGate } from "@/components/admin/ui";
import {
  createWhatsAppCampaignDraft,
  dispatchWhatsAppCampaign,
  getWhatsAppMarketingDashboard,
  optOutWhatsAppCustomer,
  previewWhatsAppAudience,
  reconcileWhatsAppOptOuts,
  removeWhatsAppSuppression,
  retryWhatsAppOptOutInteraktSync,
  testWhatsAppMarketing,
} from "@/services/api";
import { formatMarketingCostInr } from "@/services/pricing";
import {
  APPROVED_MARKETING_TEMPLATES,
  MARKETING_EMOJI_PALETTE,
  TEMPLATE_BODY_PARAM_MAX_LEN,
  formatExpiryFromDateInput,
  looksLikePlaceholderOffer,
  previewMarketingBody,
  previewMarketingBodyParts,
  type MarketingTemplateKind,
} from "@/data/wa-marketing-templates";

/** Inputs: no browser :invalid red ring on untouched empties; allow wrap without page overflow. */
const waFieldCls =
  "box-border w-full max-w-full rounded-xl border-2 border-input bg-background px-3 text-sm outline-none focus:border-primary aria-[invalid=true]:border-destructive";
const waInputCls = `${waFieldCls} h-11`;
const waTextareaCls = `${waFieldCls} mt-1 min-h-24 resize-y py-3 leading-relaxed`;

export const Route = createFileRoute("/admin/whatsapp")({
  component: () => (
    <StoreGate>
      <WhatsAppMarketingAdmin />
    </StoreGate>
  ),
});

type Audience = "all_eligible" | "repeat" | "new" | "inactive" | "high_value" | "selected";
type Kind = MarketingTemplateKind;

const PREVIEW_NAME_OPTIONS = ["Sruti", "Asha", "Rahul", "Guest", "Test"] as const;

const AutoTextarea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string }
>(function AutoTextarea({ value, onChange, className, ...rest }, outerRef) {
  const innerRef = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(outerRef, () => innerRef.current as HTMLTextAreaElement);
  useEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.max(96, el.scrollHeight)}px`;
  }, [value]);
  return (
    <textarea
      {...rest}
      ref={innerRef}
      value={value}
      onChange={onChange}
      className={`${waTextareaCls} ${className ?? ""}`}
      aria-invalid={rest["aria-invalid"]}
    />
  );
});

function EmojiPicker({ onPick }: { onPick: (emoji: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen((v) => !v)}>
        Emoji
      </Button>
      {open ? (
        <div className="absolute z-20 mt-1 grid w-56 grid-cols-6 gap-1 rounded-2xl border border-input bg-background p-2 shadow-warm">
          {MARKETING_EMOJI_PALETTE.map((e) => (
            <button
              key={e}
              type="button"
              className="rounded-lg p-1 text-lg hover:bg-secondary"
              onClick={() => {
                onPick(e);
                setOpen(false);
              }}
            >
              {e}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function WhatsAppBubblePreview({
  kind,
  bodyValues,
  ctaLabel,
  ctaUrl,
}: {
  kind: Kind;
  bodyValues: string[];
  ctaLabel: string;
  ctaUrl: string;
}) {
  const parts = useMemo(() => previewMarketingBodyParts(kind, bodyValues), [kind, bodyValues]);
  return (
    <div className="w-full max-w-full overflow-hidden rounded-3xl bg-[#e5ddd5] p-3 sm:p-4 shadow-inner">
      <div className="mx-auto w-full max-w-sm">
        <div className="overflow-hidden rounded-2xl rounded-tl-sm bg-white px-3 py-2.5 text-[15px] leading-relaxed text-[#111b21] shadow-sm">
          <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
            {parts.map((p, i) => (
              <span key={i} className={p.muted ? "text-[#8696a0] italic" : undefined}>
                {p.text}
              </span>
            ))}
          </p>
          <a
            href={ctaUrl}
            target="_blank"
            rel="noreferrer"
            className="mt-3 flex w-full max-w-full items-center justify-center rounded-xl border border-[#d1d7db] bg-[#f0f2f5] px-3 py-2 text-sm font-semibold text-[#027eb5] no-underline"
          >
            {ctaLabel}
          </a>
          <p className="mt-1 break-all text-[10px] text-[#667781]">{ctaUrl.replace(/^https?:\/\//, "")}</p>
        </div>
      </div>
    </div>
  );
}

function WhatsAppMarketingAdmin() {
  const [dash, setDash] = useState<Awaited<ReturnType<typeof getWhatsAppMarketingDashboard>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<Kind>("marketing");
  const [title, setTitle] = useState("");
  const [promotionalOffer, setPromotionalOffer] = useState("");
  const [campaignName, setCampaignName] = useState("");
  const [exclusiveOffer, setExclusiveOffer] = useState("");
  const [offerExpiryDate, setOfferExpiryDate] = useState("");
  const [expiryDateIso, setExpiryDateIso] = useState("");
  const [audience, setAudience] = useState<Audience>("all_eligible");
  const [selectedPhones, setSelectedPhones] = useState("");
  const [eligibleCount, setEligibleCount] = useState(0);
  const [costInr, setCostInr] = useState(0);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [testPhone, setTestPhone] = useState("");
  const [suppressPhone, setSuppressPhone] = useState("");
  const [suppressReason, setSuppressReason] = useState("Customer replied STOP");
  const [reconcileNote, setReconcileNote] = useState("");
  const [previewName, setPreviewName] = useState<string>(PREVIEW_NAME_OPTIONS[0]);
  const [customPreviewName, setCustomPreviewName] = useState("");
  const [expandedCampaignId, setExpandedCampaignId] = useState<string | null>(null);
  const [historyUpdatedAt, setHistoryUpdatedAt] = useState<number | null>(null);

  const promoRef = useRef<HTMLTextAreaElement | null>(null);
  const campaignRef = useRef<HTMLTextAreaElement | null>(null);
  const exclusiveRef = useRef<HTMLTextAreaElement | null>(null);

  const template = APPROVED_MARKETING_TEMPLATES[kind];
  const effectivePreviewName = (customPreviewName.trim() || previewName || "Guest").slice(0, 40);

  const previewValues = useMemo(() => {
    if (kind === "marketing") return [effectivePreviewName, promotionalOffer];
    return [effectivePreviewName, campaignName, exclusiveOffer, offerExpiryDate];
  }, [kind, effectivePreviewName, promotionalOffer, campaignName, exclusiveOffer, offerExpiryDate]);

  const previewBody = useMemo(() => previewMarketingBody(kind, previewValues), [kind, previewValues]);

  const contentReady = useMemo(() => {
    try {
      if (kind === "marketing") {
        if (!promotionalOffer.trim() || looksLikePlaceholderOffer(promotionalOffer)) return false;
        return true;
      }
      if (!campaignName.trim() || !exclusiveOffer.trim() || !offerExpiryDate.trim()) return false;
      if (looksLikePlaceholderOffer(campaignName) || looksLikePlaceholderOffer(exclusiveOffer)) return false;
      return true;
    } catch {
      return false;
    }
  }, [kind, promotionalOffer, campaignName, exclusiveOffer, offerExpiryDate]);

  async function reload() {
    const next = await getWhatsAppMarketingDashboard();
    setDash(next);
    setEligibleCount(next.eligibleCount);
    setCostInr(next.cost.estimatedCostInr);
    setHistoryUpdatedAt(Date.now());
  }

  useEffect(() => {
    void reload().catch((e: Error) => toast.error(e.message));
  }, []);

  const needsLiveHistoryRefresh = useMemo(
    () =>
      Boolean(
        dash?.campaigns.some((c) => {
          const st = String(c.status);
          return st === "dispatching" || st === "dispatched" || st === "sending";
        }),
      ),
    [dash?.campaigns],
  );

  useEffect(() => {
    if (!needsLiveHistoryRefresh) return;
    const id = window.setInterval(() => {
      void reload().catch(() => undefined);
    }, 4000);
    return () => window.clearInterval(id);
  }, [needsLiveHistoryRefresh]);

  useEffect(() => {
    let live = true;
    void previewWhatsAppAudience({
      audience,
      selectedPhones: selectedPhones
        .split(/[,\s]+/)
        .map((p) => p.trim())
        .filter(Boolean),
    })
      .then((r) => {
        if (!live) return;
        setEligibleCount(r.count);
        setCostInr(r.cost.estimatedCostInr);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [audience, selectedPhones]);

  function insertEmoji(target: "promo" | "campaign" | "exclusive", emoji: string) {
    const map = {
      promo: { value: promotionalOffer, set: setPromotionalOffer, ref: promoRef },
      campaign: { value: campaignName, set: setCampaignName, ref: campaignRef },
      exclusive: { value: exclusiveOffer, set: setExclusiveOffer, ref: exclusiveRef },
    } as const;
    const field = map[target];
    const el = field.ref.current;
    if (!el) {
      field.set(field.value + emoji);
      return;
    }
    const start = el.selectionStart ?? field.value.length;
    const end = el.selectionEnd ?? field.value.length;
    const next = field.value.slice(0, start) + emoji + field.value.slice(end);
    field.set(next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + emoji.length;
      el.setSelectionRange(pos, pos);
    });
  }

  async function saveDraft() {
    setBusy(true);
    try {
      const draft = await createWhatsAppCampaignDraft({
        kind,
        title: title || (kind === "marketing" ? promotionalOffer.slice(0, 40) : campaignName.slice(0, 40)),
        audience,
        selectedPhones: selectedPhones
          .split(/[,\s]+/)
          .map((p) => p.trim())
          .filter(Boolean),
        ...(kind === "marketing" ? { promotionalOffer } : { campaignName, exclusiveOffer, offerExpiryDate }),
      });
      setDraftId(draft.id);
      setEligibleCount(draft.recipientCount);
      setCostInr(draft.cost.estimatedCostInr);
      toast.success(`Draft saved · ${draft.recipientCount} recipients`);
      await reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const paramMax = TEMPLATE_BODY_PARAM_MAX_LEN;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-8 overflow-x-hidden px-3 pb-16 sm:px-4">
      <div className="min-w-0">
        <h1 className="font-display text-3xl text-cocoa sm:text-4xl">WhatsApp Marketing</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Compose consented promotional sends with a live WhatsApp-style preview. Dispatch still requires fresh
          opt-out reconciliation and owner confirmation.
        </p>
      </div>

      {dash && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
          <Stat label="Eligible now" value={String(dash.eligibleCount)} />
          <Stat label="Consented" value={String(dash.consentedCount)} />
          <Stat label="Suppressed" value={String(dash.suppressedCount)} />
          <Stat
            label="Send gate"
            value={dash.sendEnabled ? "Armed" : "Disabled"}
            hint={dash.reconcile.fresh ? "Opt-out reconcile fresh" : "Reconcile required"}
          />
          <Stat label="Bulk dispatch" value={dash.bulkEnabled ? "Armed" : "Disabled"} hint="Campaign confirm path" />
          <Stat
            label="Allowlist"
            value={dash.allowAll ? "All eligible" : String(dash.allowlistCount)}
            hint={dash.allowAll ? "consent + not suppressed" : "restricted phones"}
          />
        </div>
      )}

      <section className="min-w-0 rounded-3xl bg-card p-4 shadow-warm sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between">
          <div className="min-w-0">
            <h2 className="font-display text-2xl">Template</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Switching templates keeps your draft fields — only the active template is sent.
            </p>
          </div>
          <div className="flex min-w-0 max-w-full flex-wrap gap-2">
            {(["marketing", "campaign"] as const).map((k) => (
              <Button
                key={k}
                type="button"
                className="max-w-full shrink whitespace-normal break-all"
                variant={kind === k ? "default" : "outline"}
                onClick={() => setKind(k)}
              >
                {APPROVED_MARKETING_TEMPLATES[k].name}
              </Button>
            ))}
          </div>
        </div>
        <p className="mt-3 break-words text-xs text-muted-foreground">
          Language {template.languageCode} · Header {template.header.format} · footer {template.footer.format} ·{" "}
          {template.bodyVariables.length} body vars · button “{template.button.text}” → {template.ctaUrl}
          {template.verification.ownerScreenshotVerified ? (
            <span className="mt-1 block text-emerald-800">
              Body locked from owner-verified Interakt screenshots.
            </span>
          ) : null}
        </p>
      </section>

      <section className="grid min-w-0 gap-5 lg:grid-cols-2 lg:items-start">
        <div className="min-w-0 space-y-4 overflow-hidden rounded-3xl bg-card p-4 shadow-warm sm:p-5 lg:sticky lg:top-4">
          <h2 className="font-display text-2xl">Compose</h2>

          <label className="block min-w-0 text-sm font-semibold">
            Internal title
            <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
              Owner-only label for drafts and history (not sent on WhatsApp).
            </span>
            <input
              className={`${waInputCls} mt-1`}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Friday night fold promo"
            />
          </label>

          <div className="min-w-0 overflow-hidden rounded-2xl border border-dashed border-input bg-background/70 p-3 text-xs text-muted-foreground">
            <p className="font-semibold text-cocoa">Fixed Meta-approved wording</p>
            <p className="mt-1 whitespace-pre-wrap break-words [overflow-wrap:anywhere] opacity-90">
              {template.bodySegments
                .map((s) => (s.type === "fixed" ? s.text : `{{${s.index}}}`))
                .join("")}
            </p>
          </div>

          {kind === "marketing" ? (
            <label className="block min-w-0 text-sm font-semibold">
              Promotional offer {"{{2}}"}
              <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
                {template.bodyVariables[1]?.description} Max {paramMax} chars (Meta body parameter limit).
              </span>
              <AutoTextarea
                ref={promoRef}
                value={promotionalOffer}
                onChange={(e) => setPromotionalOffer(e.target.value.slice(0, paramMax))}
                placeholder={template.bodyVariables[1]?.example}
              />
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <EmojiPicker onPick={(e) => insertEmoji("promo", e)} />
                <span className="text-xs text-muted-foreground">
                  {promotionalOffer.length}/{paramMax}
                </span>
              </div>
            </label>
          ) : (
            <>
              <label className="block min-w-0 text-sm font-semibold">
                Campaign name {"{{2}}"}
                <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
                  {template.bodyVariables[1]?.description}
                </span>
                <AutoTextarea
                  ref={campaignRef}
                  value={campaignName}
                  onChange={(e) => setCampaignName(e.target.value.slice(0, paramMax))}
                  placeholder={template.bodyVariables[1]?.example}
                />
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <EmojiPicker onPick={(e) => insertEmoji("campaign", e)} />
                  <span className="text-xs text-muted-foreground">
                    {campaignName.length}/{paramMax}
                  </span>
                </div>
              </label>
              <label className="block min-w-0 text-sm font-semibold">
                Exclusive offer {"{{3}}"}
                <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
                  {template.bodyVariables[2]?.description}
                </span>
                <AutoTextarea
                  ref={exclusiveRef}
                  value={exclusiveOffer}
                  onChange={(e) => setExclusiveOffer(e.target.value.slice(0, paramMax))}
                  placeholder={template.bodyVariables[2]?.example}
                />
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <EmojiPicker onPick={(e) => insertEmoji("exclusive", e)} />
                  <span className="text-xs text-muted-foreground">
                    {exclusiveOffer.length}/{paramMax}
                  </span>
                </div>
              </label>
              <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                <label className="block min-w-0 text-sm font-semibold">
                  Expiry calendar
                  <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
                    Picks a date into the expiry text field (you can still edit wording).
                  </span>
                  <input
                    type="date"
                    className={`${waInputCls} mt-1`}
                    value={expiryDateIso}
                    onChange={(e) => {
                      const iso = e.target.value;
                      setExpiryDateIso(iso);
                      if (iso) setOfferExpiryDate(formatExpiryFromDateInput(iso));
                    }}
                  />
                </label>
                <label className="block min-w-0 text-sm font-semibold">
                  Expiry text {"{{4}}"}
                  <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
                    Shown after “Available until”.
                  </span>
                  <input
                    className={`${waInputCls} mt-1`}
                    value={offerExpiryDate}
                    onChange={(e) => setOfferExpiryDate(e.target.value.slice(0, paramMax))}
                    placeholder={template.bodyVariables[3]?.example}
                  />
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {offerExpiryDate.length}/{paramMax}
                  </span>
                </label>
              </div>
            </>
          )}

          <div className="min-w-0 overflow-hidden rounded-2xl bg-background p-3">
            <p className="text-sm font-semibold">Preview as customer</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Changes only the preview name — real recipients still use their account names.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {PREVIEW_NAME_OPTIONS.map((n) => (
                <Button
                  key={n}
                  type="button"
                  size="sm"
                  className="max-w-full shrink"
                  variant={previewName === n && !customPreviewName ? "default" : "outline"}
                  onClick={() => {
                    setPreviewName(n);
                    setCustomPreviewName("");
                  }}
                >
                  {n}
                </Button>
              ))}
            </div>
            <input
              className={`${waInputCls} mt-2`}
              value={customPreviewName}
              onChange={(e) => setCustomPreviewName(e.target.value.slice(0, 40))}
              placeholder="Custom preview name"
            />
          </div>
        </div>

        <div className="min-w-0 space-y-4 overflow-hidden rounded-3xl bg-card p-4 shadow-warm sm:p-5 lg:sticky lg:top-4">
          <div className="flex min-w-0 flex-wrap items-end justify-between gap-2">
            <div className="min-w-0">
              <h2 className="font-display text-2xl">WhatsApp preview</h2>
              <p className="mt-1 break-all text-xs text-muted-foreground">Updates as you type · {template.name}</p>
            </div>
            <div className="rounded-2xl bg-background px-3 py-2 text-right text-sm">
              <p>
                <b>{eligibleCount}</b> recipients
              </p>
              <p className="text-xs text-muted-foreground">{formatMarketingCostInr(costInr)} est.</p>
            </div>
          </div>
          <WhatsAppBubblePreview
            kind={kind}
            bodyValues={previewValues}
            ctaLabel={template.button.text}
            ctaUrl={template.ctaUrl}
          />
        </div>
      </section>

      <section className="min-w-0 overflow-hidden rounded-3xl bg-card p-4 shadow-warm sm:p-5">
        <h2 className="font-display text-2xl">Audience</h2>
        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-3 lg:flex lg:flex-wrap">
          {(
            [
              ["all_eligible", "All marketing-eligible"],
              ["repeat", "Repeat customers"],
              ["new", "New customers"],
              ["inactive", "Inactive customers"],
              ["high_value", "High-value customers"],
              ["selected", "Selected customers"],
            ] as const
          ).map(([id, label]) => (
            <Button
              key={id}
              type="button"
              className="h-auto min-h-10 w-full max-w-full whitespace-normal px-3 py-2 text-left lg:w-auto"
              variant={audience === id ? "default" : "outline"}
              onClick={() => setAudience(id)}
            >
              {label}
            </Button>
          ))}
        </div>
        {audience === "selected" && (
          <label className="mt-3 block min-w-0 text-sm font-semibold">
            Phone numbers
            <textarea
              className={`${waTextareaCls} h-24`}
              value={selectedPhones}
              onChange={(e) => setSelectedPhones(e.target.value)}
              placeholder="10-digit numbers, comma or space separated"
            />
          </label>
        )}
        <p className="mt-3 break-words text-sm">
          Eligible recipients: <b>{eligibleCount}</b> · Estimated cost: <b>{formatMarketingCostInr(costInr)}</b>
          <span className="text-muted-foreground">
            {" "}
            (estimated rate {formatMarketingCostInr(dash?.cost.rateInr ?? 0.958)}/msg)
          </span>
        </p>
      </section>

      <section className="flex flex-wrap items-center gap-3">
        <Button type="button" disabled={busy || !contentReady} onClick={() => void saveDraft()}>
          Save draft
        </Button>
        <Button
          type="button"
          variant="default"
          className="bg-primary-deep"
          disabled={!draftId || busy || !contentReady}
          onClick={() => setConfirmOpen(true)}
        >
          Confirm & send
        </Button>
        <span className="text-xs text-muted-foreground">Confirm & send stays separate from Send test below.</span>
      </section>

      <section className="grid gap-5 lg:grid-cols-2">
        <div className="rounded-3xl border-2 border-dashed border-primary/30 bg-card p-5 shadow-warm">
          <h2 className="font-display text-2xl">Send test</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Single-number test path. Still requires consent, suppression clear, and fresh reconcile.
          </p>
          <label className="mt-3 block text-sm font-semibold">
            Test phone
            <input
              className={`${waInputCls} mt-1`}
              value={testPhone}
              onChange={(e) => setTestPhone(e.target.value.replace(/\D/g, "").slice(0, 10))}
            />
          </label>
          <Button
            className="mt-3"
            type="button"
            variant="outline"
            disabled={busy || testPhone.length !== 10 || !contentReady}
            onClick={async () => {
              setBusy(true);
              try {
                const result = await testWhatsAppMarketing({
                  phone: testPhone,
                  kind,
                  ...(kind === "marketing"
                    ? { promotionalOffer }
                    : { campaignName, exclusiveOffer, offerExpiryDate }),
                });
                if (!result.ok) toast.message(result.reason);
                else toast.success("Test queued");
              } catch (e) {
                toast.error((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            Send test
          </Button>
        </div>

        <div className="rounded-3xl bg-card p-5 shadow-warm">
          <h2 className="font-display text-2xl">Opt Out Customer</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            After Interakt STOP / inbox review: revoke consent, suppress, cancel queued promos, sync
            whatsapp_opted_in=false. Order confirmations stay unaffected.
          </p>
          <label className="mt-3 block text-sm font-semibold">
            Customer phone
            <input
              className={`${waInputCls} mt-1`}
              value={suppressPhone}
              onChange={(e) => setSuppressPhone(e.target.value.replace(/\D/g, "").slice(0, 10))}
            />
          </label>
          <label className="mt-2 block text-sm font-semibold">
            Reason
            <input
              className={`${waInputCls} mt-1`}
              value={suppressReason}
              onChange={(e) => setSuppressReason(e.target.value)}
            />
          </label>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={busy || suppressPhone.length !== 10}
              onClick={async () => {
                setBusy(true);
                try {
                  const result = await optOutWhatsAppCustomer(suppressPhone, suppressReason);
                  setSuppressPhone("");
                  toast.success(
                    `Opted out · cancelled ${result.cancelledPending} pending promo${result.cancelledPending === 1 ? "" : "s"}`,
                  );
                  if (result.interakt.syncStatus === "failed") {
                    toast.error(result.interakt.reason || "Interakt opt-out sync failed — use Retry in the list");
                  } else if (result.interakt.syncStatus === "skipped") {
                    toast.message(result.interakt.reason || "Interakt sync skipped");
                  }
                  await reload();
                } catch (e) {
                  toast.error((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              Opt Out Customer
            </Button>
          </div>
          <label className="mt-4 block text-sm font-semibold">
            Inbox reconciliation note
            <textarea
              className={`${waTextareaCls} h-20`}
              value={reconcileNote}
              onChange={(e) => setReconcileNote(e.target.value)}
              placeholder="Reviewed Interakt inbox STOP replies through today…"
            />
          </label>
          <Button
            className="mt-2"
            type="button"
            variant="outline"
            disabled={busy || reconcileNote.trim().length < 8}
            onClick={async () => {
              setBusy(true);
              try {
                await reconcileWhatsAppOptOuts(reconcileNote.trim());
                toast.success("Opt-out reconciliation recorded");
                setReconcileNote("");
                await reload();
              } catch (e) {
                toast.error((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            Mark opt-outs reconciled
          </Button>
          {dash?.reconcile.at ? (
            <p className="mt-2 text-xs text-muted-foreground">
              Last reconcile: {new Date(dash.reconcile.at).toLocaleString()} by {dash.reconcile.by || "—"}{" "}
              ({dash.reconcile.fresh ? "fresh" : "stale — campaigns paused"})
            </p>
          ) : (
            <p className="mt-2 text-xs text-muted-foreground">No reconciliation recorded yet — campaigns stay paused.</p>
          )}
        </div>
      </section>

      <section className="min-w-0 overflow-hidden rounded-3xl bg-card p-4 shadow-warm sm:p-5">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="font-display text-2xl">Campaign history</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Delivery stats sync from outbox and webhooks (no resends).
              {historyUpdatedAt ? ` · Last updated ${new Date(historyUpdatedAt).toLocaleString("en-IN")}` : ""}
              {needsLiveHistoryRefresh ? " · Auto-refreshing while dispatch settles" : ""}
            </p>
          </div>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void reload()}>
            Refresh
          </Button>
        </div>
        {!dash?.campaigns.length ? (
          <p className="mt-3 text-sm text-muted-foreground">No campaigns yet.</p>
        ) : (
          <ul className="mt-3 space-y-3">
            {dash.campaigns.map((c) => {
              const expanded = expandedCampaignId === c.id;
              const st = c.stats as {
                total: number;
                accepted: number;
                delivered: number;
                read: number;
                failed: number;
                queued: number;
                skipped: number;
                sent: number;
                successPct: number;
              };
              return (
                <li key={c.id} className="rounded-2xl border border-input px-4 py-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <b className="min-w-0 break-words">{c.title}</b>
                    <span className="rounded-full bg-background px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-cocoa">
                      {"statusLabel" in c && c.statusLabel ? String(c.statusLabel) : c.status}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {c.kind} · {c.audience} · est. {formatMarketingCostInr(c.estimatedCostInr)}
                    {c.dispatchedAt ? ` · dispatched ${new Date(c.dispatchedAt).toLocaleString("en-IN")}` : ""}
                  </p>
                  <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs sm:grid-cols-4">
                    <span>Total <b>{st.total ?? c.recipientCount}</b></span>
                    <span>Accepted <b>{st.accepted ?? 0}</b></span>
                    <span>Delivered <b>{st.delivered}</b></span>
                    <span>Read <b>{st.read}</b></span>
                    <span>Failed <b>{st.failed}</b></span>
                    <span>Queued <b>{st.queued}</b></span>
                    <span>Skipped <b>{st.skipped}</b></span>
                    <span>Success <b>{st.successPct ?? 0}%</b></span>
                  </div>
                  <button
                    type="button"
                    className="mt-2 text-xs font-semibold text-primary underline-offset-2 hover:underline"
                    onClick={() => setExpandedCampaignId(expanded ? null : c.id)}
                  >
                    {expanded ? "Hide recipient report" : "Show recipient report"}
                  </button>
                  {expanded ? (
                    <div className="mt-2 overflow-x-auto">
                      <table className="w-full min-w-[28rem] text-left text-xs">
                        <thead>
                          <tr className="border-b border-input text-muted-foreground">
                            <th className="py-1 pr-2 font-medium">Phone</th>
                            <th className="py-1 pr-2 font-medium">Status</th>
                            <th className="py-1 pr-2 font-medium">Failure</th>
                          </tr>
                        </thead>
                        <tbody>
                          {("recipients" in c && Array.isArray(c.recipients) ? c.recipients : []).map(
                            (r: {
                              phoneMasked: string;
                              status: string;
                              failureCode?: string | null;
                              failureReason?: string | null;
                            }) => (
                              <tr key={r.phoneMasked + r.status} className="border-b border-input/60 align-top">
                                <td className="py-1.5 pr-2 font-mono">{r.phoneMasked}</td>
                                <td className="py-1.5 pr-2 capitalize">{r.status}</td>
                                <td className="py-1.5 pr-2 text-muted-foreground break-words">
                                  {r.failureCode || r.failureReason
                                    ? [r.failureCode, r.failureReason].filter(Boolean).join(" — ")
                                    : "—"}
                                </td>
                              </tr>
                            ),
                          )}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="rounded-3xl bg-card p-5 shadow-warm">
        <h2 className="font-display text-2xl">Suppression list</h2>
        {!dash?.suppressions.length ? (
          <p className="mt-3 text-sm text-muted-foreground">Empty.</p>
        ) : (
          <ul className="mt-3 space-y-2">
            {dash.suppressions.map((row) => (
              <li
                key={row.phone}
                className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-background px-3 py-2 text-sm"
              >
                <span>
                  ***{row.phone.slice(-4)} · {row.reason}
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    Interakt sync: {row.interaktSyncStatus}
                    {row.interaktSyncError ? ` · ${row.interaktSyncError}` : ""}
                  </span>
                </span>
                <div className="flex flex-wrap gap-2">
                  {(row.interaktSyncStatus === "failed" || row.interaktSyncStatus === "skipped") && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          const result = await retryWhatsAppOptOutInteraktSync(row.phone);
                          if (result.interakt.accepted) toast.success("Interakt opt-out synced");
                          else toast.error(result.interakt.reason || "Retry failed");
                          await reload();
                        } catch (e) {
                          toast.error((e as Error).message);
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Retry sync
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={async () => {
                      const result = await removeWhatsAppSuppression(row.phone);
                      if (result.marketingConsent) {
                        toast.success("Suppression removed. Existing consent unchanged.");
                      } else {
                        toast.message(
                          "Suppression removed. Marketing consent stays off until the customer opts in again.",
                        );
                      }
                      await reload();
                    }}
                  >
                    Remove
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {confirmOpen && draftId && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-cocoa/50 p-4 sm:items-center">
          <div
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-3xl bg-background p-5 shadow-warm"
            role="dialog"
            aria-label="Confirm campaign"
          >
            <h3 className="font-display text-2xl">Confirm campaign</h3>
            <p className="mt-2 text-sm text-muted-foreground">
              Final check before queueing. Fresh opt-out reconcile, consent, and suppression checks still apply per
              recipient.
            </p>
            <div className="mt-4">
              <WhatsAppBubblePreview
                kind={kind}
                bodyValues={previewValues}
                ctaLabel={template.button.text}
                ctaUrl={template.ctaUrl}
              />
            </div>
            <p className="mt-4 text-sm">
              Draft <b>{draftId}</b>
            </p>
            <p className="text-sm">
              Audience: <b>{eligibleCount}</b> recipients · Estimated cost:{" "}
              <b>{formatMarketingCostInr(costInr)}</b>
            </p>
            <p className="mt-1 text-xs text-muted-foreground whitespace-pre-wrap">{previewBody}</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button type="button" variant="outline" onClick={() => setConfirmOpen(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                className="bg-primary-deep"
                disabled={busy || !contentReady}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const result = await dispatchWhatsAppCampaign(draftId, draftId);
                    if (!result.ok) toast.message(result.reason);
                    else toast.success(`Dispatched ${result.enqueued} messages`);
                    setConfirmOpen(false);
                    await reload();
                  } catch (e) {
                    toast.error((e as Error).message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Confirm send
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-3xl bg-card p-4 shadow-warm">
      <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="mt-1 font-display text-3xl">{value}</p>
      {hint ? <p className="mt-1 text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
