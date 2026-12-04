import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

interface PackageJson {
  name: string;
  version: string;
  homepage?: string;
  repository?: string | { url?: string };
}

function readPackageJson(): PackageJson {
  // Compiled file lives in dist/src/, package.json two levels up.
  const here = dirname(fileURLToPath(import.meta.url));
  for (const rel of ["../../package.json", "../package.json"]) {
    try {
      return JSON.parse(readFileSync(join(here, rel), "utf8")) as PackageJson;
    } catch {
      // try the next candidate
    }
  }
  return { name: "cyprus-open-data-mcp", version: "0.0.0" };
}

const pkg = readPackageJson();

export const PACKAGE_NAME = pkg.name;
export const VERSION = pkg.version;

function projectUrl(): string | undefined {
  const repo = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
  if (repo) return repo.replace(/^git\+/, "").replace(/\.git$/, "");
  return pkg.homepage?.replace(/#.*$/, "");
}

/**
 * Identifies this client to the data publishers. No email or personal data.
 * The project URL is taken from package.json "repository" (or "homepage").
 */
export const USER_AGENT = (() => {
  const url = projectUrl();
  return url ? `cyprus-open-data-mcp/${VERSION} (+${url})` : `cyprus-open-data-mcp/${VERSION}`;
})();
