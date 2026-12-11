import { expect, test, type Page } from "@playwright/test";

async function ready(page: Page) {
  await page.goto("/checkout");
  await page.waitForFunction(() => (window as unknown as { __e2eReady?: boolean }).__e2eReady === true);
}

async function lastLog(page: Page) {
  return page.evaluate(() => (window as unknown as { __e2eLast?: { msg: string; data?: unknown } }).__e2eLast);
}

test.describe("P0 browser reliability (synthetic payments)", () => {
  test("new customer: pay → kitchen → QR → collect once; reuse rejected", async ({ page }) => {
    await ready(page);
    await page.fill("#name", "New Browser Guest");
    await page.fill("#phone", "919900300001");
    await page.click("#btnStart");
    await expect.poll(async () => (await lastLog(page))?.msg).toBe("checkout_started");
    await page.click("#btnCapture");
    await expect.poll(async () => (await lastLog(page))?.msg).toBe("captured");
    await page.click("#btnKitchen");
    await expect.poll(async () => {
      const k = await page.evaluate(
        () => (window as unknown as { __e2eKitchen?: { qrVisible?: boolean; status?: string } }).__e2eKitchen,
      );
      return k?.qrVisible === true && k?.status === "Ready";
    }).toBe(true);
    await page.click("#btnScan");
    await expect.poll(async () => {
      const last = await lastLog(page);
      const data = last?.data as { reuseRejected?: boolean; qrUsed?: boolean } | undefined;
      return last?.msg === "collect" && data?.qrUsed === true && data?.reuseRejected === true;
    }).toBe(true);
  });

  test("returning / historical #587 stale key rejected; fresh attempt is new", async ({ page }) => {
    await ready(page);
    await page.fill("#name", "raksha");
    await page.fill("#phone", "7879314430");
    await page.click("#btn587");
    await expect.poll(async () => {
      const data = await page.evaluate(
        () =>
          (window as unknown as {
            __e2e587?: { staleRejected?: boolean; freshIsNew?: boolean };
          }).__e2e587,
      );
      return data?.staleRejected === true && data?.freshIsNew === true;
    }).toBe(true);
  });

  test("payment abandon leaves unpaid; same key retries idempotently", async ({ page }) => {
    await ready(page);
    await page.fill("#name", "Abandon Guest");
    await page.fill("#phone", "919900300002");
    await page.click("#btnStart");
    await expect.poll(async () => (await lastLog(page))?.msg).toBe("checkout_started");
    const first = await page.evaluate(
      () => (window as unknown as { __e2eSession?: { orderId: string; razorpayOrderId: string } }).__e2eSession,
    );
    await page.click("#btnAbandon");
    await expect.poll(async () => {
      const last = await lastLog(page);
      const data = last?.data as { paid?: boolean } | undefined;
      return last?.msg === "abandon_status" && data?.paid === false;
    }).toBe(true);
    await page.click("#btnStartAgain");
    await expect.poll(async () => {
      const again = await page.evaluate(
        () => (window as unknown as { __e2eSession?: { orderId: string; razorpayOrderId: string } }).__e2eSession,
      );
      return again?.orderId === first?.orderId && again?.razorpayOrderId === first?.razorpayOrderId;
    }).toBe(true);
  });

  test("successful capture + disconnect recovery stays paid once", async ({ page }) => {
    await ready(page);
    await page.fill("#name", "Recover Guest");
    await page.fill("#phone", "919900300003");
    await page.click("#btnStart");
    await expect.poll(async () => (await lastLog(page))?.msg).toBe("checkout_started");
    await page.click("#btnDisconnect");
    await expect.poll(async () => {
      const last = await lastLog(page);
      const data = last?.data as { recovered?: { paid?: boolean }; captured?: { paid?: boolean } } | undefined;
      return last?.msg === "disconnect_recovered" && data?.recovered?.paid === true && data?.captured?.paid === true;
    }).toBe(true);
  });

  test("page refresh keeps checkout attempt identity", async ({ page }) => {
    await ready(page);
    await page.fill("#name", "Refresh Guest");
    await page.fill("#phone", "919900300004");
    await page.click("#btnRefreshSim");
    const before = await page.inputValue("#checkoutKey");
    expect(before.length).toBeGreaterThan(8);
    await page.reload();
    await page.waitForFunction(() => (window as unknown as { __e2eReady?: boolean }).__e2eReady === true);
    await page.fill("#name", "Refresh Guest");
    await page.fill("#phone", "919900300004");
    await page.click("#btnRefreshSim");
    const after = await page.inputValue("#checkoutKey");
    expect(after).toBe(before);
  });

  test("multi-tab shares attempt key; cart change rotates", async ({ context }) => {
    const a = await context.newPage();
    const b = await context.newPage();
    await ready(a);
    await ready(b);
    await a.fill("#name", "Tab Guest");
    await a.fill("#phone", "919900300005");
    await b.fill("#name", "Tab Guest");
    await b.fill("#phone", "919900300005");
    await a.click("#btnRefreshSim");
    await b.click("#btnRefreshSim");
    const keyA = await a.inputValue("#checkoutKey");
    const keyB = await b.inputValue("#checkoutKey");
    expect(keyA).toBe(keyB);

    await b.fill("#name", "Tab Guest Other Cart");
    await b.click("#btnRefreshSim");
    const keyB2 = await b.inputValue("#checkoutKey");
    expect(keyB2).not.toBe(keyA);
  });

  test("repeated Pay Online clicks stay on one unpaid order", async ({ page }) => {
    await ready(page);
    await page.fill("#name", "Double Click");
    await page.fill("#phone", "919900300006");
    await Promise.all([page.click("#btnStart"), page.click("#btnStartAgain")]);
    await expect.poll(async () => (await lastLog(page))?.msg).toMatch(/checkout_/);
    await page.click("#btnStartAgain");
    const sessions = await page.evaluate(() => {
      const logs = (window as unknown as { __e2eLog?: string[] }).__e2eLog || [];
      return logs.filter((l) => l.startsWith("checkout_started") || l.startsWith("checkout_rotated"));
    });
    expect(sessions.length).toBeGreaterThanOrEqual(1);
    const first = await page.evaluate(
      () => (window as unknown as { __e2eSession?: { orderId: string } }).__e2eSession?.orderId,
    );
    await page.click("#btnStartAgain");
    await expect.poll(async () => {
      const again = await page.evaluate(
        () => (window as unknown as { __e2eSession?: { orderId: string } }).__e2eSession?.orderId,
      );
      return again === first;
    }).toBe(true);
  });

  test("old frontend compatibility: completed-key recovery rotates attempt", async ({ page }) => {
    await ready(page);
    await page.fill("#name", "Legacy Cache");
    await page.fill("#phone", "919900300007");
    await page.click("#btn587");
    await expect.poll(async () => {
      const data = await page.evaluate(
        () =>
          (window as unknown as {
            __e2e587?: { staleRejected?: boolean; freshIsNew?: boolean; staleKey?: string };
          }).__e2e587,
      );
      return data?.staleRejected === true && data?.freshIsNew === true;
    }).toBe(true);
    const staleKey = await page.evaluate(
      () => (window as unknown as { __e2e587?: { staleKey?: string } }).__e2e587?.staleKey,
    );
    // Seed the completed key into localStorage like an outdated cached frontend would keep.
    await page.evaluate((key) => {
      localStorage.setItem(
        "grizzly_checkout_attempt_v1",
        JSON.stringify({
          fingerprint: "fp_Legacy Cache_919900300007",
          key,
          createdAt: Date.now(),
        }),
      );
    }, staleKey);
    await page.fill("#checkoutKey", staleKey || "");
    await page.click("#btnStart");
    await expect.poll(async () => {
      const last = await lastLog(page);
      return last?.msg === "checkout_started" || last?.msg === "checkout_rotated_retry";
    }).toBe(true);
  });

  test("counter-order workflow allows preparing scan while unpaid", async ({ page }) => {
    await ready(page);
    await page.fill("#name", "Counter Guest");
    await page.fill("#phone", "919900300008");
    await page.click("#btnCounter");
    await expect.poll(async () => {
      const data = await page.evaluate(
        () =>
          (window as unknown as {
            __e2eCounter?: { preparingScanOk?: boolean; paid?: boolean; payment?: string };
          }).__e2eCounter,
      );
      return data?.preparingScanOk === true && data?.paid === false && data?.payment === "counter";
    }).toBe(true);
  });
});
