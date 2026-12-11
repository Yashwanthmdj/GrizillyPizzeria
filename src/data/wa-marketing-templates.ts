/**
 * Central approved Interakt marketing template contracts.
 * Used for owner preview, bodyValues mapping, and send-time template names.
 *
 * Owner-verified from Interakt dashboard screenshots (2026-12-10).
 * Do not invent *bold* markers — screenshots showed plain text + emoji only.
 */
export type MarketingTemplateKind = "marketing" | "campaign";

export type ApprovedMarketingTemplate = {
  kind: MarketingTemplateKind;
  name: string;
  languageCode: string;
  category: "MARKETING";
  header: { format: "NONE" };
  footer: { format: "NONE" };
  bodyVariables: {
    index: number;
    label: string;
    key: string;
    description: string;
    example: string;
    /** Soft UI / sanitize ceiling — see TEMPLATE_BODY_PARAM_MAX_LEN. */
    maxLen: number;
    editable: boolean;
    previewPlaceholder: string;
  }[];
  /** Exact owner-verified body with {{n}} placeholders. */
  bodyText: string;
  bodySegments: Array<{ type: "fixed"; text: string } | { type: "var"; index: number }>;
  button: { text: string; url: string; type: "URL"; dynamicUrl: false };
  ctaUrl: string;
  verification: {
    ownerScreenshotVerified: boolean;
    notes: string[];
  };
};

export const SITE_URL = "https://thegrizzlypizzeria.com";

/**
 * Meta WhatsApp Cloud API documents that each template body parameter's text
 * may be up to 1024 characters. Local 80-char caps were arbitrary and are removed.
 * @see https://developers.facebook.com/docs/whatsapp/cloud-api/reference/messages#template-object
 */
export const TEMPLATE_BODY_PARAM_MAX_LEN = 1024;

/** Customer-name slots stay shorter for personalization UX (still within Meta param max). */
export const TEMPLATE_CUSTOMER_NAME_MAX_LEN = 60;

const STOP_LINE = "T&C apply. Reply STOP to opt out.";

export const APPROVED_MARKETING_TEMPLATES: Record<MarketingTemplateKind, ApprovedMarketingTemplate> = {
  marketing: {
    kind: "marketing",
    name: "grizzly_marketing",
    languageCode: "en",
    category: "MARKETING",
    header: { format: "NONE" },
    footer: { format: "NONE" },
    bodyVariables: [
      {
        index: 1,
        label: "Customer name",
        key: "customerName",
        description: "Filled automatically per recipient from their account name.",
        example: "Sruti",
        maxLen: TEMPLATE_CUSTOMER_NAME_MAX_LEN,
        editable: false,
        previewPlaceholder: "Customer name",
      },
      {
        index: 2,
        label: "Promotional offer",
        key: "promotionalOffer",
        description: "Editable promo line after “Today's Special:”.",
        example: "Flat 20% off tonight on all folds",
        maxLen: TEMPLATE_BODY_PARAM_MAX_LEN,
        editable: true,
        previewPlaceholder: "your promotional offer",
      },
    ],
    bodyText: [
      "Hey {{1}}! 🐻🍕",
      "Craving something delicious? We've got something special for you at Grizzly Pizzeria!",
      "🔥 Today's Special: {{2}}",
      "Freshly baked, loaded with flavour and made with love. Your favourite pizzas are just a tap away!",
      "Order now and satisfy your cravings.",
      STOP_LINE,
    ].join("\n"),
    bodySegments: [
      { type: "fixed", text: "Hey " },
      { type: "var", index: 1 },
      {
        type: "fixed",
        text: "! 🐻🍕\nCraving something delicious? We've got something special for you at Grizzly Pizzeria!\n🔥 Today's Special: ",
      },
      { type: "var", index: 2 },
      {
        type: "fixed",
        text: "\nFreshly baked, loaded with flavour and made with love. Your favourite pizzas are just a tap away!\nOrder now and satisfy your cravings.\n" +
          STOP_LINE,
      },
    ],
    button: { text: "Order Now", url: SITE_URL, type: "URL", dynamicUrl: false },
    ctaUrl: SITE_URL,
    verification: {
      ownerScreenshotVerified: true,
      notes: ["Full body locked from owner Interakt screenshot (2026-12-10)."],
    },
  },
  campaign: {
    kind: "campaign",
    name: "grizzly_campaign",
    languageCode: "en",
    category: "MARKETING",
    header: { format: "NONE" },
    footer: { format: "NONE" },
    bodyVariables: [
      {
        index: 1,
        label: "Customer name",
        key: "customerName",
        description: "Filled automatically per recipient from their account name.",
        example: "Sruti",
        maxLen: TEMPLATE_CUSTOMER_NAME_MAX_LEN,
        editable: false,
        previewPlaceholder: "Customer name",
      },
      {
        index: 2,
        label: "Campaign name",
        key: "campaignName",
        description: "Shown after the fixed 🎉 — do not include another celebration emoji.",
        example: "Weekend Bear Bundle",
        maxLen: TEMPLATE_BODY_PARAM_MAX_LEN,
        editable: true,
        previewPlaceholder: "campaign name",
      },
      {
        index: 3,
        label: "Exclusive offer",
        key: "exclusiveOffer",
        description: "The exclusive deal after “Enjoy our exclusive offer:”.",
        example: "Buy 1 get 1 on selected folds",
        maxLen: TEMPLATE_BODY_PARAM_MAX_LEN,
        editable: true,
        previewPlaceholder: "exclusive offer",
      },
      {
        index: 4,
        label: "Expiry date",
        key: "offerExpiryDate",
        description: "Shown after “Available until”.",
        example: "Sunday 11:59 PM",
        maxLen: TEMPLATE_BODY_PARAM_MAX_LEN,
        editable: true,
        previewPlaceholder: "expiry date",
      },
    ],
    bodyText: [
      "Hey {{1}}! ❤️",
      "Something exciting is happening at Grizzly Pizzeria! 🐻",
      "🎉 {{2}}",
      "Enjoy our exclusive offer: {{3}}",
      "Available until {{4}}.",
      "Good food, great vibes and unforgettable moments await you!",
      "Don't miss out. Order now! 🍕",
      STOP_LINE,
    ].join("\n"),
    bodySegments: [
      { type: "fixed", text: "Hey " },
      { type: "var", index: 1 },
      { type: "fixed", text: "! ❤️\nSomething exciting is happening at Grizzly Pizzeria! 🐻\n🎉 " },
      { type: "var", index: 2 },
      { type: "fixed", text: "\nEnjoy our exclusive offer: " },
      { type: "var", index: 3 },
      { type: "fixed", text: "\nAvailable until " },
      { type: "var", index: 4 },
      {
        type: "fixed",
        text:
          ".\nGood food, great vibes and unforgettable moments await you!\nDon't miss out. Order now! 🍕\n" + STOP_LINE,
      },
    ],
    button: { text: "Order Now", url: SITE_URL, type: "URL", dynamicUrl: false },
    ctaUrl: SITE_URL,
    verification: {
      ownerScreenshotVerified: true,
      notes: ["Full body locked from owner Interakt screenshot (2026-12-10)."],
    },
  },
};

const PLACEHOLDER_PATTERNS = [
  /^example\b/i,
  /^placeholder\b/i,
  /^lorem\b/i,
  /^test offer\b/i,
  /^sample\b/i,
  /^todo\b/i,
  /^xxx+$/i,
  /^asdf+$/i,
];

export function sanitizeTemplateVar(raw: string, maxLen = TEMPLATE_BODY_PARAM_MAX_LEN): string {
  return raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/ {3,}/g, "  ")
    .trim()
    .slice(0, maxLen);
}

export function looksLikePlaceholderOffer(raw: string): boolean {
  const t = raw.trim();
  if (!t) return true;
  return PLACEHOLDER_PATTERNS.some((re) => re.test(t));
}

export function buildMarketingBodyValues(input: {
  kind: MarketingTemplateKind;
  customerName: string;
  promotionalOffer?: string | undefined;
  campaignName?: string | undefined;
  exclusiveOffer?: string | undefined;
  offerExpiryDate?: string | undefined;
}): string[] {
  const name =
    sanitizeTemplateVar(input.customerName || "Guest", TEMPLATE_CUSTOMER_NAME_MAX_LEN) || "Guest";
  if (input.kind === "marketing") {
    const offer = sanitizeTemplateVar(input.promotionalOffer || "", TEMPLATE_BODY_PARAM_MAX_LEN);
    if (!offer) throw new Error("Enter the promotional offer text.");
    if (looksLikePlaceholderOffer(offer)) {
      throw new Error("Replace the example promotional offer with real campaign copy.");
    }
    return [name, offer];
  }
  const campaignName = sanitizeTemplateVar(input.campaignName || "", TEMPLATE_BODY_PARAM_MAX_LEN);
  const exclusive = sanitizeTemplateVar(input.exclusiveOffer || "", TEMPLATE_BODY_PARAM_MAX_LEN);
  const expiry = sanitizeTemplateVar(input.offerExpiryDate || "", TEMPLATE_BODY_PARAM_MAX_LEN);
  if (!campaignName) throw new Error("Enter the campaign name.");
  if (!exclusive) throw new Error("Enter the exclusive offer.");
  if (!expiry) throw new Error("Enter the offer expiry date.");
  if (looksLikePlaceholderOffer(campaignName) || looksLikePlaceholderOffer(exclusive)) {
    throw new Error("Replace example campaign fields with real copy before sending.");
  }
  return [name, campaignName, exclusive, expiry];
}

/** Fill approved body placeholders; empty slots use friendly labels (not raw {{n}}). */
export function previewMarketingBody(kind: MarketingTemplateKind, bodyValues: string[]): string {
  const template = APPROVED_MARKETING_TEMPLATES[kind];
  return template.bodyText.replace(/\{\{(\d+)\}\}/g, (_, n: string) => {
    const idx = Number(n) - 1;
    const v = bodyValues[idx];
    if (v && v.trim()) return v;
    const label = template.bodyVariables.find((x) => x.index === Number(n))?.previewPlaceholder;
    return label ? `[${label}]` : `[field ${n}]`;
  });
}

/**
 * Preview parts for React. No bold parsing — owner screenshots did not show *bold* markers.
 */
export function previewMarketingBodyParts(
  kind: MarketingTemplateKind,
  bodyValues: string[],
): Array<{ text: string; muted?: boolean }> {
  const template = APPROVED_MARKETING_TEMPLATES[kind];
  const raw = template.bodyText;
  const parts: Array<{ text: string; muted?: boolean }> = [];
  const re = /\{\{(\d+)\}\}/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    if (m.index > last) parts.push({ text: raw.slice(last, m.index) });
    const idx = Number(m[1]) - 1;
    const v = bodyValues[idx];
    if (v && v.trim()) {
      parts.push({ text: v });
    } else {
      const label = template.bodyVariables.find((x) => x.index === idx + 1)?.previewPlaceholder;
      parts.push({ text: label ? `[${label}]` : `[field ${m[1]}]`, muted: true });
    }
    last = m.index + m[0].length;
  }
  if (last < raw.length) parts.push({ text: raw.slice(last) });
  return parts.length ? parts : [{ text: raw }];
}

export const MARKETING_EMOJI_PALETTE = [
  "❤️",
  "🍕",
  "🔥",
  "✨",
  "🎉",
  "🐻",
  "😋",
  "⭐",
  "💥",
  "🥳",
  "🧀",
  "🍟",
] as const;

export function formatExpiryFromDateInput(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate;
  const d = new Date(`${isoDate}T12:00:00`);
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}
