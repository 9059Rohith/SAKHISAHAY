import { test, expect } from "@playwright/test";

test("mobile dashboard keeps both bars and the last footer link reachable", async ({
  page,
  context,
  baseURL,
}) => {
  await context.addCookies([
    { name: "csrf_token", value: "test", url: baseURL },
  ]);
  await page.route("**/api/v1/**", (route) =>
    route.fulfill({
      json: route.request().url().endsWith("/auth/me")
        ? { id: "demo", full_name: "Demo", role: "user" }
        : { items: [], pages: 0 },
    }),
  );
  for (const width of [320, 360, 390, 430, 768]) {
    await page.setViewportSize({ width, height: 700 });
    await page.goto("/dashboard");
    await expect(page.locator(".phone-dock")).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => {
          window.scrollTo({
            top: document.documentElement.scrollHeight,
            behavior: "instant",
          });
          const rect = (s) => document.querySelector(s).getBoundingClientRect();
          const dock = rect(".phone-dock");
          return (
            rect(".portal-header").top === 0 &&
            innerHeight - dock.bottom >= 8 &&
            rect(".portal-footer").bottom <= dock.top &&
            [
              ...document.querySelectorAll(
                ".phone-dock a,.phone-dock button,.portal-sos-link",
              ),
            ].every((e) => {
              const r = e.getBoundingClientRect();
              return e.contains(
                document.elementFromPoint(
                  r.x + r.width / 2,
                  r.y + r.height / 2,
                ),
              );
            })
          );
        }),
      )
      .toBe(true);
  }
});
