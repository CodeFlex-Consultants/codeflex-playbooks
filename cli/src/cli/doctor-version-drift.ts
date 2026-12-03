import { join } from "node:path";
import { detectProject } from "../detection/index";
import { pathExists, readFileWithLimit } from "../utils/fs";
import { normalizeVersion } from "../utils/version";
import { AGENTS_MD_FILENAME } from "../constants";
import { MANAGED_SECTION_START, MANAGED_SECTION_END } from "../agents-md/markers";

/**
 * Canonical detected technology slug -> the display names that may appear for
 * that technology in hand-authored documentation. Longer/more specific names
 * are matched first so a broad alias (e.g. ".NET") never steals a claim that
 * belongs to a more specific one (e.g. "ASP.NET Core"). These are documentation
 * surface names, not technology slugs — see `codeflex-no-magic-strings`
 * (MAGIC-007): they are a configuration-style catalogue kept in one place.
 */
export const DOCTOR_VERSION_DRIFT_ALIASES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "entity-framework-core": ["Entity Framework Core", "Entity Framework", "EF Core", "EFCore", "EntityFrameworkCore"],
  "aspnet-core": ["ASP.NET Core", "ASP.NET"],
  dotnet: [".NET"],
  postgresql: ["PostgreSQL", "Postgres"],
  angular: ["Angular"],
  vitest: ["Vitest"],
  ngxs: ["NGXS"],
});

/** A single hand-authored version claim that disagrees with detection. */
export interface VersionDriftIssue {
  /** Canonical slug of the detected technology (e.g. `entity-framework-core`). */
  slug: string;
  /** The display alias that was matched in the documentation. */
  alias: string;
  /** The full version string written by hand (e.g. `10` or `10.0`). */
  claimedVersion: string;
  /** Major component of the claimed version. */
  claimedMajor: number;
  /** Major component of the version the detector resolved. */
  resolvedMajor: number;
}

/**
 * Removes the inclusive CodeFlex managed section(s) from an AGENTS.md body so
 * only hand-authored content remains. The CLI rewrites the managed section on
 * every `init`/`sync`/`update`, so version claims there are already kept in
 * sync; only text outside the markers can drift. When both markers are absent
 * the whole body is treated as hand-authored.
 */
export function stripManagedSections(content: string): string {
  let result = "";
  let cursor = 0;

  while (cursor < content.length) {
    const start = content.indexOf(MANAGED_SECTION_START, cursor);
    if (start === -1) {
      result += content.substring(cursor);
      break;
    }
    const end = content.indexOf(MANAGED_SECTION_END, start);
    result += content.substring(cursor, start);
    cursor = end === -1 ? content.length : end + MANAGED_SECTION_END.length;
  }

  return result;
}

/**
 * Maps each detected technology slug to its resolved major version. A slug that
 * resolves to more than one distinct major across scopes is marked ambiguous
 * (`major: null`) and must not be used for drift comparison.
 */
export function resolveDetectedMajors(
  technologies: readonly { name: string; version?: string }[],
): Map<string, { ambiguous: boolean; major: number | null }> {
  const majorsBySlug = new Map<string, Set<number>>();

  for (const tech of technologies) {
    if (!tech.version) continue;
    const normalized = normalizeVersion(tech.version);
    if (!normalized) continue;
    const major = Number.parseInt(normalized.split(".")[0] ?? "", 10);
    if (Number.isNaN(major)) continue;

    const set = majorsBySlug.get(tech.name) ?? new Set<number>();
    set.add(major);
    majorsBySlug.set(tech.name, set);
  }

  const resolved = new Map<string, { ambiguous: boolean; major: number | null }>();
  for (const [slug, set] of majorsBySlug) {
    if (set.size === 1) {
      const [major] = set;
      resolved.set(slug, { ambiguous: false, major: major ?? null });
    } else {
      resolved.set(slug, { ambiguous: true, major: null });
    }
  }
  return resolved;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Builds a regex that captures the version following an alias. The negative
 * lookbehind prevents a substring match (so ".NET" inside "ASP.NET" is not
 * matched as a dotnet claim), and the version group captures the full numeric
 * run so a minor-only difference ("11.0") is correctly read as major 11.
 */
function aliasVersionPattern(alias: string): RegExp {
  return new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(alias)}[ \\t=]*v?[ \\t]*(\\d+(?:\\.\\d+)*)`, "gi");
}

/**
 * Scans hand-authored content for version claims whose major disagrees with the
 * resolved detection, for technologies that have exactly one unambiguous major.
 * Equal-major claims (including minor-only differences) yield no issues.
 */
export function findVersionDrift(
  handAuthoredContent: string,
  majors: ReadonlyMap<string, { ambiguous: boolean; major: number | null }>,
): VersionDriftIssue[] {
  const issues: VersionDriftIssue[] = [];
  const seen = new Set<string>();

  for (const [slug, aliases] of Object.entries(DOCTOR_VERSION_DRIFT_ALIASES)) {
    const resolved = majors.get(slug);
    if (!resolved || resolved.ambiguous || resolved.major === null) continue;
    const resolvedMajor = resolved.major;

    for (const alias of aliases) {
      const pattern = aliasVersionPattern(alias);
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(handAuthoredContent)) !== null) {
        const claimedVersion = match[1];
        if (!claimedVersion) continue;
        const claimedMajor = Number.parseInt(claimedVersion.split(".")[0] ?? "", 10);
        if (Number.isNaN(claimedMajor) || claimedMajor === resolvedMajor) continue;

        const key = `${slug}:${claimedMajor}`;
        if (seen.has(key)) continue;
        seen.add(key);

        issues.push({ slug, alias, claimedVersion, claimedMajor, resolvedMajor });
      }
    }
  }

  return issues;
}

/**
 * Runs detection over `projectRoot` and reports hand-authored AGENTS.md version
 * claims whose major disagrees with the detector. Returns an empty list when
 * AGENTS.md does not exist. This is a read-only diagnostic: detection is
 * deterministic and offline, and nothing here mutates the repository.
 */
export async function detectAgentsMdVersionDrift(projectRoot: string): Promise<VersionDriftIssue[]> {
  const agentsMdPath = join(projectRoot, AGENTS_MD_FILENAME);
  if (!(await pathExists(agentsMdPath))) return [];

  let content: string;
  try {
    content = await readFileWithLimit(agentsMdPath);
  } catch {
    return [];
  }

  const handAuthored = stripManagedSections(content);
  if (!handAuthored.trim()) return [];

  const detection = await detectProject(projectRoot);
  const majors = resolveDetectedMajors(detection.technologies);
  return findVersionDrift(handAuthored, majors);
}
