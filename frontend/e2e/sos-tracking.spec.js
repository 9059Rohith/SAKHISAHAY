import { test, expect } from "@playwright/test";

for (const scenario of ["live", "denied", "offline"]) {
  test(`SOS activation with ${scenario} GPS/network conditions`, async ({
    page,
    context,
    baseURL,
  }) => {
    const contacts = [
      {
        id: "one",
        name: "First Contact",
        phone: "9876543210",
        email: "one@example.com",
        relationship: "Friend",
      },
      {
        id: "two",
        name: "Second Contact",
        phone: "8765432109",
        email: "two@example.com",
        relationship: "Family",
      },
      {
        id: "old",
        name: "Invalid number",
        phone: "123",
        relationship: "Friend",
      },
    ];
    const fixes = [],
      emails = [];
    let resolved = false;
    await context.addCookies([
      { name: "csrf_token", value: "test", url: baseURL },
    ]);
    await page.addInitScript((denied) => {
      const fix = {
        coords: { latitude: 12.97, longitude: 77.59, accuracy: 10 },
      };
      Object.defineProperty(navigator, "geolocation", {
        value: {
          getCurrentPosition(ok, fail) {
            if (denied) fail({ code: 1 });
            else ok(fix);
          },
          watchPosition(ok) {
            ok({ ...fix, coords: { ...fix.coords, latitude: 13 } });
            return 5;
          },
          clearWatch(id) {
            window.cleared = id;
          },
        },
      });
      window.open = () => ({
        document: { body: {} },
        location: {
          replace(url) {
            window.draft = url;
          },
        },
        close() {},
      });
    }, scenario === "denied");
    await page.route("**/api/v1/**", async (route) => {
      const request = route.request(),
        path = new URL(request.url()).pathname;
      let result = { items: [], pages: 0 };
      if (path.endsWith("/auth/me"))
        result = { id: "user", full_name: "Demo User", role: "user" };
      if (path.endsWith("/contacts")) result = { items: contacts, pages: 1 };
      if (path.endsWith("/alerts") && request.method() === "POST") {
        if (scenario === "offline") return route.abort("internetdisconnected");
        const data = request.postDataJSON();
        result = {
          ...data,
          id: "alert",
          sender_name: "Demo User",
          status: "active",
          created_at: new Date().toISOString(),
          contacts,
          available_channels: ["email"],
          tracking_token: data.share_live ? "guest-token" : null,
          tracking_expires: new Date(Date.now() + 3600000).toISOString(),
        };
      }
      if (path.endsWith("/position")) fixes.push(request.postDataJSON());
      if (path.endsWith("/email")) {
        emails.push(path);
        result = { message: "accepted" };
      }
      if (path.endsWith("/resolve")) resolved = true;
      return route.fulfill({ json: result });
    });
    await page.goto("/sos");
    await page.getByLabel("Primary contact for this SOS").selectOption("two");
    await page.getByRole("button", { name: "Create SOS alert" }).click();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(emails).toHaveLength(0);
    await page.getByRole("button", { name: "Create SOS alert" }).click();
    await page
      .getByRole("button", { name: "Create alert", exact: true })
      .click();
    await expect(page.getByRole("link", { name: "Open SMS" })).toHaveCount(2);
    if (scenario === "offline") {
      await expect(page.getByRole("alert")).toContainText("still call");
      expect(
        decodeURIComponent(
          await page
            .getByRole("link", { name: "Open SMS" })
            .first()
            .getAttribute("href"),
        ),
      ).toContain("12.97,77.59");
      expect(emails).toHaveLength(0);
      return;
    }
    await expect(
      page.getByRole("link", { name: /Call emergency contact/ }),
    ).toHaveAttribute("href", "tel:+918765432109");
    await expect.poll(() => emails.length).toBe(2);
    const draft = decodeURIComponent(await page.evaluate(() => window.draft));
    expect(draft).toContain("https://wa.me/918765432109");
    expect(draft).toContain("Demo User");
    if (scenario === "live") {
      expect(draft).toContain("/share/guest-token");
      await expect.poll(() => fixes.length).toBe(1);
      expect(fixes[0].latitude).toBe(13);
    } else {
      expect(draft).not.toContain("/share/");
      expect(fixes).toHaveLength(0);
    }
    await page
      .getByRole("button", { name: "Mark resolved", exact: true })
      .first()
      .click();
    await expect.poll(() => resolved).toBe(true);
    if (scenario === "live")
      await expect.poll(() => page.evaluate(() => window.cleared)).toBe(5);
  });
}

test("small-screen Send SOS sends once and a page refresh sends nothing", async ({
  page,
  context,
  baseURL,
}) => {
  await context.addCookies([
    { name: "csrf_token", value: "test", url: baseURL },
  ]);
  await page.setViewportSize({ width: 320, height: 640 });
  let activations = 0;
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "geolocation", { value: undefined }),
  );
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    let result = { items: [], pages: 0 };
    if (path.endsWith("/auth/me"))
      result = { id: "member", full_name: "Amrutha", role: "user" };
    if (path.endsWith("/alerts") && req.method() === "POST") {
      expect(req.postDataJSON().email_contacts).toBe(true);
      activations++;
      result = {
        id: "test",
        status: "active",
        created_at: new Date().toISOString(),
        contacts: [],
        email_results: {},
      };
    }
    await route.fulfill({ json: result });
  });
  await page.goto("/sos");
  const send = page
    .getByRole("link", { name: "Send SOS", exact: true })
    .first();
  await expect(send).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(activations).toBe(0);
  await send.click();
  await expect.poll(() => activations).toBe(1);
  await page.reload();
  await expect(send).toBeVisible();
  expect(activations).toBe(1);
});
