import {
  AuthProvidersManageScope,
  type EnvironmentId,
  mcpServerTransportSummary,
  type ProjectId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  Link2Icon,
  MoreHorizontalIcon,
  PlusIcon,
  SearchIcon,
  UsersIcon,
} from "lucide-react";
import { useState, type MouseEvent, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { useProviderWorkspaceSnapshotRefresh } from "../chat/useProviderWorkspaceSnapshotRefresh";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { RefreshIcon } from "../ui/refresh-icon";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AgentsPanel } from "./ToolsAgentsPanel";
import { McpServerDialog } from "./McpServerDialog";
import { SettingsGroup } from "./SettingsGroup";
import { useSettingsScope } from "./SettingsScopeContext";
import { applyPendingScopedWrites, pendingScopedWritesAtom } from "./scopedSettings";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  collectSkillRows,
  displayPath,
  filterSkillRows,
  groupSkillRows,
  listMcpServerRows,
  mcpServerEnabledPatch,
  mcpServersReach,
  type McpServerRow,
  removeMcpServerPatch,
  resetMcpServerSwitchPatch,
  resetSkillPatch,
  type SkillAgent,
  skillAgents,
  type SkillGroupKind,
  type SkillRow,
  skillsDisabledPatch,
  skillRealFolder,
  skillState,
  skillSwitchMisses,
  type ToolsTab,
  writeMcpServerPatch,
} from "./toolsSettings.logic";
import { useScopedSettingsWriteAllowed, useWriteScopedServerPatch } from "./useScopedSettings";

const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];

/** Keeps a click on a control inside a row from reaching the row. */
const stopRowClick = (event: MouseEvent) => event.stopPropagation();

export interface ToolsTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  /** The project checkout's folder, where agents look for project skills. */
  readonly cwd: string | null;
  /** The environment's own settings, not the project's resolved ones. */
  readonly settings: ServerSettings;
  /** Where a change is saved: the environment or the project. */
  readonly label: string;
}

/** The one environment, and project checkout when one is chosen, that this page edits. */
function useToolsTarget(): ToolsTarget | null {
  const { scope, target, connectedEnvironments } = useSettingsScope();
  const pending = useAtomValue(pendingScopedWritesAtom);
  if (target === null) return null;
  const settings = applyPendingScopedWrites(connectedEnvironments, pending).find(
    (environment) => environment.environmentId === target.environmentId,
  )?.serverConfig?.settings;
  if (settings === undefined) return null;
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const member = isProjectScope
    ? scope.members.find(
        (candidate) =>
          candidate.environmentId === target.environmentId && candidate.id === target.projectId,
      )
    : undefined;
  return {
    environmentId: target.environmentId,
    projectId: isProjectScope ? target.projectId : null,
    cwd: member?.workspaceRoot ?? null,
    settings,
    label:
      scope.kind === "project" || scope.kind === "checkout"
        ? scope.group.displayName
        : target.label,
  };
}

/** Settings → Tools: the skills and MCP servers agents get, per environment and project. */
export function ToolsSettings({
  tab,
  onTabChange,
}: {
  readonly tab: ToolsTab;
  readonly onTabChange: (tab: ToolsTab) => void;
}) {
  const gt = useGT();
  const target = useToolsTarget();
  // Each tab puts these at the start of its own toolbar row.
  const tabs = (
    <ToggleGroup
      aria-label={gt("Tools")}
      variant="segmented"
      value={[tab]}
      onValueChange={(next) => {
        const value = next[0];
        if (value === "skills" || value === "mcp" || value === "agents") onTabChange(value);
      }}
    >
      <Toggle value="skills">
        <T>Skills</T>
      </Toggle>
      <Toggle value="mcp">
        <T>MCP servers</T>
      </Toggle>
      <Toggle value="agents">
        <T>Agents</T>
      </Toggle>
    </ToggleGroup>
  );
  return (
    <SettingsPageContainer>
      {target === null ? (
        <>
          <div className="px-3 sm:px-4">{tabs}</div>
          <p className="px-3 text-sm text-muted-foreground sm:px-4">
            <T>Connect an environment to see its tools.</T>
          </p>
        </>
      ) : tab === "mcp" ? (
        <McpServersPanel key={target.environmentId} tabs={tabs} target={target} />
      ) : tab === "agents" ? (
        <AgentsPanel key={target.environmentId} tabs={tabs} target={target} />
      ) : (
        <SkillsPanel key={target.environmentId} tabs={tabs} target={target} />
      )}
    </SettingsPageContainer>
  );
}

/** The enabled agents a list names, as "Pi" or "Pi and Kiro". */
function useAgentList() {
  const gt = useGT();
  return (agents: ReadonlyArray<SkillAgent>) => {
    const names = agents.map((agent) => agent.displayName);
    return names.length <= 1
      ? (names[0] ?? "")
      : gt("{first} and {last}", {
          first: names.slice(0, -1).join(", "),
          last: names[names.length - 1],
        });
  };
}

// ── Skills ───────────────────────────────────────────────────────────

function SkillsPanel({ tabs, target }: { tabs: ReactNode; target: ToolsTarget }) {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const agentList = useAgentList();
  const { environmentId, projectId, cwd, settings } = target;
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_PROVIDERS;
  // Asking for the project's tools makes its agents scan the checkout for project skills.
  const listed = useEnvironmentQuery(
    serverEnvironment.toolsList({
      environmentId,
      input: projectId === null ? {} : { projectId },
    }),
    m,
  );
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const write = useWriteScopedServerPatch();
  const canWrite = useScopedSettingsWriteAllowed();
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const agents = skillAgents(providers);
  const homeCwd = cwd === null ? (listed.data?.homeDirectory ?? null) : null;
  // Claude scans skills only per folder, so without a project it scans home.
  const scans = agents.flatMap((agent) => {
    const scanCwd =
      cwd ??
      (providers.find((provider) => provider.instanceId === agent.instanceId)?.skills.length === 0
        ? homeCwd
        : null);
    return scanCwd === null ? [] : [{ instanceId: agent.instanceId, cwd: scanCwd }];
  });
  const rows = collectSkillRows(providers, cwd, homeCwd);
  const links = new Map(
    (listed.data?.skillLinks ?? []).map((link) => [link.path, link.realPath] as const),
  );
  const groups = groupSkillRows(filterSkillRows(rows, query, links));
  const totals = new Map<SkillGroupKind, number>();
  for (const row of rows) totals.set(row.group, (totals.get(row.group) ?? 0) + 1);
  const ignoring = agents.filter((agent) =>
    rows.some((row) => skillSwitchMisses(row).some((miss) => miss.instanceId === agent.instanceId)),
  );

  const rescan = async () => {
    setRefreshing(true);
    await Promise.all(
      providers
        .filter((provider) => provider.enabled)
        .map((provider) => {
          const scanCwd = scans.find((scan) => scan.instanceId === provider.instanceId)?.cwd;
          return refreshProviders({
            environmentId,
            input: {
              instanceId: provider.instanceId,
              ...(scanCwd === undefined ? {} : { cwd: scanCwd }),
              fresh: true,
            },
          });
        }),
    ).finally(() => setRefreshing(false));
  };

  const setSkillDisabled = (row: SkillRow, disabled: boolean) =>
    write((current, scopeProject) =>
      skillsDisabledPatch(current, scopeProject, [row.name], disabled),
    );
  const resetSkill = (row: SkillRow) =>
    write((current, scopeProject) =>
      scopeProject === null ? null : resetSkillPatch(current, scopeProject, row.name),
    );

  const groupLabels: Record<SkillGroupKind, { title: string; hint: string }> = {
    project: { title: gt("This project"), hint: gt("Lives in this repo") },
    personal: { title: gt("Global"), hint: gt("In all your projects") },
    plugin: { title: gt("Plugins"), hint: gt("From the agents' plugins") },
    system: { title: gt("Built in"), hint: gt("Ships with the agent") },
  };
  const loading = rows.length === 0 && (refreshing || listed.isPending);

  return (
    <>
      {scans.map((scan) => (
        <WorkspaceSnapshotKeeper
          key={`${scan.instanceId}:${scan.cwd}`}
          environmentId={environmentId}
          cwd={scan.cwd}
          instanceId={scan.instanceId}
        />
      ))}
      <SettingsSection
        {...setting("tools-skills")}
        hideTitle
        variant="plain"
        className="px-3 sm:px-4"
      >
        <div className="flex flex-wrap items-center gap-2">
          {tabs}
          <InputGroup className="min-w-48 flex-1">
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              size="sm"
              placeholder={gt("Search skills…")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label={gt("Search skills")}
            />
          </InputGroup>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="outline"
                  aria-label={refreshing ? gt("Rescanning skills") : gt("Rescan skills")}
                  disabled={refreshing}
                  onClick={() => void rescan()}
                />
              }
            >
              <RefreshIcon refreshing={refreshing} />
            </TooltipTrigger>
            <TooltipPopup side="top">
              <T>Rescan skill folders</T>
            </TooltipPopup>
          </Tooltip>
        </div>
      </SettingsSection>
      {rows.length === 0 ? (
        <SettingsSection title={gt("Skills")}>
          <SettingsRow
            title={loading ? gt("Loading skills…") : gt("No skills yet")}
            description={
              loading
                ? undefined
                : gt(
                    "Agents load skills from folders like ~/.agents/skills and .claude/skills. Put one there and rescan.",
                  )
            }
          />
        </SettingsSection>
      ) : groups.length === 0 ? (
        <SettingsSection title={gt("Skills")}>
          <SettingsRow title={gt("No skills match “{query}”", { query: query.trim() })} />
        </SettingsSection>
      ) : (
        groups.map(({ group, rows: groupRows }) => (
          <section key={group} className="space-y-2.5">
            <h2 className="flex min-h-7 items-baseline gap-2 px-3 text-sm font-normal text-foreground/70 sm:px-4">
              <span className="shrink-0">
                {groupLabels[group].title} · {totals.get(group) ?? groupRows.length}
              </span>
              <span className="min-w-0 truncate text-xs text-muted-foreground">
                {groupLabels[group].hint}
              </span>
            </h2>
            <SettingsGroup>
              <ul className="divide-y divide-border/50">
                {groupRows.map((row) => {
                  const state = skillState(settings, projectId, row.name);
                  return (
                    <SkillListItem
                      key={row.name}
                      row={row}
                      agents={agents}
                      disabled={state.disabled}
                      projectOverride={state.projectOverride}
                      realFolder={skillRealFolder(row, links)}
                      canWrite={canWrite}
                      onToggle={(enabled) => setSkillDisabled(row, !enabled)}
                      onReset={() => resetSkill(row)}
                    />
                  );
                })}
              </ul>
            </SettingsGroup>
          </section>
        ))
      )}
      <p className="px-3 text-xs text-muted-foreground sm:px-4">
        {projectId === null
          ? gt(
              "Turning a skill off hides it from Claude, Codex and OpenCode on this environment, and from the composer's skill menu. Changes apply to new sessions.",
            )
          : gt(
              "Switches here apply to this project only. Reset follows the environment again. Changes apply to new sessions.",
            )}{" "}
        {ignoring.length > 0
          ? gt("{agents} can't hide one skill, so they still load skills that are off here.", {
              agents: agentList(ignoring),
            })
          : null}
      </p>
    </>
  );
}

/** Fetches one agent's scan of the project checkout, which servers send only on request. */
function WorkspaceSnapshotKeeper(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly instanceId: SkillAgent["instanceId"];
}) {
  useProviderWorkspaceSnapshotRefresh({
    environmentId: props.environmentId,
    gitCwd: props.cwd,
    instanceId: props.instanceId,
  });
  return null;
}

function SkillListItem({
  row,
  agents,
  disabled,
  projectOverride,
  realFolder,
  canWrite,
  onToggle,
  onReset,
}: {
  readonly row: SkillRow;
  readonly agents: ReadonlyArray<SkillAgent>;
  readonly disabled: boolean;
  readonly projectOverride: boolean;
  /** Where the skill's folder really lives, when the agents reach it through a link. */
  readonly realFolder: string | null;
  readonly canWrite: boolean;
  readonly onToggle: (enabled: boolean) => void;
  readonly onReset: () => void;
}) {
  const gt = useGT();
  const agentList = useAgentList();
  const lockedOff = row.disabledByProvider;
  const misses = skillSwitchMisses(row);
  const everyone =
    agents.length > 0 &&
    agents.every((agent) => row.providers.some((loads) => loads.instanceId === agent.instanceId));
  return (
    <li className="flex min-w-0 items-center gap-3 px-3 py-2 sm:px-4">
      <div className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <span
            className={cn(
              "truncate text-sm font-medium",
              (disabled || lockedOff) && "text-muted-foreground",
            )}
          >
            {row.name}
          </span>
          {realFolder === null ? null : (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span
                    role="img"
                    aria-label={gt("Linked from {folder}", { folder: displayPath(realFolder) })}
                    className="inline-flex shrink-0 text-muted-foreground"
                  />
                }
              >
                <Link2Icon className="size-3.5" />
              </TooltipTrigger>
              <TooltipPopup side="top" className="max-w-md break-all">
                {gt("Linked from {folder}", { folder: displayPath(realFolder) })}
              </TooltipPopup>
            </Tooltip>
          )}
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {lockedOff
            ? gt("Turned off in the agent's own settings.")
            : row.description || gt("No description yet.")}
        </span>
      </div>
      <span className="flex shrink-0 items-center gap-2">
        {projectOverride ? (
          <Badge variant="info" size="sm">
            <T>This project</T>
          </Badge>
        ) : null}
        {disabled && !lockedOff && misses.length > 0 ? (
          <Tooltip>
            <TooltipTrigger render={<span className="inline-flex" />}>
              <Badge variant="warning" size="sm">
                <AlertTriangleIcon aria-hidden />
                {gt("Still on in {agents}", { agents: agentList(misses) })}
              </Badge>
            </TooltipTrigger>
            <TooltipPopup side="top" className="max-w-xs">
              {gt("{agents} can't hide one skill, so its agents still load this one.", {
                agents: agentList(misses),
              })}
            </TooltipPopup>
          </Tooltip>
        ) : null}
        <span className="hidden sm:contents">
          <SkillAgentIcons row={row} agents={agents} everyone={everyone} />
        </span>
        {projectOverride ? (
          <Button size="xs" variant="ghost" onClick={onReset} disabled={!canWrite}>
            <T>Reset</T>
          </Button>
        ) : null}
        <Switch
          aria-label={gt("{name} skill", { name: row.name })}
          checked={!disabled && !lockedOff}
          disabled={!canWrite || lockedOff}
          onCheckedChange={onToggle}
        />
      </span>
    </li>
  );
}

/** Who loads a skill: one mark when every enabled agent does, otherwise their icons. */
function SkillAgentIcons({
  row,
  agents,
  everyone,
}: {
  readonly row: SkillRow;
  readonly agents: ReadonlyArray<SkillAgent>;
  readonly everyone: boolean;
}) {
  const gt = useGT();
  const agentList = useAgentList();
  const missing = agents.filter(
    (agent) => !row.providers.some((loads) => loads.instanceId === agent.instanceId),
  );
  const label = everyone
    ? gt("Available to all your agents")
    : gt("Loaded by {agents}. Not available to {missing}.", {
        agents: agentList(row.providers),
        missing: agentList(missing),
      });
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span role="img" aria-label={label} className="flex shrink-0 items-center gap-1" />}
      >
        {everyone ? (
          <UsersIcon className="size-4 text-muted-foreground" />
        ) : (
          row.providers.map((agent) => (
            <ProviderInstanceIcon
              key={agent.instanceId}
              driverKind={agent.driverKind}
              displayName={agent.displayName}
              accentColor={agent.accentColor}
              iconClassName="size-4"
            />
          ))
        )}
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

// ── MCP servers ──────────────────────────────────────────────────────

type ServerEditor =
  | { readonly mode: "add" }
  | { readonly mode: "edit"; readonly row: McpServerRow };

function McpServersPanel({ tabs, target }: { tabs: ReactNode; target: ToolsTarget }) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const agentList = useAgentList();
  const { environmentId, projectId, settings, label } = target;
  const { connectedEnvironments } = useSettingsScope();
  const write = useWriteScopedServerPatch();
  const canWriteSettings = useScopedSettingsWriteAllowed();
  const managers = useEnvironmentsWithScope(connectedEnvironments, AuthProvidersManageScope);
  const canManageServers = managers.has(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_PROVIDERS;
  const unsupported = skillAgents(providers).filter((agent) => !mcpServersReach(agent.driverKind));
  const isProjectScope = projectId !== null;
  const rows = listMcpServerRows({
    environment: settings.mcpServers,
    project:
      projectId === null ? null : (settings.projectSettingsOverrides[projectId]?.mcpServers ?? {}),
  });
  const [editor, setEditor] = useState<ServerEditor | null>(null);
  const [removing, setRemoving] = useState<McpServerRow | null>(null);

  const ownRows = isProjectScope ? rows.filter((row) => row.origin === "project") : rows;
  const inheritedRows = isProjectScope ? rows.filter((row) => row.origin !== "project") : [];
  const canEditServers = canWriteSettings && canManageServers;
  // The environment's own switch is part of the server definition.
  const canSwitchServers = isProjectScope ? canWriteSettings : canEditServers;

  const setEnabled = (row: McpServerRow, enabled: boolean) =>
    write((current, scopeProject) =>
      mcpServerEnabledPatch(current, scopeProject, row.name, enabled),
    );
  const resetSwitch = (row: McpServerRow) =>
    write((current, scopeProject) =>
      scopeProject === null ? null : resetMcpServerSwitchPatch(current, scopeProject, row.name),
    );
  const takenNames = new Set(
    (projectId === null ? Object.keys(settings.mcpServers) : ownRows.map((row) => row.name)).filter(
      (name) => editor?.mode !== "edit" || name !== editor.row.name,
    ),
  );

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4">
        {tabs}
        {canEditServers ? (
          <Button size="sm" variant="outline" onClick={() => setEditor({ mode: "add" })}>
            <PlusIcon className="size-3.5" aria-hidden />
            <T>Add server</T>
          </Button>
        ) : null}
      </div>
      <SettingsSection
        {...setting("tools-mcp-servers")}
        // The tab already says MCP servers; a project splits its own from inherited ones.
        title={isProjectScope ? gt("This project") : gt("MCP servers")}
        hideTitle={!isProjectScope}
      >
        {isProjectScope ? null : (
          <SettingsRow
            title={
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate">t3-code</span>
                <Badge variant="outline" size="sm">
                  <T>Built in</T>
                </Badge>
              </span>
            }
            description={gt("T3 Code's own tools: threads, tasks, the browser and devices.")}
            control={<Switch aria-label={gt("t3-code server")} checked disabled />}
          />
        )}
        {ownRows.length === 0 ? (
          <SettingsRow
            title={isProjectScope ? gt("No servers just for this project") : gt("No servers yet")}
            description={
              isProjectScope
                ? gt(
                    "Add one here to give only this project's agents a server, or to point a shared server at a different account.",
                  )
                : gt(
                    "Servers added here reach every agent, next to the servers each agent already loads from its own config.",
                  )
            }
          />
        ) : (
          ownRows.map((row) => (
            <McpServerSettingsRow
              key={row.name}
              row={row}
              canSwitch={canSwitchServers}
              canEdit={canEditServers}
              onEnabledChange={(enabled) => setEnabled(row, enabled)}
              onEdit={() => setEditor({ mode: "edit", row })}
              onRemove={() => setRemoving(row)}
            />
          ))
        )}
      </SettingsSection>
      {isProjectScope && inheritedRows.length > 0 ? (
        <SettingsSection title={gt("From the environment")}>
          {inheritedRows.map((row) => (
            <McpServerSettingsRow
              key={row.name}
              row={row}
              canSwitch={canSwitchServers}
              canEdit={false}
              onEnabledChange={(enabled) => setEnabled(row, enabled)}
              {...(row.origin === "project-switch" ? { onReset: () => resetSwitch(row) } : {})}
            />
          ))}
        </SettingsSection>
      ) : null}
      <p className="px-3 text-xs text-muted-foreground sm:px-4">
        {canManageServers
          ? gt(
              "Claude, Codex, Cursor, OpenCode, Grok and other ACP agents get these servers. Changes apply to new sessions. Use Restart agent session to pick them up in an open thread.",
            )
          : gt(
              "Adding or editing servers needs permission to manage providers on this environment.",
            )}{" "}
        {unsupported.length > 0
          ? gt("These servers don't reach {agents} yet.", { agents: agentList(unsupported) })
          : null}
      </p>
      {editor ? (
        <McpServerDialog
          open
          onOpenChange={(open) => {
            if (!open) setEditor(null);
          }}
          scopeLabel={label}
          initial={
            editor.mode === "edit" ? { name: editor.row.name, config: editor.row.config } : null
          }
          takenNames={takenNames}
          onSave={({ name, transport }) => {
            const previousName = editor.mode === "edit" ? editor.row.name : undefined;
            const enabled = editor.mode === "edit" ? editor.row.config.enabled : true;
            write((current, scopeProject) =>
              writeMcpServerPatch(current, scopeProject, {
                name,
                transport,
                enabled,
                previousName,
              }),
            );
            setEditor(null);
          }}
        />
      ) : null}
      <AlertDialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {gt("Remove {name}?", { name: removing?.name ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                New agent sessions stop getting this server, and its stored secrets are deleted.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                const row = removing;
                if (row) {
                  write((current, scopeProject) =>
                    removeMcpServerPatch(current, scopeProject, row.name),
                  );
                }
                setRemoving(null);
              }}
            >
              <T>Remove</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

function McpServerSettingsRow({
  row,
  canSwitch,
  canEdit,
  onEnabledChange,
  onEdit,
  onRemove,
  onReset,
}: {
  readonly row: McpServerRow;
  readonly canSwitch: boolean;
  readonly canEdit: boolean;
  readonly onEnabledChange: (enabled: boolean) => void;
  readonly onEdit?: () => void;
  readonly onRemove?: () => void;
  readonly onReset?: () => void;
}) {
  const gt = useGT();
  const transport = row.config.transport;
  return (
    <SettingsRow
      title={
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate">{row.name}</span>
          <Badge variant="outline" size="sm">
            {transport.type === "stdio"
              ? gt("Command")
              : gt("URL", { $context: "MCP server type" })}
          </Badge>
          {row.replacesEnvironment ? (
            <Badge variant="info" size="sm">
              <T>Replaces environment's</T>
            </Badge>
          ) : null}
          {row.origin === "project-switch" ? (
            <Badge variant="info" size="sm">
              {row.config.enabled ? gt("On for this project") : gt("Off for this project")}
            </Badge>
          ) : null}
        </span>
      }
      description={
        <span className="break-all font-mono">{mcpServerTransportSummary(transport)}</span>
      }
      className={cn(!row.config.enabled && "[&_h3]:text-muted-foreground")}
      control={
        // Menu items render in a portal, but React still bubbles their clicks through here.
        <span className="flex items-center gap-2" onClick={stopRowClick}>
          {onReset ? (
            <Button size="xs" variant="ghost" onClick={onReset} disabled={!canSwitch}>
              <T>Reset</T>
            </Button>
          ) : null}
          {canEdit && onEdit && onRemove ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-label={gt("{name} options", { name: row.name })}
                  />
                }
              >
                <MoreHorizontalIcon className="size-4" />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem onClick={onEdit}>
                  <T>Edit</T>
                </MenuItem>
                <MenuItem variant="destructive" onClick={onRemove}>
                  <T>Remove</T>
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : null}
          <Switch
            aria-label={gt("{name} server", { name: row.name })}
            checked={row.config.enabled}
            disabled={!canSwitch}
            onCheckedChange={onEnabledChange}
          />
        </span>
      }
    />
  );
}
