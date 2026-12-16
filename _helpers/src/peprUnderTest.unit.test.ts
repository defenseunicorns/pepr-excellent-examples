import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { preparePeprUnderTest } from "./peprUnderTest";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn() }));

describe("preparePeprUnderTest", () => {
  let root: string;
  const read = (name: string) => readFileSync(join(root, name), "utf8");
  const write = (name: string, data: object) =>
    writeFileSync(join(root, name), JSON.stringify(data));

  beforeEach(() => {
    vi.resetAllMocks();
    root = mkdtempSync(join(tmpdir(), "pepr-under-test-"));
    write("package.json", { workspaces: ["example", "_helpers"] });
    write("package-lock.json", { lockfileVersion: 3 });
    for (const ws of ["example", "_helpers"]) {
      mkdirSync(join(root, ws));
      write(`${ws}/package.json`, { dependencies: { pepr: "1.3.0" } });
    }
    vi.mocked(execFileSync).mockImplementation((_cmd, args) => {
      if (args[0] === "view") return "2.0.9\n";
      // Observe the SDK pins at install time, before any CLI builds run.
      for (const ws of ["example", "_helpers"]) {
        expect(JSON.parse(read(`${ws}/package.json`)).dependencies.pepr).toBe("2.0.9");
      }
      write("package-lock.json", { changed: true });
      return "";
    });
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("resolves latest once and installs that exact SDK version across workspaces", () => {
    const prepared = preparePeprUnderTest(root);
    expect(prepared.spec).toBe("pepr@2.0.9");
    expect(execFileSync).toHaveBeenNthCalledWith(1, "npm", ["view", "pepr@latest", "version"], {
      cwd: root,
      encoding: "utf8",
    });
    expect(execFileSync).toHaveBeenNthCalledWith(2, "npm", ["install"], {
      cwd: root,
      stdio: "inherit",
    });
    expect(execFileSync).toHaveBeenCalledTimes(2);
  });

  it("restores the original manifests and lockfile after a local run", () => {
    const paths = [
      "package.json",
      "package-lock.json",
      "example/package.json",
      "_helpers/package.json",
    ];
    const originals = paths.map(read);
    const prepared = preparePeprUnderTest(root);
    prepared.restore();
    expect(paths.map(read)).toEqual(originals);
  });

  it("uses custom/local tarballs for SDK and CLI without querying latest", () => {
    vi.mocked(execFileSync).mockImplementation(() => {
      expect(JSON.parse(read("example/package.json")).dependencies.pepr).toBe("file:/tmp/pepr.tgz");
      expect(JSON.parse(read("_helpers/package.json")).dependencies.pepr).toBe(
        "file:/tmp/pepr.tgz",
      );
      return "";
    });
    const prepared = preparePeprUnderTest(root, "/tmp/pepr.tgz");
    expect(prepared.spec).toBe("file:/tmp/pepr.tgz");
    expect(execFileSync).toHaveBeenCalledTimes(1);
  });

  it("rolls back manifests and lockfile when installation fails", () => {
    const original = read("package-lock.json");
    vi.mocked(execFileSync).mockImplementation((_cmd, args) => {
      if (args[0] === "view") return "2.0.9";
      write("package-lock.json", { partial: true });
      throw new Error("install failed");
    });
    expect(() => preparePeprUnderTest(root)).toThrow("install failed");
    expect(read("package-lock.json")).toBe(original);
    expect(JSON.parse(read("example/package.json")).dependencies.pepr).toBe("1.3.0");
  });

  it("fails on registry errors instead of silently testing a stale pin", () => {
    vi.mocked(execFileSync).mockImplementation(() => {
      throw new Error("registry unavailable");
    });
    expect(() => preparePeprUnderTest(root)).toThrow("registry unavailable");
    expect(execFileSync).toHaveBeenCalledTimes(1);
    expect(JSON.parse(read("example/package.json")).dependencies.pepr).toBe("1.3.0");
  });

  it("rejects an unresolved tag before installing", () => {
    vi.mocked(execFileSync).mockReturnValue("latest");
    expect(() => preparePeprUnderTest(root)).toThrow("Expected an exact version");
    expect(execFileSync).toHaveBeenCalledTimes(1);
  });

  it("retains support for the development KFC package", () => {
    preparePeprUnderTest(root, undefined, "kubernetes-fluent-client-0.0.0-development.tgz");
    expect(execFileSync).toHaveBeenLastCalledWith(
      "npm",
      ["install", "kubernetes-fluent-client-0.0.0-development.tgz"],
      {
        cwd: root,
        stdio: "inherit",
      },
    );
  });
});
