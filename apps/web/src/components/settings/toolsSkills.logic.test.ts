import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProjectId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  collectSkillRows,
  displayPath,
  filterSkillRows,
  projectOverridePatch,
  type SkillRow,
  skillRealFolder,
  skillsDisabledPatch,
  skillState,
} from "./toolsSkills.logic";

const project = "project-1" as ProjectId;

function settings(patch: Partial<ServerSettings>): ServerSettings {
  return { ...DEFAULT_SERVER_SETTINGS, ...patch };
}

describe("project overrides", () => {
  it("keeps the project's other overrides and never deletes the entry", () => {
    const current = settings({
      projectSettingsOverrides: {
        [project]: { defaultAutoPull: true, disabledSkills: { a: true } },
      },
    });
    expect(projectOverridePatch(current, project, "disabledSkills", {})).toEqual({
      projectSettingsOverrides: { [project]: { defaultAutoPull: true } },
    });
  });

  it("drops a project skill switch that matches the environment", () => {
    const current = settings({
      disabledSkills: ["blender"],
      projectSettingsOverrides: { [project]: { disabledSkills: { Blender: false } } },
    });
    expect(skillState(current, project, "blender")).toEqual({
      disabled: false,
      projectOverride: true,
    });
    expect(skillsDisabledPatch(current, project, ["blender"], true)).toEqual({
      projectSettingsOverrides: { [project]: {} },
    });
  });
});

describe("skill sources", () => {
  const row: SkillRow = {
    name: "solidcraft",
    description: "CAD",
    group: "personal",
    paths: ["/Users/nick/.claude/skills/solidcraft/SKILL.md"],
    providers: [],
    disabledByProvider: false,
  };
  const links = new Map([
    [row.paths[0]!, "/Users/nick/Projects/systems/agentic-setup/skills/solidcraft/SKILL.md"],
  ]);

  it("shows the real folder of a linked skill and finds it by that folder", () => {
    expect(displayPath(skillRealFolder(row, links)!)).toBe(
      "~/Projects/systems/agentic-setup/skills/solidcraft",
    );
    expect(filterSkillRows([row], "agentic-setup", links)).toEqual([row]);
    expect(filterSkillRows([row], "agentic-setup")).toEqual([]);
  });
});

describe("skill rows without a project", () => {
  const skill = (name: string, scope: string, path: string) => ({
    name,
    scope,
    path,
    enabled: true,
  });
  const provider = (
    instanceId: string,
    skills: ServerProvider["skills"],
    workspaceSnapshots?: ServerProvider["workspaceSnapshots"],
  ): ServerProvider => ({
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(instanceId),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills,
    ...(workspaceSnapshots === undefined ? {} : { workspaceSnapshots }),
  });
  const home = "/Users/nick";
  const providers = [
    provider("codex", [skill("calendar", "user", `${home}/.agents/skills/calendar/SKILL.md`)]),
    provider(
      "claudeAgent",
      [],
      [
        {
          cwd: home,
          checkedAt: "2026-01-01T00:00:00.000Z",
          slashCommands: [],
          skills: [
            skill("calendar", "user", `${home}/.claude/skills/calendar/SKILL.md`),
            skill("home-notes", "project", `${home}/.claude/skills/home-notes/SKILL.md`),
          ],
        },
      ],
    ),
  ];

  it("lists Claude's user skills from its scan of home, without that scan's project skills", () => {
    const rows = collectSkillRows(providers, null, home);
    expect(rows.map((row) => [row.name, row.providers.map((agent) => agent.instanceId)])).toEqual([
      ["calendar", ["claudeAgent", "codex"]],
    ]);
    expect(collectSkillRows(providers, null).map((row) => row.providers.length)).toEqual([1]);
  });
});
