import {
  type EnvironmentId,
  type ProjectId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages } from "gt-react";
import { AlertTriangleIcon, Link2Icon, SearchIcon, UsersIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { useProviderWorkspaceSnapshotRefresh } from "../chat/useProviderWorkspaceSnapshotRefresh";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { RefreshIcon } from "../ui/refresh-icon";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AgentsPanel } from "./ToolsAgentsPanel";
import { SettingsGroup } from "./SettingsGroup";
import { useSettingsScope } from "./SettingsScopeContext";
import { applyPendingScopedWrites, pendingScopedWritesAtom } from "./scopedSettings";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  collectSkillRows,
  displayPath,
  filterSkillRows,
  groupSkillRows,
  resetSkillPatch,
  type SkillAgent,
  skillAgents,
  type SkillGroupKind,
  type SkillRow,
  skillsDisabledPatch,
  skillRealFolder,
  skillState,
  skillSwitchMisses,
} from "./toolsSkills.logic";
import { useScopedSettingsWriteAllowed, useWriteScopedServerPatch } from "./useScopedSettings";

const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];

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

/** Fork: the skills and subagents sections under upstream's MCP servers on Settings → Tools. */
export function ForkToolsSections() {
  const target = useToolsTarget();
  if (target === null) return null;
  return (
    <>
      <SkillsPanel key={`skills:${target.environmentId}`} target={target} />
      <AgentsPanel key={`agents:${target.environmentId}`} target={target} />
    </>
  );
}

/** The enabled agents a list names, as "Pi" or "Pi and Kiro". */
function useAgentList() {
  const gt = useGT();
  return (agents: ReadonlyArray<SkillAgent>) => {
    const names = agents.map((agent) => agent.displayName);
    return names.length <= 1
      ? (names[0] ?? "")
      : gt`${{ first: names.slice(0, -1).join(", ") }} and ${{ last: names[names.length - 1] }}`;
  };
}

// ── Skills ───────────────────────────────────────────────────────────

function SkillsPanel({ target }: { target: ToolsTarget }) {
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
    project: { title: gt`This project`, hint: gt`Lives in this repo` },
    personal: { title: gt`Global`, hint: gt`In all your projects` },
    plugin: { title: gt`Plugins`, hint: gt`From the agents' plugins` },
    system: { title: gt`Built in`, hint: gt`Ships with the agent` },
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
        title={gt`Skills`}
        variant="plain"
        className="px-3 sm:px-4"
      >
        <div className="flex flex-wrap items-center gap-2">
          <InputGroup className="min-w-48 flex-1">
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              size="sm"
              placeholder={gt`Search skills…`}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label={gt`Search skills`}
            />
          </InputGroup>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="outline"
                  aria-label={refreshing ? gt`Rescanning skills` : gt`Rescan skills`}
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
        <SettingsSection title={gt`Skills`}>
          <SettingsRow
            title={loading ? gt`Loading skills…` : gt`No skills yet`}
            description={
              loading
                ? undefined
                : gt`Agents load skills from folders like ~/.agents/skills and .claude/skills. Put one there and rescan.`
            }
          />
        </SettingsSection>
      ) : groups.length === 0 ? (
        <SettingsSection title={gt`Skills`}>
          <SettingsRow title={gt`No skills match “${{ query: query.trim() }}”`} />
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
          ? gt`Turning a skill off hides it from Claude, Codex and OpenCode on this environment, and from the composer's skill menu. Changes apply to new sessions.`
          : gt`Switches here apply to this project only. Reset follows the environment again. Changes apply to new sessions.`}{" "}
        {ignoring.length > 0
          ? gt`${{ agents: agentList(ignoring) }} can't hide one skill, so they still load skills that are off here.`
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
                    aria-label={gt`Linked from ${{ folder: displayPath(realFolder) }}`}
                    className="inline-flex shrink-0 text-muted-foreground"
                  />
                }
              >
                <Link2Icon className="size-3.5" />
              </TooltipTrigger>
              <TooltipPopup side="top" className="max-w-md break-all">
                {gt`Linked from ${{ folder: displayPath(realFolder) }}`}
              </TooltipPopup>
            </Tooltip>
          )}
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {lockedOff
            ? gt`Turned off in the agent's own settings.`
            : row.description || gt`No description yet.`}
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
                {gt`Still on in ${{ agents: agentList(misses) }}`}
              </Badge>
            </TooltipTrigger>
            <TooltipPopup side="top" className="max-w-xs">
              {gt`${{ agents: agentList(misses) }} can't hide one skill, so its agents still load this one.`}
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
          aria-label={gt`${{ name: row.name }} skill`}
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
    ? gt`Available to all your agents`
    : gt`Loaded by ${{ agents: agentList(row.providers) }}. Not available to ${{ missing: agentList(missing) }}.`;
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
