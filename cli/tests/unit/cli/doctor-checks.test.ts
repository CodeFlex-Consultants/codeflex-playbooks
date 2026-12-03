import { describe, it, expect } from "vitest";
import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import {
  findOrphanedSkills,
  checkAgentsMdVersionDrift,
  DOCTOR_CHECK_VERSION_DRIFT,
  type DiagnosticFinding,
} from "../../../src/cli/doctor-checks";
import { withEmptyTempDir } from "../../helpers";
import type { EngineeringLock } from "../../../src/types/index";
import type { SkillDirectory } from "../../../src/skills/canonical-store";

// A CPM (Central Package Management) layout that resolves entity-framework-core
// to 11.0.0 via Directory.Packages.props while the .csproj PackageReference has
// no inline Version attribute.
const EF_CPM_PROPS = [
  "<Project>",
  "  <ItemGroup>",
  '    <PackageVersion Include="Microsoft.EntityFrameworkCore" Version="11.0.0" />',
  "  </ItemGroup>",
  "</Project>",
  "",
].join("\n");

const EF_CSPROJ = [
  '<Project Sdk="Microsoft.NET.Sdk">',
  "  <ItemGroup>",
  '    <PackageReference Include="Microsoft.EntityFrameworkCore" />',
  "  </ItemGroup>",
  "</Project>",
  "",
].join("\n");

const MANAGED_BLOCK = [
  "<!-- codeflex-engineering-standards:start -->",
  "managed content",
  "<!-- codeflex-engineering-standards:end -->",
  "",
].join("\n");

function agentsMdWith(handAuthored: string, includeManaged = true): string {
  return (includeManaged ? MANAGED_BLOCK : "") + handAuthored;
}

async function driftInEfCoreProject(agentsMdContent: string | null): Promise<DiagnosticFinding[]> {
  let captured: DiagnosticFinding[] = [];
  await withEmptyTempDir(async (dir) => {
    await writeFile(join(dir, "Directory.Packages.props"), EF_CPM_PROPS);
    await mkdir(join(dir, "src", "Data"), { recursive: true });
    await writeFile(join(dir, "src", "Data", "Data.csproj"), EF_CSPROJ);
    if (agentsMdContent !== null) {
      await writeFile(join(dir, "AGENTS.md"), agentsMdContent);
    }
    const findings: DiagnosticFinding[] = [];
    await checkAgentsMdVersionDrift(dir, findings);
    captured = findings;
  });
  return captured;
}

function driftFindings(findings: DiagnosticFinding[]): DiagnosticFinding[] {
  return findings.filter((f) => f.check === DOCTOR_CHECK_VERSION_DRIFT);
}


function makeLock(overrides: Partial<EngineeringLock> = {}): EngineeringLock {
  return {
    version: 1,
    resolvedAt: "2026-01-01T00:00:00.000Z",
    skills: [],
    ...overrides,
  } as EngineeringLock;
}

function makeCanonicalStore(skillIds: string[]): Map<string, SkillDirectory> {
  const store = new Map<string, SkillDirectory>();
  for (const id of skillIds) {
    store.set(id, { dirPath: `/codeflex/skills/${id}` } as SkillDirectory);
  }
  return store;
}

describe("findOrphanedSkills", () => {
  it("does not flag skills present only in lock.skills", () => {
    const lock = makeLock({ skills: ["codeflex-dotnet"] });
    const canonicalStore = makeCanonicalStore(["codeflex-dotnet"]);

    const orphaned = findOrphanedSkills(lock, canonicalStore);

    expect(orphaned).toEqual([]);
  });

  it("does not flag skills present only in lock.crossCuttingSkills", () => {
    const lock = makeLock({ skills: [], crossCuttingSkills: ["codeflex-code-craftsmanship"] });
    const canonicalStore = makeCanonicalStore(["codeflex-code-craftsmanship"]);

    const orphaned = findOrphanedSkills(lock, canonicalStore);

    expect(orphaned).toEqual([]);
  });

  it("flags skills absent from both lock.skills and lock.crossCuttingSkills", () => {
    const lock = makeLock({ skills: ["codeflex-dotnet"], crossCuttingSkills: ["codeflex-code-craftsmanship"] });
    const canonicalStore = makeCanonicalStore(["codeflex-dotnet", "codeflex-code-craftsmanship", "stale-skill"]);

    const orphaned = findOrphanedSkills(lock, canonicalStore);

    expect(orphaned).toEqual([{ id: "stale-skill", dirPath: "/codeflex/skills/stale-skill" }]);
  });
});

describe("checkAgentsMdVersionDrift", () => {
  it("warns when a hand-authored AGENTS.md understates a detected major version", async () => {
    const findings = await driftInEfCoreProject(agentsMdWith("## Key Libraries\n| EF Core 10, PostgreSQL | Angular 22 |\n"));

    const drift = driftFindings(findings);
    expect(drift).toHaveLength(1);
    expect(drift[0]?.severity).toBe("warning");
    expect(drift[0]?.message).toContain("EF Core 10");
    expect(drift[0]?.message).toContain("entity-framework-core");
  });

  it("does not warn when the hand-authored major version matches detection", async () => {
    const findings = await driftInEfCoreProject(agentsMdWith("## Key Libraries\n| EF Core 11, PostgreSQL | Angular 22 |\n"));

    expect(driftFindings(findings)).toEqual([]);
  });

  it("ignores version claims that appear only inside the managed section", async () => {
    const content =
      "<!-- codeflex-engineering-standards:start -->\nKey libraries: EF Core 10\n<!-- codeflex-engineering-standards:end -->\n## Notes\nNo version table here.\n";
    const findings = await driftInEfCoreProject(content);

    expect(driftFindings(findings)).toEqual([]);
  });

  it("does not warn on a minor-version-only difference", async () => {
    const findings = await driftInEfCoreProject(agentsMdWith("| EF Core 11.0 | Angular |\n"));

    expect(driftFindings(findings)).toEqual([]);
  });

  it("returns no findings when AGENTS.md is absent", async () => {
    const findings = await driftInEfCoreProject(null);

    expect(driftFindings(findings)).toEqual([]);
  });
});
