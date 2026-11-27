import { describe, expect, it } from "vitest";
import {
  compactLineImage,
  isDataImageUrl,
  isLightweightImageUrl,
  resolveLineImage,
} from "./menu-images";

describe("menu image helpers", () => {
  it("detects data URLs and lightweight paths", () => {
    expect(isDataImageUrl("data:image/png;base64,aaa")).toBe(true);
    expect(isLightweightImageUrl("data:image/png;base64,aaa")).toBe(false);
    expect(isLightweightImageUrl("/menu-images/uploads/x.webp")).toBe(true);
    expect(isLightweightImageUrl("https://cdn.example/a.webp")).toBe(true);
    expect(compactLineImage("data:image/png;base64,aaa")).toBe("");
    expect(compactLineImage("/menu-images/uploads/x.webp")).toBe("/menu-images/uploads/x.webp");
  });

  it("resolves line images from menu when line image is empty", () => {
    const menu = [{ id: "p1", image: "/menu-images/uploads/p1.webp" }];
    expect(resolveLineImage({ image: "", itemId: "p1" }, menu)).toBe("/menu-images/uploads/p1.webp");
    expect(resolveLineImage({ image: "/assets/a.png", itemId: "p1" }, menu)).toBe("/assets/a.png");
  });
});
