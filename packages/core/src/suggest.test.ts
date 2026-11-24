import { describe, it, expect } from "vitest";
import { classifyInput, generateCandidates } from "./suggest.js";

describe("classifyInput", () => {
  it("a single word is a username", () => {
    expect(classifyInput("kiroween").kind).toBe("username");
    expect(classifyInput("night_jar").kind).toBe("username");
    expect(classifyInput("night-jar").kind).toBe("username");
  });

  it("two or three words is a brand name", () => {
    expect(classifyInput("Night Jar").kind).toBe("brandName");
    expect(classifyInput("Spooky Night Jar").kind).toBe("brandName");
  });

  it("four or more words is a description", () => {
    expect(classifyInput("a cozy app for night owls").kind).toBe("description");
  });

  it("classifies by WORD count, not Latin tokens (non-Latin works)", () => {
    // Cyrillic: a 5-word description must be a description, not a username.
    expect(classifyInput("мій застосунок для нічних сов").kind).toBe("description");
    // 2-word Cyrillic brand name.
    expect(classifyInput("Нічна Сова").kind).toBe("brandName");
    // single Cyrillic word.
    expect(classifyInput("сова").kind).toBe("username");
  });
});

describe("generateCandidates", () => {
  it("username => the token plus safe fallbacks", () => {
    const c = classifyInput("kiroween");
    const out = generateCandidates(c, "kiroween");
    expect(out[0]).toBe("kiroween");
    expect(out.length).toBeGreaterThan(1);
  });

  it("brand name => concat / underscore / dash variants", () => {
    const c = classifyInput("Night Jar");
    const out = generateCandidates(c, "Night Jar");
    expect(out).toContain("nightjar");
    expect(out).toContain("night_jar");
    expect(out).toContain("night-jar");
  });

  it("description => drops stopwords and builds from salient tokens", () => {
    const c = classifyInput("the cozy app for night owls");
    const out = generateCandidates(c, "the cozy app for night owls");
    // "the", "app", "for" are stopwords; salient tokens drive the handle.
    expect(out.some((h) => h.includes("cozy") || h.includes("night") || h.includes("owls"))).toBe(true);
    expect(out).not.toContain("theapp");
  });

  it("always returns a non-empty de-duplicated list", () => {
    for (const raw of ["x", "a b", "one two three", "lots of words here now"]) {
      const out = generateCandidates(classifyInput(raw), raw);
      expect(out.length).toBeGreaterThan(0);
      expect(new Set(out).size).toBe(out.length);
    }
  });
});
