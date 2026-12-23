import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const CORE_DIR = resolve(THIS_DIR, "..");
const SRC_DIR = join(CORE_DIR, "src");

function collectTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      results.push(full);
    }
  }
  return results;
}

describe("Package boundary & zero-dependency enforcement", () => {
  it("packages/core/package.json declares zero runtime dependencies", () => {
    const pkg = JSON.parse(readFileSync(join(CORE_DIR, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    expect(Object.keys(pkg.dependencies ?? {})).toEqual([]);
  });

  it("packages/core/src contains no imports of three, node built-ins, fs, or DOM globals", () => {
    const files = collectTsFiles(SRC_DIR);
    expect(files.length).toBeGreaterThan(0);

    const forbiddenPatterns: Array<{ name: string; re: RegExp }> = [
      { name: "three import", re: /from\s+["']three(?:\/[^"']*)?["']/ },
      { name: "node: built-in import", re: /from\s+["']node:[^"']+["']/ },
      { name: "fs/path/os/http import", re: /from\s+["'](?:fs|path|os|http|https|url|crypto|child_process)["']/ },
      { name: "DOM window/document/HTMLElement usage", re: /\b(?:window|document|HTMLElement|HTMLCanvasElement|WebGLRenderingContext)\b/ },
    ];

    for (const file of files) {
      const content = readFileSync(file, "utf8");
      for (const { name, re } of forbiddenPatterns) {
        expect(re.test(content), `Forbidden ${name} found in ${file}`).toBe(false);
      }
    }
  });
});
