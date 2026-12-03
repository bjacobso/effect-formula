import { readFile } from "node:fs/promises";
import { builtinModules } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { rolldown } from "rolldown";
import { describe, expect, it } from "vitest";

interface ExportEntry {
  readonly types?: string;
  readonly import?: string;
}

interface PackageJson {
  readonly exports: Readonly<Record<string, ExportEntry | string>>;
}

const repoRoot = resolve(import.meta.dirname, "..");
const nodeBuiltinSet = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)]);
const NODE_BUILTIN_PATTERN = new RegExp(
  `\\bfrom\\s+["']node:|[\\s(]require\\(["'](?:node:)?(?:${builtinModules.join("|")})["']\\)`,
);

describe("browser bundle verification", () => {
  it("bundles every public entrypoint with rolldown (platform: browser) with zero Node built-ins or warnings", async () => {
    const pkg = JSON.parse(
      await readFile(resolve(repoRoot, "package.json"), "utf8"),
    ) as PackageJson;
    const entries = Object.entries(pkg.exports).filter(
      ([subpath]) => subpath !== "./node" && subpath !== "./package.json",
    );
    expect(entries.length).toBeGreaterThan(0);

    for (const [subpath, target] of entries) {
      const entry = target as ExportEntry;
      const entryFile = resolve(repoRoot, entry.import!);

      const warnings: string[] = [];
      const bundle = await rolldown({
        input: entryFile,
        platform: "browser",
        external: [/^effect(\/.*)?$/],
        onwarn: (warning) => {
          warnings.push(warning.message);
        },
      });
      try {
        const { output } = await bundle.generate({ format: "esm" });
        expect(warnings, `rolldown warnings for ${subpath}`).toEqual([]);
        const chunks = output.filter((item) => item.type === "chunk");
        expect(chunks).toHaveLength(1);

        const chunk = chunks[0]!;
        const nodeModuleIds = chunk.moduleIds.filter(
          (id) => id.startsWith("node:") || nodeBuiltinSet.has(id),
        );
        expect(nodeModuleIds, `Node built-in inputs for ${subpath}`).toEqual([]);
        const nodeImports = chunk.imports.filter(
          (imp) => imp.startsWith("node:") || nodeBuiltinSet.has(imp),
        );
        expect(nodeImports, `Node built-in imports for ${subpath}`).toEqual([]);
        expect(chunk.code, `Node built-in reference in bundle for ${subpath}`).not.toMatch(
          NODE_BUILTIN_PATTERN,
        );
        expect(chunk.code, `Buffer usage in bundle for ${subpath}`).not.toMatch(/\bBuffer\./);
      } finally {
        await bundle.close();
      }
    }
  }, 30_000);

  it("evaluates formulas in a browser bundle with no Node globals", async () => {
    const virtualEntry = resolve(repoRoot, "__virtual_browser_formula_test__.js");
    const built = await rolldown({
      input: virtualEntry,
      platform: "browser",
      plugins: [
        {
          name: "virtual-entry",
          resolveId(id) {
            if (id === virtualEntry) return id;
            return null;
          },
          load(id) {
            if (id === virtualEntry) {
              return `
import { Effect } from "effect";
import { evaluateNamedCore, toCorePlainValue } from "./dist/core.js";
import { mathPack } from "./dist/functions/math.js";
import { textPack } from "./dist/functions/text.js";
import { evaluateNamed } from "./dist/index.js";

export const run = async () => {
  const sum = toCorePlainValue(
    await Effect.runPromise(
      evaluateNamedCore('=CONCATENATE("Total: ", SUM(a, b, 12))', { a: 10, b: 20 }, {
        packs: [mathPack, textPack],
      }),
    ),
  );
  const full = toCorePlainValue(
    await Effect.runPromise(evaluateNamed("=ROUND(PI(), 2)", {})),
  );
  return { sum, full };
};
`;
            }
            return null;
          },
        },
      ],
    });
    let code: string;
    try {
      const { output } = await built.generate({ format: "iife", name: "formulaBrowserTest" });
      code = output.find((item) => item.type === "chunk")!.code;
    } finally {
      await built.close();
    }
    const api = runInNewContext(`${code}; formulaBrowserTest`, {
      Intl,
      TextEncoder,
      TextDecoder,
      URL,
      setTimeout,
      clearTimeout,
      queueMicrotask,
      structuredClone,
    }) as {
      run: () => Promise<{ sum: unknown; full: unknown }>;
    };
    const result = await api.run();
    expect(result.sum).toBe("Total: 42");
    expect(result.full).toBe(3.14);
  }, 30_000);

  it("tree-shakes unused function packs when bundling effect-formula/core with mathPack", async () => {
    const virtualEntry = resolve(repoRoot, "__virtual_formula_treeshake__.js");
    const built = await rolldown({
      input: virtualEntry,
      platform: "browser",
      external: [/^effect(\/.*)?$/],
      plugins: [
        {
          name: "virtual-entry",
          resolveId(id) {
            if (id === virtualEntry) return id;
            return null;
          },
          load(id) {
            if (id === virtualEntry) {
              return `
export { evaluateNamedCore } from "./dist/core.js";
export { mathPack } from "./dist/functions/math.js";
`;
            }
            return null;
          },
        },
      ],
    });
    try {
      const { output } = await built.generate({ format: "esm", minify: true });
      const chunk = output.find((item) => item.type === "chunk")!;
      const prefix = `${repoRoot}/`;
      const usedDistModules = Object.entries(chunk.modules)
        .filter(([file, info]) => {
          const rel = file.startsWith(prefix) ? file.slice(prefix.length) : file;
          return rel.startsWith("dist/") && info.renderedLength > 0;
        })
        .map(([file]) => (file.startsWith(prefix) ? file.slice(prefix.length) : file));
      expect(usedDistModules).not.toContain("dist/functions/finance.js");
      expect(usedDistModules).not.toContain("dist/functions/database.js");
      expect(usedDistModules).not.toContain("dist/functions/lookup.js");
    } finally {
      await built.close();
    }
  }, 30_000);
});
