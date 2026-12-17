/**
 * Shared checks for the UI specs: what a control is to a person, a screen reader and a password manager, and what a screenshot shows.
 *
 * Accessibility and behavior guards: keep them, and change the design instead.
 * - expectTouchSized: 16px+ field text (iOS zooms into smaller fields), 44px+ fields and buttons; the landing's
 *   44px+ menu link; show buttons 44x44 with the typed text clear of them. 44px is stricter than WCAG 2.2 AA's
 *   24px, by choice.
 * - Under forced colors: a busy button turns GrayText; solid focus outlines, none missing or off the screen
 *   (expectOutlineOnFocus, outlinesOffScreen); show buttons leave their field's border clear.
 * - Everything inside the screen or column at phone and zoomed sizes, backup codes one per line, focus kept in view.
 * - The QR: black on white, whole pixels per module, read by jsQR, its light share within 0.45-0.85 under the
 *   deployed CSP (production/registerCsp.spec.ts); the setup notes read before it.
 * - A fill while the form is held, focus kept where it went, the hold's live "Checking sign-in…".
 * Design pins, each marked "Design pin" where it sits: change them with the design.
 * - The busy look outside forced colors only has to differ from enabled.
 * - Status notes heard but not seen (height 0), and normal letter-spacing in fields.
 */

import { expect, type Locator, type Page } from "@playwright/test";
import jsQR from "jsqr";

/** The bottom edge of `locator`, or Infinity when it has no box. */
export async function bottomOf(locator: Locator) {
  const box = await locator.boundingBox();
  return (box?.y ?? Number.POSITIVE_INFINITY) + (box?.height ?? 0);
}

/** The opacity `locator` is drawn at: its own times every ancestor's. */
async function opacityOf(locator: Locator) {
  return locator.evaluate((element) => {
    let opacity = 1;
    for (let node: Element | null = element; node; node = node.parentElement) {
      opacity *= Number(getComputedStyle(node).opacity);
    }
    return opacity;
  });
}

/** Waits until each part is drawn at full opacity: Playwright's visibility checks ignore opacity. */
export async function expectSeen(...parts: Locator[]) {
  for (const part of parts) {
    await expect.poll(() => opacityOf(part), `${part} drawn`).toBeGreaterThan(0.99);
  }
}

/**
 * Asserts touch-sized form controls in `container`: 16px+ field text (iOS
 * Safari zooms into smaller fields on focus), 44px+ tall fields, and buttons
 * 44px+ each way.
 */
export async function expectTouchSized(container: Locator) {
  const fields = await container.locator("input, textarea").all();
  expect(fields.length, "fields").toBeGreaterThan(0);
  for (const field of fields) {
    const fontSize = await field.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));
    expect(fontSize, "16px+ field text").toBeGreaterThanOrEqual(16);
    expect((await field.boundingBox())?.height ?? 0, "a 44px+ field").toBeGreaterThanOrEqual(44);
  }
  for (const button of await container.getByRole("button").all()) {
    const box = await button.boundingBox();
    expect(box?.height ?? 0, "a 44px+ tall button").toBeGreaterThanOrEqual(44);
    expect(box?.width ?? 0, "a 44px+ wide button").toBeGreaterThanOrEqual(44);
  }
}

/**
 * Asserts the fields in `container` type with normal letter-spacing: Tailwind's
 * preflight has fields inherit it, so a tracked label would track the typed
 * text too. Compares numbers, since a zero letter-spacing can compute to
 * "normal" or to a 0px length. Design pin: change with the design.
 */
export async function expectNormalLetterSpacing(container: Locator) {
  const fields = await container.locator("input, textarea").all();
  expect(fields.length, "fields").toBeGreaterThan(0);
  for (const field of fields) {
    const spacing = await field.evaluate((element) => Number.parseFloat(getComputedStyle(element).letterSpacing) || 0);
    expect(spacing, "a field's letter-spacing").toBe(0);
  }
}

const FILL_HINTS = [
  "name",
  "type",
  "autocomplete",
  "inputmode",
  "pattern",
  "data-1p-ignore",
  "data-lpignore",
  "data-bwignore",
  "data-form-type",
];

/** The attributes password managers read, on each form and input in `container`. */
export async function fillHints(container: Locator) {
  return container.locator("form, input").evaluateAll(
    (elements, names) =>
      elements.map((element) =>
        Object.fromEntries(
          names.filter((name) => element.hasAttribute(name)).map((name) => [name, element.getAttribute(name)]),
        ),
      ),
    FILL_HINTS,
  );
}

/** fillHints of the sign-in's password step. */
export const PASSWORD_STEP_HINTS = [
  {},
  { name: "email", type: "text", autocomplete: "username", inputmode: "email" },
  { name: "password", type: "password", autocomplete: "current-password" },
];

/** The page's system color `keyword` as computed, e.g. GrayText, what a disabled control shows under forced colors. */
export async function systemColor(page: Page, keyword: "GrayText" | "ButtonFace") {
  return page.evaluate((keyword) => {
    const probe = document.body.appendChild(document.createElement("span"));
    probe.style.color = keyword;
    const { color } = getComputedStyle(probe);
    probe.remove();
    return color;
  }, keyword);
}

/** A text field's selection, start and end. */
export async function selection(field: Locator) {
  return field.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd]);
}

/** Asserts the password field labelled `label` shows its text as typed, or hides it, and that its show button is pressed to match. */
export async function expectPasswordShown(container: Locator, label: string, shown: boolean) {
  await expect(container.getByLabel(label, { exact: true })).toHaveAttribute("type", shown ? "text" : "password");
  await expect(container.getByRole("button", { name: `Show ${label.toLowerCase()}`, exact: true })).toHaveAttribute(
    "aria-pressed",
    String(shown),
  );
}

/** Presses Tab until `control` has focus, as a keyboard user reaches it, so it matches :focus-visible. */
async function tabTo(page: Page, control: Locator) {
  for (let presses = 0; presses < 20 && !(await control.evaluate((element) => element === document.activeElement)); presses += 1) {
    await page.keyboard.press("Tab");
  }
  await expect(control).toBeFocused();
}

/** Tabs to `control` and asserts it draws a solid focus outline. */
export async function expectOutlineOnFocus(page: Page, control: Locator) {
  await tabTo(page, control);
  await expect(control).toHaveCSS("outline-style", "solid");
}

/** The controls in `controls` whose keyboard focus outline is missing or runs off the screen; each is tabbed to in turn to measure it. */
export async function outlinesOffScreen(page: Page, controls: Locator) {
  const off: (string | null)[] = [];
  for (const control of await controls.all()) {
    await tabTo(page, control);
    const shown = await control.evaluate((element) => {
      const { outlineOffset, outlineStyle, outlineWidth } = getComputedStyle(element);
      const reach = Number.parseFloat(outlineOffset) + Number.parseFloat(outlineWidth);
      const box = element.getBoundingClientRect();
      return (
        outlineStyle !== "none" &&
        Number.parseFloat(outlineWidth) > 0 &&
        box.left - reach >= 0 &&
        box.top - reach >= 0 &&
        box.right + reach <= window.innerWidth &&
        box.bottom + reach <= window.innerHeight
      );
    });
    if (!shown) {
      off.push(await control.textContent());
    }
  }
  return off;
}

/** Image region, in pixels. */
type Clip = { x: number; y: number; width: number; height: number };

/**
 * Decodes a PNG in the page and returns its lit-pixel count (luma above
 * `threshold`, 0–255) and mean luma, over `clip` or the whole image.
 */
export async function lightOf(
  page: Page,
  png: Buffer,
  threshold = 16,
  clip?: Clip,
): Promise<{ lit: number; mean: number }> {
  return page.evaluate(
    async ([base64, threshold, clip]) => {
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
      context.drawImage(bitmap, 0, 0);
      const area = clip ?? { x: 0, y: 0, width: bitmap.width, height: bitmap.height };
      const { data } = context.getImageData(area.x, area.y, area.width, area.height);
      let lit = 0;
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) {
        const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        sum += luma;
        if (luma > threshold) {
          lit += 1;
        }
      }
      return { lit, mean: sum / (data.length / 4) };
    },
    [png.toString("base64"), threshold, clip ?? null] as const,
  );
}

/** What a QR reader gets from a screenshot, dark on light only: the text, or null. */
export async function readQrShot(page: Page, png: Buffer): Promise<string | null> {
  const { width, height, rgba } = await page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
    context.drawImage(bitmap, 0, 0);
    return { width: bitmap.width, height: bitmap.height, rgba: [...context.getImageData(0, 0, bitmap.width, bitmap.height).data] };
  }, png.toString("base64"));
  return jsQR(Uint8ClampedArray.from(rgba), width, height, { inversionAttempts: "dontInvert" })?.data ?? null;
}
