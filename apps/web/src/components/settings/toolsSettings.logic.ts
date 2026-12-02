import {
  type McpServerConfig,
  McpServerName,
  type McpServerProjectOverride,
  type McpServerTransport,
  type McpServerVariable,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderSkill,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { resolveProviderSkillSourceKind } from "@t3tools/client-runtime/providerSkills";
import * as Schema from "effect/Schema";

/*
 * Settings → Tools is a fork page over upstream's own tool settings and
 * `tools.list`. Drop it when upstream ships its own page.
 */

export type ToolsTab = "skills" | "mcp" | "agents";

export function validateToolsSearch(raw: Record<string, unknown>): { tab?: ToolsTab } {
  return raw.tab === "mcp" || raw.tab === "skills" || raw.tab === "agents" ? { tab: raw.tab } : {};
}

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
/** Agents that get no T3 MCP servers yet. */
const NO_MCP_SERVER_DRIVERS: ReadonlySet<string> = new Set(["pi", "muse"]);

const skillSwitchReaches = (driver: ProviderDriverKind) => SKILL_SWITCH_DRIVERS.has(driver);
export const mcpServersReach = (driver: ProviderDriverKind) => !NO_MCP_SERVER_DRIVERS.has(driver);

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

type ToolsSettings = Pick<
  ServerSettings,
  "disabledSkills" | "mcpServers" | "projectSettingsOverrides"
>;

/**
 * One project's override entry with `key` replaced. The server replaces a
 * project's whole entry, so the rest is sent back as it is. Never `null`:
 * that deletes the entry outright, keys this client can't see included.
 */
export function projectOverridePatch(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectId: ProjectId,
  key: "mcpServers" | "disabledSkills",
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

// ── MCP servers ──────────────────────────────────────────────────────

/** Where a server in the effective list comes from at the current scope. */
export type McpServerOrigin =
  /** Defined on the environment; at project scope, inherited unchanged. */
  | "environment"
  /** Added by the project, or replacing the environment's server of that name. */
  | "project"
  /** The environment's server, switched on or off for the project. */
  | "project-switch";

export interface McpServerRow {
  readonly name: string;
  readonly config: McpServerConfig;
  readonly origin: McpServerOrigin;
  /** The project replaces an environment server of the same name. */
  readonly replacesEnvironment: boolean;
}

export function listMcpServerRows(input: {
  readonly environment: Readonly<Record<string, McpServerConfig>>;
  readonly project: Readonly<Record<string, McpServerProjectOverride>> | null;
}): ReadonlyArray<McpServerRow> {
  const rows = new Map<string, McpServerRow>();
  for (const [name, config] of Object.entries(input.environment)) {
    rows.set(name, { name, config, origin: "environment", replacesEnvironment: false });
  }
  for (const [name, entry] of Object.entries(input.project ?? {})) {
    const inherited = Object.hasOwn(input.environment, name) ? input.environment[name] : undefined;
    if (entry.transport !== undefined) {
      rows.set(name, {
        name,
        config: { enabled: entry.enabled, transport: entry.transport },
        origin: "project",
        replacesEnvironment: inherited !== undefined,
      });
    } else if (inherited !== undefined) {
      rows.set(name, {
        name,
        config: { ...inherited, enabled: entry.enabled },
        origin: "project-switch",
        replacesEnvironment: false,
      });
    }
  }
  return [...rows.values()].toSorted((left, right) => left.name.localeCompare(right.name));
}

function projectServers(settings: ToolsSettings, projectId: ProjectId) {
  return { ...settings.projectSettingsOverrides[projectId]?.mcpServers };
}

/**
 * Switch an MCP server on or off for the environment, or for one project.
 * Null when there is no such server. A project's own server keeps its
 * definition. An inherited one gets a switch, or loses it when it matches the
 * environment again.
 */
export function mcpServerEnabledPatch(
  settings: ToolsSettings,
  projectId: ProjectId | null,
  name: string,
  enabled: boolean,
): ServerSettingsPatch | null {
  const inherited = Object.hasOwn(settings.mcpServers, name)
    ? settings.mcpServers[name]
    : undefined;
  if (projectId === null) {
    return inherited ? { mcpServers: { [name]: { ...inherited, enabled } } } : null;
  }
  const entries: Record<string, McpServerProjectOverride> = projectServers(settings, projectId);
  const own = Object.hasOwn(entries, name) ? entries[name] : undefined;
  if (own?.transport !== undefined) {
    entries[name] = { ...own, enabled };
  } else if (inherited === undefined) {
    return null;
  } else if (inherited.enabled === enabled) {
    delete entries[name];
  } else {
    entries[name] = { enabled };
  }
  return projectOverridePatch(settings, projectId, "mcpServers", entries);
}

/**
 * Drop a project's on/off switch for an inherited server. Null unless the
 * entry is only a switch: a server the project defines is never removed here.
 */
export function resetMcpServerSwitchPatch(
  settings: ToolsSettings,
  projectId: ProjectId,
  name: string,
): ServerSettingsPatch | null {
  const entries = projectServers(settings, projectId);
  const own = Object.hasOwn(entries, name) ? entries[name] : undefined;
  if (own === undefined || own.transport !== undefined) return null;
  delete entries[name];
  return projectOverridePatch(settings, projectId, "mcpServers", entries);
}

/**
 * Add, edit or rename a server where it is defined. An edit of a server that
 * isn't defined here returns null rather than creating one without its secrets.
 */
export function writeMcpServerPatch(
  settings: ToolsSettings,
  projectId: ProjectId | null,
  server: {
    readonly name: string;
    readonly transport: McpServerTransport;
    readonly enabled: boolean;
    readonly previousName?: string | undefined;
  },
): ServerSettingsPatch | null {
  const { name, transport, enabled, previousName } = server;
  const existing: Readonly<Record<string, { readonly transport?: McpServerTransport }>> =
    projectId === null ? settings.mcpServers : projectServers(settings, projectId);
  if (
    previousName !== undefined &&
    (!Object.hasOwn(existing, previousName) || existing[previousName]?.transport === undefined)
  ) {
    return null;
  }
  const renamed = previousName !== undefined && previousName !== name;
  if (projectId === null) {
    return {
      mcpServers: { ...(renamed ? { [previousName]: null } : {}), [name]: { enabled, transport } },
    };
  }
  const entries = projectServers(settings, projectId);
  if (renamed) delete entries[previousName];
  entries[name] = { enabled, transport };
  return projectOverridePatch(settings, projectId, "mcpServers", entries);
}

/** Remove a server defined here, with its stored secrets. Null when it isn't defined here. */
export function removeMcpServerPatch(
  settings: ToolsSettings,
  projectId: ProjectId | null,
  name: string,
): ServerSettingsPatch | null {
  if (projectId === null) {
    return Object.hasOwn(settings.mcpServers, name) ? { mcpServers: { [name]: null } } : null;
  }
  const entries = projectServers(settings, projectId);
  if (!Object.hasOwn(entries, name) || entries[name]?.transport === undefined) return null;
  delete entries[name];
  return projectOverridePatch(settings, projectId, "mcpServers", entries);
}

// ── Server editor draft ────────────────────────────────────────────

export interface McpVariableDraft {
  readonly id: string;
  readonly name: string;
  readonly value: string;
  readonly sensitive: boolean;
  /** A stored secret the user has not replaced. */
  readonly stored: boolean;
  /** The variable name its stored secret was saved under, kept through renames and toggles. */
  readonly storedName?: string;
}

export interface McpServerDraft {
  readonly name: string;
  readonly type: McpServerTransport["type"];
  readonly command: string;
  readonly args: string;
  readonly url: string;
  readonly env: ReadonlyArray<McpVariableDraft>;
  readonly headers: ReadonlyArray<McpVariableDraft>;
}

let variableDraftId = 0;
export const nextMcpVariableDraftId = () => `mcp-var-${variableDraftId++}`;

const variableDrafts = (variables: ReadonlyArray<McpServerVariable>) =>
  variables.map((variable) => ({
    id: nextMcpVariableDraftId(),
    name: variable.name,
    value: variable.valueRedacted ? "" : variable.value,
    sensitive: variable.sensitive,
    stored: variable.valueRedacted === true,
    ...(variable.valueRedacted ? { storedName: variable.name } : {}),
  }));

export const EMPTY_MCP_SERVER_DRAFT: McpServerDraft = {
  name: "",
  type: "stdio",
  command: "",
  args: "",
  url: "",
  env: [],
  headers: [],
};

export function mcpServerDraftFrom(name: string, config: McpServerConfig): McpServerDraft {
  const transport = config.transport;
  return transport.type === "stdio"
    ? {
        ...EMPTY_MCP_SERVER_DRAFT,
        name,
        type: "stdio",
        command: transport.command,
        args: formatArgs(transport.args),
        env: variableDrafts(transport.env),
      }
    : {
        ...EMPTY_MCP_SERVER_DRAFT,
        name,
        type: "http",
        url: transport.url,
        headers: variableDrafts(transport.headers),
      };
}

/** Arguments on one line; an argument with whitespace or quotes is double-quoted. */
function formatArgs(args: ReadonlyArray<string>): string {
  return args
    .map((arg) =>
      arg.length === 0 || /[\s"'\\]/.test(arg) ? `"${arg.replaceAll(/(["\\])/g, "\\$1")}"` : arg,
    )
    .join(" ");
}

/** Split an argument line on whitespace, honoring single and double quotes. */
function parseArgs(line: string): ReadonlyArray<string> {
  const args: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let started = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index]!;
    if (quote !== null) {
      if (char === quote) quote = null;
      else if (char === "\\" && quote === '"' && index + 1 < line.length) current += line[++index];
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) args.push(current);
      current = "";
      started = false;
    } else {
      current += char;
      started = true;
    }
  }
  if (started) args.push(current);
  return args;
}

/**
 * A stored secret the user did not replace goes back redacted. After a rename,
 * `storedAs` tells the server where the secret was saved so it moves along.
 */
function variablesFromDrafts(
  drafts: ReadonlyArray<McpVariableDraft>,
  server: { readonly name: string; readonly storedName: string | null },
): McpServerVariable[] {
  return drafts.flatMap((draft) => {
    const name = draft.name.trim();
    if (name.length === 0) return [];
    if (draft.sensitive && draft.stored && draft.value.length === 0) {
      const storedName = draft.storedName ?? name;
      const renamed = server.storedName !== null && server.storedName !== server.name;
      return [
        {
          name,
          value: "",
          sensitive: true,
          valueRedacted: true,
          ...(renamed || storedName !== name
            ? { storedAs: { server: server.storedName ?? server.name, variable: storedName } }
            : {}),
        },
      ];
    }
    return [{ name, value: draft.value, sensitive: draft.sensitive }];
  });
}

export type McpServerDraftError = "name" | "reserved" | "taken" | "command" | "url" | "blank-name";

export type McpServerDraftResult =
  | { readonly ok: true; readonly name: string; readonly transport: McpServerTransport }
  | { readonly ok: false; readonly error: McpServerDraftError };

const isMcpServerName = Schema.is(McpServerName);

/** `storedName` is the server's saved name when editing, so renames keep its secrets. */
export function mcpServerFromDraft(
  draft: McpServerDraft,
  takenNames: ReadonlySet<string>,
  storedName: string | null = null,
): McpServerDraftResult {
  const name = draft.name.trim();
  if (name === "t3-code" || name === "t3-code-direct") return { ok: false, error: "reserved" };
  if (!isMcpServerName(name)) return { ok: false, error: "name" };
  if (takenNames.has(name)) return { ok: false, error: "taken" };
  const variables = draft.type === "stdio" ? draft.env : draft.headers;
  // A row with a value or a stored secret but no name would silently drop that value.
  if (
    variables.some(
      (variable) =>
        variable.name.trim().length === 0 && (variable.value.length > 0 || variable.stored),
    )
  ) {
    return { ok: false, error: "blank-name" };
  }
  if (draft.type === "stdio") {
    const command = draft.command.trim();
    if (command.length === 0) return { ok: false, error: "command" };
    return {
      ok: true,
      name,
      transport: {
        type: "stdio",
        command,
        args: [...parseArgs(draft.args)],
        env: variablesFromDrafts(draft.env, { name, storedName }),
      },
    };
  }
  const url = draft.url.trim();
  if (!/^https?:\/\/\S+$/i.test(url)) return { ok: false, error: "url" };
  return {
    ok: true,
    name,
    transport: {
      type: "http",
      url,
      headers: variablesFromDrafts(draft.headers, { name, storedName }),
    },
  };
}

/**
 * Read the JSON snippet MCP vendors publish (`{"mcpServers": {...}}`, a bare
 * `{"name": {...}}` map, or one server object) into a draft. Values in `env`
 * and `headers` are marked sensitive, since that is where keys go.
 */
export function parseMcpServerJson(text: string): McpServerDraft | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  let record = parsed as Record<string, unknown>;
  for (const key of ["mcpServers", "servers", "mcp"]) {
    const nested = record[key];
    if (typeof nested === "object" && nested !== null && !Array.isArray(nested)) {
      record = nested as Record<string, unknown>;
      break;
    }
  }
  const transportValue = (value: unknown) =>
    typeof value === "string" || (Array.isArray(value) && typeof value[0] === "string");
  // A server has a string transport field. A map entry named `command` or `url` is a name.
  const isServer = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    ["command", "url", "serverUrl", "httpUrl"].some((key) =>
      transportValue((value as Record<string, unknown>)[key]),
    );
  const [name, server] = isServer(record)
    ? ["", record]
    : (Object.entries(record).find(([, value]) => isServer(value)) ?? ["", undefined]);
  if (server === undefined || !isServer(server)) return null;
  // Only string values are variables: an object or array value can't be sent as one.
  const toVariables = (value: unknown): McpVariableDraft[] =>
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? Object.entries(value as Record<string, unknown>).flatMap(([key, entry]) =>
          typeof entry === "string" || typeof entry === "number" || typeof entry === "boolean"
            ? [
                {
                  id: nextMcpVariableDraftId(),
                  name: key,
                  value: String(entry),
                  sensitive: true,
                  stored: false,
                },
              ]
            : [],
        )
      : [];
  const url = server.url ?? server.serverUrl ?? server.httpUrl;
  if (typeof url === "string") {
    return {
      ...EMPTY_MCP_SERVER_DRAFT,
      name: name.toLowerCase(),
      type: "http",
      url,
      headers: toVariables(server.headers),
    };
  }
  const commandValue = server.command;
  const commandParts = Array.isArray(commandValue)
    ? commandValue.filter((part): part is string => typeof part === "string")
    : typeof commandValue === "string"
      ? [commandValue]
      : [];
  const [command = "", ...commandArgs] = commandParts;
  const args = Array.isArray(server.args)
    ? server.args.filter((arg): arg is string => typeof arg === "string")
    : [];
  return {
    ...EMPTY_MCP_SERVER_DRAFT,
    name: name.toLowerCase(),
    type: "stdio",
    command,
    args: formatArgs([...commandArgs, ...args]),
    env: toVariables(server.env ?? server.environment),
  };
}
