import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SUPPORTED_BROWSER_DRIVERS } from "./apps/agent/src/drivers/browserDriver.ts";

const root = dirname(fileURLToPath(import.meta.url));
const readme = readFileSync(join(root, "README.md"), "utf8");
const lines = readme.split("\n");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  scripts: Record<string, string>;
};

// ---------- parser helpers ----------

interface Heading {
  level: number;
  text: string;
  line: number;
}

function parseHeadings(): Heading[] {
  const out: Heading[] = [];
  let fenced = false;
  lines.forEach((l, i) => {
    if (/^```/.test(l)) fenced = !fenced;
    const m = !fenced && /^(#{1,6})\s+(.*)$/.exec(l);
    if (m) out.push({ level: m[1].length, text: m[2].trim(), line: i });
  });
  return out;
}

const headings = parseHeadings();

/** Lines of the section whose heading text matches `title` (up to next heading of <= level). */
function section(title: RegExp, level = 2): string[] {
  const idx = headings.findIndex((h) => h.level === level && title.test(h.text));
  if (idx < 0) return [];
  const end = headings.slice(idx + 1).find((h) => h.level <= level);
  return lines.slice(headings[idx].line + 1, end ? end.line : lines.length);
}

const strip = (s: string) => s.replace(/\*\*/g, "").replace(/`/g, "");
const sentences = (s: string) => (s.match(/[.!?](?=\s|$)/g) ?? []).length;

/** Bullet entries of the form "- `name`: description" (description may wrap). */
function entries(sec: string[]): Array<{ name: string; desc: string }> {
  const out: Array<{ name: string; desc: string }> = [];
  for (const l of sec) {
    const m = /^- `([^`]+)`(?: \(default\))?:\s*(.*)$/.exec(l);
    if (m) out.push({ name: m[1], desc: m[2].trim() });
    else if (out.length && /^\s+\S/.test(l)) out[out.length - 1].desc += " " + l.trim();
  }
  return out;
}

function listItems(sec: string[], marker: RegExp): string[] {
  const out: string[] = [];
  for (const l of sec) {
    if (marker.test(l)) out.push(l.replace(marker, "").trim());
    else if (out.length && /^\s+\S/.test(l)) out[out.length - 1] += " " + l.trim();
  }
  return out;
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

// ---------- 4: introduction ----------

describe("README introduction (Req 4)", () => {
  const titleIdx = lines.findIndex((l) => /^# \S/.test(l));
  const descIdx = lines.findIndex((l, i) => i > titleIdx && /^>\s*\S/.test(l));
  const paraStart = lines.findIndex((l, i) => i > descIdx && l.trim() !== "");
  const paraEnd = lines.findIndex((l, i) => i > paraStart && l.trim() === "");
  const paragraph = lines.slice(paraStart, paraEnd).join(" ");

  it("4.1/4.2 has title, one-sentence description (<=200), problem paragraph (2-5 sentences) in order within 40 lines", () => {
    expect(titleIdx).toBe(0);
    expect(descIdx).toBeGreaterThan(titleIdx);
    const desc = lines[descIdx].replace(/^>\s*/, "");
    expect(desc.length).toBeLessThanOrEqual(200);
    expect(sentences(desc)).toBe(1);
    expect(paraStart).toBeGreaterThan(descIdx);
    const n = sentences(paragraph);
    expect(n).toBeGreaterThanOrEqual(2);
    expect(n).toBeLessThanOrEqual(5);
    expect(paraEnd).toBeLessThan(40);
  });

  it("4.3 Quick Start is the first section after the introduction", () => {
    const h2 = headings.filter((h) => h.level === 2);
    expect(h2[0]?.text).toBe("Quick Start");
    const between = headings.filter((h) => h.line > titleIdx && h.line < h2[0].line);
    expect(between.map((h) => h.text)).toEqual([]);
  });

  it("4.4 capability list has 3-10 single-line items of <=120 chars", () => {
    const items = section(/capabilities/i)
      .filter((l) => /^- /.test(l))
      .map((l) => l.replace(/^- /, ""));
    expect(items.length).toBeGreaterThanOrEqual(3);
    expect(items.length).toBeLessThanOrEqual(10);
    const tooLong = items.filter((i) => i.length > 120);
    expect(tooLong).toEqual([]);
  });

  it("4.5 status names Agent and Web_UI as implemented", () => {
    const intro = lines.slice(0, headings.find((h) => h.level === 2)!.line).join("\n");
    expect(intro).toMatch(/Status/);
    expect(intro).toMatch(/Agent/);
    expect(intro).toMatch(/Web_UI/);
    expect(intro).toMatch(/implemented/);
    for (const d of ["apps/agent", "apps/web"]) expect(existsSync(join(root, d))).toBe(true);
  });

  it("4.6 contains no design-only / not-yet-implemented language", () => {
    const bad = lines.filter((l) => /design[- ]only|documentation[- ]only|not yet implemented/i.test(l));
    expect(bad).toEqual([]);
  });
});

// ---------- 5: Quick Start ----------

describe("README Quick Start (Req 5)", () => {
  const qs = section(/^Quick Start$/);
  const text = qs.join("\n");
  const firstStep = qs.findIndex((l) => /^\d+\.\s/.test(l));
  const steps = listItems(qs, /^\d+\.\s+/);

  it("5.1 prerequisites precede the first numbered step", () => {
    expect(firstStep).toBeGreaterThan(0);
    const pre = qs.slice(0, firstStep).join("\n");
    expect(pre).toMatch(/Node\.js 20/);
    expect(pre).toMatch(/pnpm 10/);
  });

  it("5.2 steps are in the required order", () => {
    const pos = [
      /git clone/,
      /pnpm install/,
      /cp \.env\.example \.env/,
      /OPENAI_API_KEY/,
      /pnpm dev/,
    ].map((re) => steps.findIndex((s) => re.test(s)));
    expect(pos.every((p) => p >= 0)).toBe(true);
    expect([...pos].sort((a, b) => a - b)).toEqual(pos);
  });

  it("5.3 pnpm dev is run from the repository root", () => {
    const step = steps.find((s) => /pnpm dev/.test(s)) ?? "";
    expect(step).toMatch(/repository root/i);
  });

  it("5.4 states http://localhost:5173", () => {
    expect(text).toContain("http://localhost:5173");
  });

  it("5.5 includes chromium install in apps/agent", () => {
    const step = steps.find((s) => /pnpm exec playwright install chromium/.test(s)) ?? "";
    expect(step).toMatch(/apps\/agent/);
    expect(step).toMatch(/AGENT_BROWSER_PATH/);
  });

  it("5.6 OPENAI_API_KEY is the only value to change", () => {
    expect(strip(text)).toMatch(/OPENAI_API_KEY is the only value/);
    expect(text).toMatch(/default/i);
  });

  it("5.7 has at most eight numbered steps", () => {
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.length).toBeLessThanOrEqual(8);
  });

  it("5.8 describes the expected result", () => {
    expect(text).toMatch(/Web_UI shows the Agent as online/);
  });

  it("5.9 tells the user what to check when the Agent is not online", () => {
    expect(text).toMatch(/not shown as online/);
    expect(text).toMatch(/pnpm dev/);
    expect(text).toMatch(/AGENT_PORT/);
    expect(text).toMatch(/6767/);
  });
});

// ---------- 6: configuration ----------

describe("README configuration (Req 6)", () => {
  const cfg = section(/^Configuration$/);
  const cfgText = cfg.join("\n");

  it("6.2 explains each agent mode in one sentence (<=200) and marks playwright default", () => {
    const modes = entries(cfg).filter((e) => ["mock", "playwright", "debug"].includes(e.name));
    expect(modes.map((m) => m.name).sort()).toEqual(["debug", "mock", "playwright"]);
    const bad = modes.filter((m) => sentences(m.desc) !== 1 || m.desc.length > 200).map((m) => m.name);
    expect(bad).toEqual([]);
    expect(cfgText).toMatch(/`playwright` \(default\)/);
  });

  it("6.3 states virtual display, headless fallback and live stream", () => {
    const t = cfgText.replace(/\s+/g, " ");
    expect(t).toMatch(/private virtual display/);
    expect(t).toMatch(/headless/);
    expect(t).toMatch(/streams? into the Web_UI/);
  });

  it("6.4 links to .env.example and calls it authoritative", () => {
    expect(cfgText).toContain("](.env.example)");
    expect(cfgText).toMatch(/authoritative/);
  });

  it("10.5/6.6 OPENAI_API_KEY default shown empty and no real secret in README", () => {
    const row = cfg.find((l) => /^\|\s*`OPENAI_API_KEY`/.test(l)) ?? "";
    const cells = row.split("|").map((c) => c.trim());
    expect(cells[2]).toMatch(/^(empty|\(none\))$/);
    expect(readme).not.toMatch(/sk-[A-Za-z0-9_-]{16,}/);
  });
});

// ---------- 7: repository map and commands ----------

describe("README repository map and commands (Req 7)", () => {
  const dirEntries = entries(section(/^Repository Map$/));
  const cmdEntries = entries(section(/^Commands$/));
  const oneSentence = (e: { desc: string }) => sentences(e.desc) === 1 && e.desc.length <= 150;

  it("7.1 directory map has the five directories, each with one sentence <=150", () => {
    const names = dirEntries.map((e) => e.name);
    for (const d of ["apps/agent", "apps/web", "packages/core", "docs", ".kiro/specs"]) {
      expect(names).toContain(d);
    }
    expect(dirEntries.filter((e) => !oneSentence(e)).map((e) => e.name)).toEqual([]);
  });

  it("7.2 lists every root script with one sentence <=150", () => {
    const names = cmdEntries.map((e) => e.name);
    for (const s of ["dev", "dev:web", "dev:agent", "build", "test", "typecheck", "lint", "format"]) {
      expect(names).toContain(`pnpm ${s}`);
    }
    expect(cmdEntries.filter((e) => !oneSentence(e)).map((e) => e.name)).toEqual([]);
  });

  it("7.3 the test command is a root script and runs without watch mode", () => {
    const t = cmdEntries.find((e) => e.name === "pnpm test");
    expect(t).toBeDefined();
    expect(t!.desc).toMatch(/without watch mode/);
    expect(pkg.scripts.test).toBeDefined();
  });

  it("7.4 states PMH_DATA_DIR, default .pmh, and VCS exclusion", () => {
    const t = readme.replace(/\s+/g, " ");
    expect(t).toMatch(/PMH_DATA_DIR/);
    expect(t).toMatch(/\(default `\.pmh`\)/);
    expect(t).toMatch(/excluded from version control/);
  });

  it("7.5 every named directory and script exists (reports each missing name)", () => {
    const missingDirs = dirEntries.map((e) => e.name).filter((d) => !existsSync(join(root, d)));
    const missingScripts = cmdEntries
      .map((e) => e.name.replace(/^pnpm\s+/, ""))
      .filter((s) => !(s in pkg.scripts));
    expect({ missingDirs, missingScripts }).toEqual({ missingDirs: [], missingScripts: [] });
  });
});

// ---------- 8: troubleshooting ----------

describe("README troubleshooting (Req 8)", () => {
  const ts = headings.findIndex((h) => h.level === 2 && /^Troubleshooting$/.test(h.text));
  const subs = headings
    .slice(ts + 1)
    .filter((h) => h.level === 3)
    .filter((h) => {
      const next = headings.slice(ts + 1).find((x) => x.level <= 2);
      return !next || h.line < next.line;
    });
  const bodies = subs.map((h, i) => {
    const end = subs[i + 1]?.line ?? headings.slice(ts + 1).find((x) => x.level <= 2)?.line ?? lines.length;
    return { title: h.text, body: lines.slice(h.line + 1, end).join("\n") };
  });

  it("8.1 has exactly four entries covering the required cases", () => {
    expect(bodies.length).toBe(4);
    const t = bodies.map((b) => b.title);
    expect(t.some((x) => /offline/i.test(x))).toBe(true);
    expect(t.some((x) => /port/i.test(x))).toBe(true);
    expect(t.some((x) => /chromium/i.test(x))).toBe(true);
    expect(t.some((x) => /openai/i.test(x))).toBe(true);
  });

  it("8.2 each entry has a symptom and an executable fix", () => {
    const bad = bodies
      .filter((b) => !/\*\*Symptom:\*\*/.test(b.body) || !/\*\*Fix:\*\*[\s\S]*`[^`]+`/.test(b.body))
      .map((b) => b.title);
    expect(bad).toEqual([]);
  });

  it("8.3 NixOS note sets AGENT_BROWSER_PATH to a system Chrome", () => {
    const b = bodies.find((x) => /chromium/i.test(x.title))?.body ?? "";
    expect(b).toMatch(/NixOS/);
    expect(b).toMatch(/AGENT_BROWSER_PATH/);
    expect(b).toMatch(/Chrome/);
  });

  it("8.4 port entry names AGENT_PORT and a way to find the process", () => {
    const b = bodies.find((x) => /port/i.test(x.title))?.body ?? "";
    expect(b).toMatch(/AGENT_PORT/);
    expect(b).toMatch(/lsof|ss -ltnp/);
  });

  it("8.5 key entry names OPENAI_API_KEY and requires a restart", () => {
    const b = bodies.find((x) => /openai/i.test(x.title))?.body ?? "";
    expect(b).toMatch(/OPENAI_API_KEY/);
    expect(b).toMatch(/restart/i);
  });
});

// ---------- 9: docs index and consistency ----------

describe("README docs index and consistency (Req 9)", () => {
  const links: Array<{ text: string; target: string }> = [];
  for (const m of readme.matchAll(/\[([^\]]*)\]\(([^)\s]+)\)/g)) {
    links.push({ text: m[1], target: m[2] });
  }
  const relative_ = links.filter((l) => !/^([a-z][a-z0-9+.-]*:|#)/i.test(l.target));

  it("9.2/9.3 every relative link resolves (reports link text and target)", () => {
    const missing = relative_
      .filter((l) => !existsSync(resolve(root, l.target.split("#")[0])))
      .map((l) => `[${l.text}](${l.target})`);
    expect(missing).toEqual([]);
  });

  it("9.1 Docs Index links every file under docs/ plus the main design", () => {
    const docs = section(/^Documentation$/).join("\n");
    const indexed = new Set(
      [...docs.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)].map((m) => resolve(root, m[1].split("#")[0])),
    );
    const expected = [
      ...walk(join(root, "docs")),
      join(root, ".kiro/specs/pick-my-handle/design.md"),
    ];
    const missing = expected.filter((f) => !indexed.has(f)).map((f) => relative(root, f));
    expect(missing).toEqual([]);
  });

  it("9.4 safety invariants (1-10 items) match docs/architecture.md", () => {
    const readmeItems = listItems(section(/^Safety Invariants/), /^\d+\.\s+/).map(strip);
    const arch = readFileSync(join(root, "docs/architecture.md"), "utf8").split("\n");
    const start = arch.findIndex((l) => /^## Invariants/.test(l));
    const rest = arch.slice(start + 1);
    const endRel = rest.findIndex((l) => /^(---|## )/.test(l));
    const archItems = listItems(endRel < 0 ? rest : rest.slice(0, endRel), /^\d+\.\s+/).map(strip);

    expect(readmeItems.length).toBeGreaterThanOrEqual(1);
    expect(readmeItems.length).toBeLessThanOrEqual(10);
    expect(readmeItems.length).toBe(archItems.length);

    const keys: RegExp[][] = [
      [/unverified/, /available/],
      [/confirm/i, /automation/i],
      [/at most once/, /duplicate/],
      [/other two/, /unchanged/],
      [/manual/i, /platform-confirmed/],
      [/secret/i, /export/i],
      [/four/i, /exactly one/],
      [/done/, /positively confirmed/],
      [/never types/, /secret/],
      [/AUTO/, /auto-executes/],
    ];
    const mismatches: string[] = [];
    keys.forEach((res, i) => {
      for (const [name, items] of [["README", readmeItems], ["architecture.md", archItems]] as const) {
        const item = items[i] ?? "";
        for (const re of res) if (!re.test(item)) mismatches.push(`${name} #${i + 1} lacks ${re}`);
      }
    });
    expect(mismatches).toEqual([]);
  });

  it("9.5 names Playwright and lists exactly the supported AGENT_BROWSER_DRIVER values", () => {
    expect(readme).toMatch(/Playwright/);
    const para = /`AGENT_BROWSER_DRIVER` accepts[\s\S]*?\n\s*\n/.exec(readme)?.[0] ?? "";
    const listed = [...para.matchAll(/`([a-z][a-z-]*)`/g)].map((m) => m[1]);
    expect([...new Set(listed)].sort()).toEqual([...SUPPORTED_BROWSER_DRIVERS].sort());
  });
});

// ---------- 10: hygiene ----------

describe("README hygiene (Req 10.5)", () => {
  it("10.5 has a license sentence or a LICENSE file", () => {
    const sentence = /no license has been chosen/i.test(readme);
    expect(sentence || existsSync(join(root, "LICENSE"))).toBe(true);
  });
});
