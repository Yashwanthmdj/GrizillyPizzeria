import { describe, expect, it } from "vitest";
import { computeBill, validateCoupon } from "./pricing";
import type { CartLine, Coupon, LoyaltyRule, MenuItem } from "./types";

const rule: LoyaltyRule = {
  pointsPerHundred: 10,
  steps: [{ id: "r1", points: 100, label: "Rs 50 off", type: "discount", value: 50 }],
  tiers: [{ name: "Cub", min: 0 }],
};
const step = rule.steps[0]!;
const lines: CartLine[] = [
  {
    key: "a",
    lineId: "ln_a",
    itemId: "m1",
    name: "Pie",
    image: "",
    veg: true,
    toppings: [],
    unitPrice: 1000,
    qty: 1,
    prepMinutes: 16,
    lineStatus: "queued",
  },
];
const coupon: Coupon = {
  id: "c",
  code: "SLICE10",
  type: "percent",
  value: 10,
  minOrder: 299,
  validFrom: 0,
  validUntil: 9e15,
  usageLimit: 5,
  used: 0,
  active: true,
};

describe("pricing", () => {
  it("stacks a loyalty reward, a percent coupon and 5% GST, with no packaging", () => {
    const bill = computeBill(lines, rule, step, {
      taxRate: 0.05,
      packagingFee: 20,
      coupon: { type: "percent", value: 10 },
    });
    expect(bill.subtotal).toBe(1000);
    expect(bill.rewardDiscount).toBe(50);
    expect(bill.couponDiscount).toBe(95);
    expect(bill.discount).toBe(145);
    expect(bill.tax).toBe(43);
    expect(bill.packaging).toBe(0);
    expect(bill.total).toBe(898);
    expect(bill.pointsUsed).toBe(100);
    expect(bill.pointsEarned).toBe(80);
  });

  it("bills any two pizzas and Cheese Peri Peri Fries at Rs 549 including GST", () => {
    const menu = [
      dish("p1", "Margherita", "Pizzas", 259),
      dish("p6", "Farmhouse", "Pizzas", 299),
      dish("f3", "Cheese Peri Peri Fries", "Fries", 99),
      dish("f5", "Peri Peri Fries", "Fries", 89),
    ];
    const duo = computeBill(
      [line("p1", "Margherita", 259), line("p6", "Farmhouse", 299), line("f3", "Cheese Peri Peri Fries", 99)],
      rule,
      null,
      { taxRate: 0.05, menu },
    );
    expect(duo.total).toBe(549);
    expect(duo.birthdayDiscount).toBeGreaterThan(0);

    const doubled = computeBill(
      [
        line("p1", "Margherita", 259, 2),
        line("p6", "Farmhouse", 299, 2),
        line("f3", "Cheese Peri Peri Fries", 99, 2),
      ],
      rule,
      null,
      { taxRate: 0.05, menu },
    );
    expect(doubled.total).toBe(1098);

    const extra = computeBill(
      [
        line("p1", "Margherita", 259, 3),
        line("f3", "Cheese Peri Peri Fries", 99),
      ],
      rule,
      null,
      { taxRate: 0.05, menu },
    );
    expect(extra.total).toBe(821);

    const plain = computeBill(
      [line("p1", "Margherita", 259, 2), line("f5", "Peri Peri Fries", 89)],
      rule,
      null,
      { taxRate: 0.05, menu },
    );
    expect(plain.birthdayDiscount).toBe(0);
    expect(plain.total).toBe(Math.round((259 * 2 + 89) * 1.05));

    const noMenu = computeBill(
      [line("p1", "Margherita", 259, 2), line("f3", "Cheese Peri Peri Fries", 99)],
      rule,
      null,
      { taxRate: 0.05 },
    );
    expect(noMenu.birthdayDiscount).toBe(0);
  });

  it("rejects coupons that fail the rules", () => {
    expect(validateCoupon({ ...coupon, active: false }, 1000, 10).ok).toBe(false);
    expect(validateCoupon({ ...coupon, used: 5 }, 1000, 10).ok).toBe(false);
    expect(validateCoupon(coupon, 100, 10)).toMatchObject({ ok: false });
    expect(validateCoupon({ ...coupon, validUntil: 5 }, 1000, 10).ok).toBe(false);
    expect(validateCoupon(coupon, 1000, 10)).toEqual({ ok: true });
  });
});

function dish(id: string, name: string, category: MenuItem["category"], price: number): MenuItem {
  return {
    id,
    name,
    description: "",
    category,
    veg: true,
    price,
    image: "",
    availability: {},
    priceOverride: {},
    prepMinutes: 16,
  };
}

function line(itemId: string, name: string, unitPrice: number, qty = 1): CartLine {
  return {
    key: itemId,
    lineId: itemId,
    itemId,
    name,
    image: "",
    veg: true,
    toppings: [],
    unitPrice,
    qty,
    prepMinutes: 16,
    lineStatus: "queued",
  };
}
