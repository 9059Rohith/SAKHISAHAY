import { test, expect } from "@playwright/test";
test("safe arrival stays an editable draft until sent to the selected contact", async ({
  page,
  context,
  baseURL,
}) => {
  await context.addCookies([
    { name: "csrf_token", value: "test", url: baseURL },
  ]);
  const sent = [];
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    let result = { items: [] };
    if (path.endsWith("/auth/me"))
      result = { id: "sender", full_name: "Test User", role: "user" };
    if (path.endsWith("/contacts/incoming"))
      result = {
        items: [{ id: "receiver", name: "Test Contact", mutual: true }],
      };
    if (path.endsWith("/messages/receiver")) {
      if (route.request().method() === "POST")
        sent.push(route.request().postDataJSON().text);
      result = {
        items: sent.map((text, i) => ({ id: String(i), mine: true, text })),
      };
    }
    await route.fulfill({ json: result });
  });
  await page.goto("/messages");
  await page
    .getByRole("button", { name: "Draft a safe-arrival check-in" })
    .click();
  await expect(page.getByRole("textbox", { name: "Message" })).toHaveValue(
    "I arrived safely.",
  );
  expect(sent).toHaveLength(0);
  await page.getByRole("textbox", { name: "Message" }).fill("I am home now.");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByRole("log")).toContainText("I am home now.");
  expect(sent).toEqual(["I am home now."]);
});
