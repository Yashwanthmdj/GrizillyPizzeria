/** Lightweight menu/order image URL helpers — never ship base64 in API payloads. */

export const MENU_UPLOAD_URL_PREFIX = "/menu-images/uploads/";

export function isDataImageUrl(value: string | null | undefined): boolean {
  return typeof value === "string" && /^data:image\//i.test(value.trim());
}

/** True for http(s), site-relative, or hashed asset paths — not data URLs or huge blobs. */
export function isLightweightImageUrl(value: string | null | undefined): boolean {
  if (!value || typeof value !== "string") return false;
  const v = value.trim();
  if (!v || isDataImageUrl(v)) return false;
  if (v.length > 500) return false;
  return (
    v.startsWith("/") ||
    v.startsWith("https://") ||
    v.startsWith("http://") ||
    v.startsWith("blob:")
  );
}

/** Store only a URL on cart/order lines — never a data URL. */
export function compactLineImage(image: string | null | undefined): string {
  if (isLightweightImageUrl(image)) return String(image).trim();
  return "";
}

/** Prefer line image URL; else menu item image by id; else empty (Img falls back to bear). */
export function resolveLineImage(
  line: { image?: string; itemId?: string },
  menu: { id: string; image: string }[],
): string {
  if (isLightweightImageUrl(line.image)) return String(line.image).trim();
  if (line.itemId) {
    const item = menu.find((m) => m.id === line.itemId);
    if (item && isLightweightImageUrl(item.image)) return item.image.trim();
  }
  return "";
}
