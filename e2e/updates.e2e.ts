import { expect, firstScreen, goTo, test } from "./app.ts";

/*
 * The update notice (src/main/updates.ts, src/renderer/src/updates.tsx). A development build
 * never checks for an update; these start it with a fake one (--fake-update, development
 * only), so nothing reaches GitHub. The packaged app is never checked here.
 */

test("updates: no notice without an update, and Settings shows the installed version and what the check sends", async ({ launch }, testInfo) => {
  test.skip(testInfo.project.name === "packaged", "the fake update is development only");
  const app = await launch({ language: "es" });
  const page = await firstScreen(app);
  await expect(page.getByTestId("update-bar")).toHaveCount(0);
  await goTo(page, "/settings");
  const version = await app.evaluate(({ app: electronApp }) => electronApp.getVersion());
  await expect(page.getByRole("row", { name: `Versión ${version}` })).toBeVisible();
  await expect(page.getByTestId("update-settings")).toHaveText("Al abrirse, ABA Workbench busca en GitHub si hay una versión nueva. No se envía nada de tus casos.");
});

test("updates: Windows: the downloaded update is offered; \"Más tarde\" hides it, Settings still says it, and \"Actualizar ahora\" closes the app", async ({ launch }, testInfo) => {
  test.skip(testInfo.project.name === "packaged", "the fake update is development only");
  const app = await launch({ language: "es", extraArgs: ["--fake-update=ready:9.9.9"] });
  const page = await firstScreen(app);
  const bar = page.getByTestId("update-bar");
  await expect(bar).toContainText("Hay una versión nueva de ABA Workbench (9.9.9) lista. Se instala cuando cierres la app.");
  await bar.getByRole("button", { name: "Más tarde" }).click();
  await expect(bar).toHaveCount(0);
  await goTo(page, "/settings");
  const settings = page.getByTestId("update-settings");
  await expect(settings).toContainText("La versión 9.9.9 está lista. Se instala cuando cierres la app.");
  // Nothing is running or unsaved: the app closes through its close flow to install.
  const closed = app.waitForEvent("close");
  await settings.getByRole("button", { name: "Actualizar ahora" }).click();
  await closed;
});

test("updates: Mac: a newer release is shown with its download page, opened in the browser", async ({ launch }, testInfo) => {
  test.skip(testInfo.project.name === "packaged", "the fake update is development only");
  const app = await launch({ language: "es", extraArgs: ["--fake-update=available:9.9.9"] });
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as unknown as { openedUrls: string[] }).openedUrls = opened;
    shell.openExternal = async (url: string) => {
      opened.push(url);
    };
  });
  const page = await firstScreen(app);
  const bar = page.getByTestId("update-bar");
  await expect(bar).toContainText("Hay una versión nueva de ABA Workbench (9.9.9).");
  await expect(bar.getByRole("button", { name: "Actualizar ahora" })).toHaveCount(0);
  await bar.getByRole("button", { name: "Abrir la página de descarga" }).click();
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { openedUrls: string[] }).openedUrls)).toEqual(["https://github.com/JulioCesar97DB/aba-workbench/releases/tag/v9.9.9"]);
});
