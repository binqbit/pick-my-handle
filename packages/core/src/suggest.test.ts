import { describe, it, expect } from "vitest";
import { classifyInput, generateCandidates } from "./suggest.js";

describe("classifyInput", () => {
  it("a single word is a username", () => {
    expect(classifyInput("kiroween").kind).toBe("username");
    expect(classifyInput("night_jar").kind).toBe("username");
    expect(classifyInput("night-jar").kind).toBe("username");
  });

  it("two or three ENGLISH words is a brand name", () => {
    expect(classifyInput("Night Jar").kind).toBe("brandName");
    expect(classifyInput("Spooky Night Jar").kind).toBe("brandName");
    expect(classifyInput("Dark Roast Coffee").kind).toBe("brandName");
  });

  it("four or more words is a description", () => {
    expect(classifyInput("a cozy app for night owls").kind).toBe("description");
  });

  it("2–3 NON-English words go to the agent (description), not brandName", () => {
    // Deterministic combos can't be built from non-ASCII -> defer to the agent.
    expect(classifyInput("Нічна Сова").kind).toBe("description");
    expect(classifyInput("мій застосунок для нічних сов").kind).toBe("description");
    // A single non-Latin word is still a username (checked directly).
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

  it("brand name => combos in order concat, dash, underscore", () => {
    const c = classifyInput("Night Jar");
    const out = generateCandidates(c, "Night Jar");
    // The first three, in the exact requested order.
    expect(out.slice(0, 3)).toEqual(["nightjar", "night-jar", "night_jar"]);
  });

  it("description => drops stopwords and builds from salient tokens", () => {
    const c = classifyInput("the cozy app for night owls");
    const out = generateCandidates(c, "the cozy app for night owls");
    expect(out.some((h) => h.includes("cozy") || h.includes("night") || h.includes("owls"))).toBe(true);
    expect(out).not.toContain("theapp");
  });

  it("brand/description inputs return a non-empty de-duplicated list", () => {
    for (const raw of ["a b", "one two three", "lots of words here now"]) {
      const out = generateCandidates(classifyInput(raw), raw);
      expect(out.length).toBeGreaterThan(0);
      expect(new Set(out).size).toBe(out.length);
    }
  });
});
