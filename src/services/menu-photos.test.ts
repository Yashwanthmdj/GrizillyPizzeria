import { describe, expect, it } from "vitest";
import { menuImageSrcSet, menuPhotos } from "./menu-photos";

describe("optimized menu photos", () => {
  it("exports card URLs and matching mobile srcsets", () => {
    expect(menuPhotos.margherita).toMatch(/\.webp(?:\?|$)/i);
    const srcSet = menuImageSrcSet(menuPhotos.margherita);
    expect(srcSet).toMatch(/360w/);
    expect(srcSet).toMatch(/640w/);
    expect(menuImageSrcSet("/unknown.png")).toBeUndefined();
  });
});
