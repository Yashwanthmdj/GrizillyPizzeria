import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { menuPhotos } from "./menu-photos";

async function sampleCenter(filePath: string) {
  const buf = readFileSync(filePath);
  const { data, info } = await sharp(buf)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const cx = Math.floor(info.width / 2);
  const cy = Math.floor(info.height / 2);
  const i = (cy * info.width + cx) * info.channels;
  return { r: data[i]!, g: data[i + 1]!, b: data[i + 2]! };
}

describe("dip appearance regression", () => {
  it("keeps Ranch Dip creamy white and Marinara Dip tomato red", async () => {
    const ranchPath = path.join(
      process.cwd(),
      "menu-images",
      "optimized",
      "dips-ranchi-dip-c97758ea.webp",
    );
    const marinaraPath = path.join(
      process.cwd(),
      "menu-images",
      "optimized",
      "dips-marinara-dip-e7e40808.webp",
    );

    expect(menuPhotos.ranchDip).toMatch(/ranchi-dip/i);
    expect(menuPhotos.marinaraDip).toMatch(/marinara-dip/i);

    const ranch = await sampleCenter(ranchPath);
    const marinara = await sampleCenter(marinaraPath);

    // Creamy white: high luminance, low saturation (R≈G≈B, all elevated).
    const ranchLum = (ranch.r + ranch.g + ranch.b) / 3;
    const ranchSpread = Math.max(ranch.r, ranch.g, ranch.b) - Math.min(ranch.r, ranch.g, ranch.b);
    expect(ranchLum).toBeGreaterThan(160);
    expect(ranchSpread).toBeLessThan(70);

    // Tomato red: red channel dominates green/blue.
    expect(marinara.r).toBeGreaterThan(marinara.g + 20);
    expect(marinara.r).toBeGreaterThan(marinara.b + 20);
    expect(marinara.r).toBeGreaterThan(90);
  });
});
