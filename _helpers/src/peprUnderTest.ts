import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { restoreWorkspacePeprPins, rewriteWorkspacePeprPins } from "./peprPins.js";

/** Select one Pepr version for both workspace imports and all CLI invocations. */
export function preparePeprUnderTest(rootDir: string, peprPackage?: string, kfcPackage?: string) {
  const dependency = peprPackage
    ? `file:${peprPackage}`
    : execFileSync("npm", ["view", "pepr@latest", "version"], {
        cwd: rootDir,
        encoding: "utf8",
      }).trim();
  if (!peprPackage && !/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(dependency)) {
    throw new Error(`Expected an exact version from pepr@latest, received: ${dependency}`);
  }

  const originals = ["package.json", "package-lock.json"].map(name => {
    const path = join(rootDir, name);
    return { path, content: readFileSync(path) };
  });
  const restore = () => {
    originals.forEach(({ path, content }) => writeFileSync(path, content));
    restoreWorkspacePeprPins(rootDir);
  };

  try {
    rewriteWorkspacePeprPins(rootDir, dependency);
    const packages = [];
    if (kfcPackage === "kubernetes-fluent-client-0.0.0-development.tgz") {
      packages.push(kfcPackage);
    }
    execFileSync("npm", ["install", ...packages], { cwd: rootDir, stdio: "inherit" });
  } catch (error) {
    restore();
    throw error;
  }

  return { spec: peprPackage ? dependency : `pepr@${dependency}`, restore };
}
