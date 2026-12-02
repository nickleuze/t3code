import {
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderSkill,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { resolveProviderSkillSourceKind } from "@t3tools/client-runtime/providerSkills";

/*
 * Fork: the Skills and Subagents sections on upstream's Settings → Tools page.
 * Drop them when upstream ships its own.
 */

/** A path as a person reads it: the home folder as `~`. Display only. */
export function displayPath(path: string): string {
  return path.replace(/^(\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=[/\\]|$)/, "~");
}

/** The folder a linked skill really lives in, for the first of the row's files that is a link. */
export function skillRealFolder(
  row: Pick<SkillRow, "paths">,
  links: ReadonlyMap<string, string>,
): string | null {
  for (const path of row.paths) {
    const real = links.get(path);
    if (real !== undefined) return real.replace(/[/\\][^/\\]+$/, "");
  }
  return null;
}

// ── Which agents a switch reaches ───────────────────────────────────

/** Agents T3 can hide one skill from. Others still load every skill they find. */
const SKILL_SWITCH_DRIVERS: ReadonlySet<string> = new Set(["claudeAgent", "codex", "opencode"]);

const skillSwitchReaches = (driver: ProviderDriverKind) => SKILL_SWITCH_DRIVERS.has(driver);

// ── Skills ───────────────────────────────────────────────────────────

/** Where a skill lives, the groups the Skills tab shows in order. */
export type SkillGroupKind = "project" | "personal" | "plugin" | "system";

const GROUP_ORDER: ReadonlyArray<SkillGroupKind> = ["project", "personal", "plugin", "system"];

export interface SkillAgent {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind;
  readonly displayName: string;
  readonly accentColor?: string | undefined;
}

/**
 * One row of the Skills tab: every enabled agent that loads a skill of this
 * name, merged. Skills are switched by name, so same-named folders are one row.
 */
export interface SkillRow {
  readonly name: string;
  readonly description: string | undefined;
  readonly group: SkillGroupKind;
  readonly paths: ReadonlyArray<string>;
  readonly providers: ReadonlyArray<SkillAgent>;
  /** Off in every agent's own settings (e.g. Claude's `skillOverrides`). */
  readonly disabledByProvider: boolean;
}

function skillGroup(skill: ServerProviderSkill): SkillGroupKind {
  switch (resolveProviderSkillSourceKind(skill)) {
    case "project":
    case "repo":
      return "project";
    case "personal":
      return "personal";
    case "app":
      return "plugin";
    case "system":
    case "other":
      // Some agents report plugin skills with no scope; their folder is the only sign.
      return skill.scope?.trim().toLowerCase() === "plugin" ||
        skill.path.replaceAll("\\", "/").includes("/plugins/")
        ? "plugin"
        : "system";
  }
}

const isFilePath = (path: string) => path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);

export function skillAgents(providers: ReadonlyArray<ServerProvider>): ReadonlyArray<SkillAgent> {
  return providers
    .filter((provider) => provider.enabled)
    .map((provider) => ({
      instanceId: provider.instanceId,
      driverKind: provider.driver,
      displayName: provider.displayName ?? provider.instanceId,
      ...(provider.accentColor === undefined ? {} : { accentColor: provider.accentColor }),
    }));
}

/**
 * The skills every enabled agent on the environment finds, for the checkout at
 * `cwd` when given. Project skills show only once the agents scanned `cwd`.
 * Without a checkout, an agent with no machine-wide list (Claude) uses its scan
 * of `homeCwd`, minus the project skills that scan finds.
 */
export function collectSkillRows(
  providers: ReadonlyArray<ServerProvider>,
  cwd: string | null,
  homeCwd: string | null = null,
): ReadonlyArray<SkillRow> {
  const rows = new Map<
    string,
    {
      name: string;
      description: string | undefined;
      group: SkillGroupKind;
      paths: Set<string>;
      providers: Map<ProviderInstanceId, SkillAgent>;
      disabledByProvider: boolean;
    }
  >();
  const agents = new Map(skillAgents(providers).map((agent) => [agent.instanceId, agent]));
  for (const provider of providers) {
    const agent = agents.get(provider.instanceId);
    if (agent === undefined) continue;
    const scanCwd = cwd ?? (provider.skills.length === 0 ? homeCwd : null);
    const snapshot =
      scanCwd === null
        ? undefined
        : provider.workspaceSnapshots?.find((candidate) => candidate.cwd === scanCwd);
    for (const skill of snapshot?.skills ?? provider.skills) {
      const key = skill.name.trim().toLowerCase();
      if (key.length === 0) continue;
      const group = skillGroup(skill);
      if (group === "project" && (snapshot === undefined || cwd === null)) continue;
      // Pi reports a synthetic `pi:skill:<name>` id instead of a file.
      const path = isFilePath(skill.path) ? skill.path : null;
      const existing = rows.get(key);
      if (existing === undefined) {
        rows.set(key, {
          name: skill.name.trim(),
          description: skill.description ?? skill.shortDescription,
          group,
          paths: new Set(path === null ? [] : [path]),
          providers: new Map([[agent.instanceId, agent]]),
          disabledByProvider: !skill.enabled,
        });
        continue;
      }
      if (GROUP_ORDER.indexOf(group) < GROUP_ORDER.indexOf(existing.group)) existing.group = group;
      existing.description ??= skill.description ?? skill.shortDescription;
      if (path !== null) existing.paths.add(path);
      existing.providers.set(agent.instanceId, agent);
      existing.disabledByProvider &&= !skill.enabled;
    }
  }
  return [...rows.values()]
    .map((row) => ({
      ...row,
      paths: [...row.paths].toSorted(),
      providers: [...row.providers.values()].toSorted((left, right) =>
        left.displayName.localeCompare(right.displayName),
      ),
    }))
    .toSorted(
      (left, right) =>
        GROUP_ORDER.indexOf(left.group) - GROUP_ORDER.indexOf(right.group) ||
        left.name.localeCompare(right.name),
    );
}

export function groupSkillRows(
  rows: ReadonlyArray<SkillRow>,
): ReadonlyArray<{ readonly group: SkillGroupKind; readonly rows: ReadonlyArray<SkillRow> }> {
  return GROUP_ORDER.flatMap((group) => {
    const groupRows = rows.filter((row) => row.group === group);
    return groupRows.length === 0 ? [] : [{ group, rows: groupRows }];
  });
}

/** Rows whose name, description or real folder contains the query. */
export function filterSkillRows(
  rows: ReadonlyArray<SkillRow>,
  query: string,
  links: ReadonlyMap<string, string> = new Map(),
) {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return rows;
  return rows.filter(
    (row) =>
      row.name.toLowerCase().includes(needle) ||
      (row.description?.toLowerCase().includes(needle) ?? false) ||
      (skillRealFolder(row, links)?.toLowerCase().includes(needle) ?? false),
  );
}

/** Agents that load a skill but ignore its switch, so it reaches them while off. */
export function skillSwitchMisses(row: SkillRow): ReadonlyArray<SkillAgent> {
  return row.providers.filter((agent) => !skillSwitchReaches(agent.driverKind));
}

// ── Settings patches ─────────────────────────────────────────────────

type ToolsSettings = Pick<ServerSettings, "disabledSkills" | "projectSettingsOverrides">;

/**
 * One project's override entry with `key` replaced. The server replaces a
 * project's whole entry, so the rest is sent back as it is. Never `null`:
 * that deletes the entry outright, keys this client can't see included.
 */
export function projectOverridePatch(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectId: ProjectId,
  key: "disabledSkills",
  value: Readonly<Record<string, unknown>>,
): ServerSettingsPatch {
  const { [key]: _previous, ...rest } = settings.projectSettingsOverrides[projectId] ?? {};
  const next = Object.keys(value).length === 0 ? rest : { ...rest, [key]: value };
  return { projectSettingsOverrides: { [projectId]: next } } as ServerSettingsPatch;
}

function isSkillDisabled(disabledSkills: ReadonlyArray<string>, name: string): boolean {
  const lowered = name.toLowerCase();
  return disabledSkills.some((entry) => entry.toLowerCase() === lowered);
}

/** A skill's state at a scope: off, and whether a project switch decides it. */
export function skillState(
  settings: ToolsSettings,
  projectId: ProjectId | null,
  name: string,
): { readonly disabled: boolean; readonly projectOverride: boolean } {
  const environmentOff = isSkillDisabled(settings.disabledSkills, name);
  if (projectId === null) return { disabled: environmentOff, projectOverride: false };
  const switches = settings.projectSettingsOverrides[projectId]?.disabledSkills ?? {};
  const key = Object.keys(switches).find((entry) => entry.toLowerCase() === name.toLowerCase());
  return key === undefined
    ? { disabled: environmentOff, projectOverride: false }
    : { disabled: switches[key] === true, projectOverride: true };
}

/**
 * Switch skills on or off for the environment, or for one project. A project
 * switch that matches the environment is dropped, since it overrides nothing.
 */
export function skillsDisabledPatch(
  settings: ToolsSettings,
  projectId: ProjectId | null,
  names: ReadonlyArray<string>,
  disabled: boolean,
): ServerSettingsPatch {
  if (projectId === null) {
    const next = new Set(
      settings.disabledSkills.filter(
        (entry) => !names.some((name) => name.toLowerCase() === entry.toLowerCase()),
      ),
    );
    if (disabled) for (const name of names) next.add(name);
    return { disabledSkills: [...next].toSorted() };
  }
  // Null-prototype, so a skill named like an Object property is a key like any other.
  const switches: Record<string, boolean> = Object.assign(
    Object.create(null),
    settings.projectSettingsOverrides[projectId]?.disabledSkills,
  );
  for (const name of names) {
    for (const existing of Object.keys(switches)) {
      if (existing.toLowerCase() === name.toLowerCase()) delete switches[existing];
    }
    if (disabled !== isSkillDisabled(settings.disabledSkills, name)) switches[name] = disabled;
  }
  return projectOverridePatch(settings, projectId, "disabledSkills", { ...switches });
}

/** Drop a project's own switch for a skill, so it follows the environment again. */
export function resetSkillPatch(
  settings: ToolsSettings,
  projectId: ProjectId,
  name: string,
): ServerSettingsPatch | null {
  const switches = { ...settings.projectSettingsOverrides[projectId]?.disabledSkills };
  const keys = Object.keys(switches).filter((key) => key.toLowerCase() === name.toLowerCase());
  if (keys.length === 0) return null;
  for (const key of keys) delete switches[key];
  return projectOverridePatch(settings, projectId, "disabledSkills", switches);
}
