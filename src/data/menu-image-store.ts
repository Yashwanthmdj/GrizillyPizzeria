import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { dataDir } from "./paths";
import { isDataImageUrl, MENU_UPLOAD_URL_PREFIX } from "@/lib/menu-images";

const MAX_EDGE = 1280;
const WEBP_QUALITY = 82;

export function menuUploadsDir() {
  return path.join(dataDir(), "menu-images", "uploads");
}

export function publicUrlForUpload(filename: string) {
  return `${MENU_UPLOAD_URL_PREFIX}${filename}`;
}

function parseDataUrl(dataUrl: string): { mime: string; buffer: Buffer } {
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/i.exec(dataUrl.trim());
  if (!match) throw new Error("Photo must be a valid image.");
  const mime = match[1]!.toLowerCase();
  const buffer = Buffer.from(match[2]!, "base64");
  if (!buffer.length) throw new Error("Photo is empty.");
  if (buffer.length > 12 * 1024 * 1024) throw new Error("Photo is too large (max 12 MB).");
  return { mime, buffer };
}

/** Convert any raster image buffer to optimized WebP and write under data/menu-images/uploads. */
export async function persistImageBuffer(
  buffer: Buffer,
  opts?: { prefix?: string; existingUrlByHash?: Map<string, string> },
): Promise<{ url: string; filename: string; hash: string; bytes: number }> {
  const hash = createHash("sha256").update(buffer).digest("hex").slice(0, 16);
  const cached = opts?.existingUrlByHash?.get(hash);
  if (cached) return { url: cached, filename: path.basename(cached), hash, bytes: 0 };

  const filename = `${opts?.prefix ?? "img"}-${hash}.webp`;
  const dir = menuUploadsDir();
  mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, filename);
  const url = publicUrlForUpload(filename);

  if (!existsSync(dest)) {
    const webp = await sharp(buffer)
      .rotate()
      .resize({
        width: MAX_EDGE,
        height: MAX_EDGE,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: WEBP_QUALITY, effort: 4 })
      .toBuffer();
    writeFileSync(dest, webp, { mode: 0o644 });
    opts?.existingUrlByHash?.set(hash, url);
    return { url, filename, hash, bytes: webp.length };
  }
  opts?.existingUrlByHash?.set(hash, url);
  return { url, filename, hash, bytes: 0 };
}

export async function persistDataImageUrl(
  dataUrl: string,
  opts?: { prefix?: string; existingUrlByHash?: Map<string, string> },
): Promise<string> {
  if (!isDataImageUrl(dataUrl)) {
    throw new Error("Expected an embedded image.");
  }
  const { buffer } = parseDataUrl(dataUrl);
  const saved = await persistImageBuffer(buffer, opts);
  return saved.url;
}

export function uploadFilePathFromUrl(urlPath: string): string | null {
  if (!urlPath.startsWith(MENU_UPLOAD_URL_PREFIX)) return null;
  const name = urlPath.slice(MENU_UPLOAD_URL_PREFIX.length);
  if (!/^[a-zA-Z0-9._-]+\.webp$/.test(name)) return null;
  return path.join(menuUploadsDir(), name);
}
