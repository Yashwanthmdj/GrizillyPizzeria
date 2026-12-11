import { compactLineImage } from "@/lib/menu-images";
import type {
  CartLine,
  Coupon,
  LoyaltyRule,
  MenuItem,
  RewardStep,
  ShopSettings,
  SizeKey,
} from "./types";

export const TAX_RATE = 0.05;

/** What the customer pays for one birthday duo, GST included. */
export const BIRTHDAY_DUO_PAYABLE = 549;

const CHEESE_PERI_FRIES = /cheese peri peri fries/i;

function isPizzaLine(line: CartLine, menu?: MenuItem[]) {
  const item = menu?.find((entry) => entry.id === line.itemId);
  if (item) return item.category === "Pizzas";
  return false;
}

function isBirthdayFries(line: CartLine, menu?: MenuItem[]) {
  const item = menu?.find((entry) => entry.id === line.itemId);
  return CHEESE_PERI_FRIES.test(item?.name ?? line.name);
}

function expandUnits(lines: CartLine[], match: (line: CartLine) => boolean) {
  const units: number[] = [];
  for (const line of lines) {
    if (!match(line)) continue;
    const qty = Math.max(0, Math.round(line.qty));
    for (let i = 0; i < qty; i++) units.push(line.unitPrice);
  }
  return units.sort((a, b) => b - a);
}

/** Food amount that becomes `payable` after GST is rounded on. */
export function foodForPayable(payable: number, taxRate: number) {
  if (taxRate <= 0) return payable;
  for (let food = payable; food >= 0; food--) {
    if (food + Math.round(food * taxRate) === payable) return food;
  }
  return payable;
}

/** Any 2 pizzas plus one Cheese Peri Peri Fries become one Rs 549 duo. */
export function birthdayDuoDiscount(lines: CartLine[], menu: MenuItem[] | undefined, taxRate: number) {
  if (!menu?.length) return 0;
  const pizzas = expandUnits(lines, (line) => isPizzaLine(line, menu));
  const fries = expandUnits(lines, (line) => isBirthdayFries(line, menu));
  const combos = Math.min(Math.floor(pizzas.length / 2), fries.length);
  if (combos < 1) return 0;
  const target = foodForPayable(BIRTHDAY_DUO_PAYABLE, taxRate) * combos;
  let gross = 0;
  for (let i = 0; i < combos; i++) {
    gross += (pizzas[i * 2] ?? 0) + (pizzas[i * 2 + 1] ?? 0) + (fries[i] ?? 0);
  }
  return Math.max(0, gross - target);
}

export function birthdayDuoHint(lines: CartLine[], menu?: MenuItem[]) {
  if (!menu?.length || birthdayDuoDiscount(lines, menu, TAX_RATE) > 0) return null;
  const pizzas = expandUnits(lines, (line) => isPizzaLine(line, menu)).length;
  const fries = expandUnits(lines, (line) => isBirthdayFries(line, menu)).length;
  if (pizzas === 0 && fries === 0) return null;
  if (pizzas >= 2) return "Add Cheese Peri Peri Fries and this becomes the Rs 549 birthday duo.";
  if (fries >= 1 && pizzas === 1) return "Add one more pizza for the Rs 549 birthday duo.";
  if (fries >= 1) return "Add any 2 pizzas with these fries for the Rs 549 birthday duo.";
  return "Add one more pizza and Cheese Peri Peri Fries for the Rs 549 birthday duo.";
}

export function itemPrice(item: MenuItem, outletId: string | null) {
  return (outletId && item.priceOverride[outletId]) || item.price;
}

export function unitPrice(
  item: MenuItem,
  outletId: string | null,
  size: SizeKey | undefined,
  toppings: string[],
) {
  const base = itemPrice(item, outletId);
  const sizeExtra = item.sizes?.find((s) => s.key === size)?.extra ?? 0;
  const tops = (item.toppings ?? [])
    .filter((t) => toppings.includes(t.name))
    .reduce((s, t) => s + t.price, 0);
  return base + sizeExtra + tops;
}

/** Server-side prices. Client unit prices are ignored. */
export function repriceLines(lines: CartLine[], menu: MenuItem[], outletId: string): CartLine[] {
  if (!lines.length) throw new Error("Your box is empty.");
  return lines.map((line) => {
    const item = menu.find((entry) => entry.id === line.itemId);
    if (!item) throw new Error("An item in your box is no longer on the menu.");
    if (item.availability[outletId] === false) {
      throw new Error(`${item.name} isn't available at this outlet.`);
    }
    const qty = Math.round(Number(line.qty));
    if (!Number.isInteger(qty) || qty < 1 || qty > 20) throw new Error("Check the quantity on your order.");
    const known = new Set((item.toppings ?? []).map((topping) => topping.name));
    const toppings = (line.toppings ?? []).filter((name) => known.has(name));
    const size = line.size && item.sizes?.some((option) => option.key === line.size) ? line.size : undefined;
    const { size: _ignored, ...rest } = line;
    return {
      ...rest,
      name: item.name,
      // Never copy data-URL / huge blobs onto cart or order lines.
      image: compactLineImage(item.image),
      veg: true,
      ...(size ? { size } : {}),
      toppings,
      unitPrice: unitPrice(item, outletId, size, toppings),
      qty,
      prepMinutes: line.prepMinutes || item.prepMinutes,
    };
  });
}

export function cartSubtotal(lines: CartLine[]) {
  return lines.reduce((s, l) => s + l.unitPrice * l.qty, 0);
}

export function rewardDiscount(step: RewardStep | null | undefined, subtotal: number) {
  if (!step) return 0;
  return Math.min(step.value, subtotal);
}

export function pointsFor(amount: number, rule: LoyaltyRule) {
  return Math.floor(Math.max(0, amount) / 100) * rule.pointsPerHundred;
}

export type CouponCheck = { ok: true } | { ok: false; reason: string };

export function validateCoupon(coupon: Coupon, subtotal: number, now: number): CouponCheck {
  if (!coupon.active) return { ok: false, reason: "This coupon is turned off." };
  if (now < coupon.validFrom) return { ok: false, reason: "This coupon is not active yet." };
  if (now > coupon.validUntil) return { ok: false, reason: "This coupon has expired." };
  if (coupon.used >= coupon.usageLimit)
    return { ok: false, reason: "This coupon has reached its usage limit." };
  if (subtotal < coupon.minOrder) {
    const more = Math.ceil(coupon.minOrder - subtotal);
    return {
      ok: false,
      reason: `Add Rs ${more.toLocaleString("en-IN")} more to use ${coupon.code}.`,
    };
  }
  if (coupon.type === "percent" && (coupon.value <= 0 || coupon.value > 90)) {
    return { ok: false, reason: "This coupon is misconfigured." };
  }
  if (coupon.type === "flat" && coupon.value <= 0)
    return { ok: false, reason: "This coupon is misconfigured." };
  return { ok: true };
}

export function couponAmount(
  coupon: { type: Coupon["type"]; value: number } | null | undefined,
  afterReward: number,
) {
  if (!coupon || afterReward <= 0) return 0;
  const raw =
    coupon.type === "percent" ? Math.round((afterReward * coupon.value) / 100) : coupon.value;
  return Math.min(Math.max(0, raw), afterReward);
}

export interface BillOptions {
  taxRate?: number;
  packagingFee?: number;
  coupon?: { type: Coupon["type"]; value: number } | null;
  menu?: MenuItem[];
}

export interface Bill {
  subtotal: number;
  discount: number;
  rewardDiscount: number;
  couponDiscount: number;
  birthdayDiscount: number;
  packaging: number;
  tax: number;
  total: number;
  pointsUsed: number;
  pointsEarned: number;
}

export function billOptions(
  settings: ShopSettings,
  coupon: Coupon | null,
  menu?: MenuItem[],
): BillOptions {
  return {
    taxRate: (settings.taxPercent || TAX_RATE * 100) / 100,
    packagingFee: 0,
    coupon: coupon ? { type: coupon.type, value: coupon.value } : null,
    ...(menu ? { menu } : {}),
  };
}

export function computeBill(
  lines: CartLine[],
  rule: LoyaltyRule,
  step: RewardStep | null,
  options?: BillOptions,
): Bill {
  const subtotal = cartSubtotal(lines);
  const taxRate = options?.taxRate ?? TAX_RATE;
  const reward = rewardDiscount(step, subtotal);
  const afterReward = Math.max(0, subtotal - reward);
  const couponOff = couponAmount(options?.coupon, afterReward);
  const birthday = birthdayDuoDiscount(lines, options?.menu, taxRate);
  const discount = reward + couponOff + birthday;
  const taxable = Math.max(0, subtotal - discount);
  const tax = Math.round(taxable * taxRate);
  const packaging = 0;
  const total = taxable + tax + packaging;
  return {
    subtotal,
    discount,
    rewardDiscount: reward,
    couponDiscount: couponOff,
    birthdayDiscount: birthday,
    packaging,
    tax,
    total,
    pointsUsed: step?.points ?? 0,
    pointsEarned: pointsFor(taxable, rule),
  };
}

export function tierFor(lifetime: number, rule: LoyaltyRule) {
  const tiers = [...rule.tiers].sort((a, b) => a.min - b.min);
  let idx = 0;
  tiers.forEach((t, i) => {
    if (lifetime >= t.min) idx = i;
  });
  return { current: tiers[idx] ?? { name: "Cub", min: 0 }, next: tiers[idx + 1] ?? null };
}

export const inr = (n: number) => `Rs ${Math.round(n).toLocaleString("en-IN")}`;

/**
 * Marketing cost display. Internal math stays millirupee-precise; UI uses ₹ and
 * trims trailing zeros (₹14.37, ₹0.958).
 */
export const formatMarketingCostInr = (n: number) => {
  if (!Number.isFinite(n)) return "₹0";
  const rounded = Math.round(n * 1000) / 1000;
  const fixed = rounded.toFixed(3).replace(/\.?0+$/, "");
  return `₹${fixed}`;
};
