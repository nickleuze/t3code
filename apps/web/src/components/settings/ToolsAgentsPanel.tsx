import {
  type AgentDefinition,
  type AgentDefinitionHarness,
  ProviderDriverKind,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { SearchIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Badge } from "../ui/badge";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { displayPath } from "./toolsSettings.logic";
import type { ToolsTarget } from "./ToolsSettings";

const HARNESSES: ReadonlyArray<{
  readonly harness: AgentDefinitionHarness;
  readonly label: string;
  readonly driverKind: ProviderDriverKind;
}> = [
  { harness: "claude", label: "Claude", driverKind: ProviderDriverKind.make("claudeAgent") },
  { harness: "codex", label: "Codex", driverKind: ProviderDriverKind.make("codex") },
  { harness: "pi", label: "Pi", driverKind: ProviderDriverKind.make("pi") },
];

/** Settings → Tools → Agents: the subagent files each agent reads. Read-only. */
export function AgentsPanel({ tabs, target }: { tabs: ReactNode; target: ToolsTarget }) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, projectId, cwd } = target;
  const listed = useEnvironmentQuery(
    serverEnvironment.toolsList({
      environmentId,
      input: projectId === null ? {} : { projectId },
    }),
    m,
  );
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const agents = (listed.data?.agents ?? []).filter(
    (agent) =>
      needle.length === 0 ||
      agent.name.toLowerCase().includes(needle) ||
      (agent.description?.toLowerCase().includes(needle) ?? false),
  );
  const folders = listed.data?.agentFolders;

  return (
    <>
      <SettingsSection hideTitle variant="plain" title={gt("Agents")} className="px-3 sm:px-4">
        <div className="flex flex-wrap items-center gap-2">
          {tabs}
          <InputGroup className="min-w-48 flex-1">
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              size="sm"
              placeholder={gt("Search agents…")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label={gt("Search agents")}
            />
          </InputGroup>
        </div>
      </SettingsSection>
      {folders === undefined ? (
        <SettingsSection title={gt("Agents")}>
          <SettingsRow
            title={
              listed.isPending
                ? gt("Loading agents…")
                : gt("Update T3 Code on this environment to list its agents.")
            }
          />
        </SettingsSection>
      ) : (
        HARNESSES.map(({ harness, label, driverKind }) => {
          const own = agents.filter((agent) => agent.harness === harness);
          const paths = folders
            .filter((folder) => folder.harness === harness)
            .map((folder) =>
              cwd !== null && folder.path.startsWith(`${cwd}/`)
                ? folder.path.slice(cwd.length + 1)
                : displayPath(folder.path),
            );
          return (
            <section key={harness} className="space-y-2.5">
              <h2 className="flex min-h-7 items-center gap-2 px-3 text-sm font-normal text-foreground/70 sm:px-4">
                <ProviderInstanceIcon
                  driverKind={driverKind}
                  displayName={label}
                  iconClassName="size-4"
                />
                <span className="shrink-0">
                  {label} · {own.length}
                </span>
                <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
                  {paths.join(", ")}
                </span>
              </h2>
              <SettingsGroup>
                {own.length === 0 ? (
                  <p className="px-3 py-2.5 text-xs text-muted-foreground sm:px-4">
                    {needle.length > 0
                      ? gt("No matching agents.")
                      : harness === "codex"
                        ? gt("No custom agents. Codex reads one TOML file per agent.")
                        : harness === "pi"
                          ? gt("No agents. Pi reads them through its pi-subagents extension.")
                          : gt("No custom agents.")}
                  </p>
                ) : (
                  <ul className="divide-y divide-border/50">
                    {own.map((agent) => (
                      <AgentRow key={agent.path} agent={agent} />
                    ))}
                  </ul>
                )}
              </SettingsGroup>
            </section>
          );
        })
      )}
      <p className="px-3 text-xs text-muted-foreground sm:px-4">
        <T>
          Read-only. T3 Code lists these files; each agent loads them itself. A project's agents
          show when a project is selected above.
        </T>
      </p>
    </>
  );
}

function AgentRow({ agent }: { agent: AgentDefinition }) {
  const gt = useGT();
  return (
    <li>
      <Tooltip>
        <TooltipTrigger
          render={
            <div
              tabIndex={0}
              className="flex min-w-0 items-center gap-3 px-3 py-2 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-4"
            />
          }
        >
          <div className="min-w-0 flex-1">
            <span className="block truncate font-mono text-sm font-medium">{agent.name}</span>
            <span className="block truncate text-xs text-muted-foreground">
              {agent.description ?? gt("No description.")}
            </span>
          </div>
          <span className="flex shrink-0 items-center gap-1.5">
            {agent.scope === "project" ? (
              <Badge variant="info" size="sm">
                <T>This project</T>
              </Badge>
            ) : null}
            {agent.model === undefined ? null : (
              <Badge variant="outline" size="sm">
                {agent.model}
              </Badge>
            )}
          </span>
        </TooltipTrigger>
        <TooltipPopup side="top" className="max-w-md break-all">
          <span className="block font-mono">{displayPath(agent.path)}</span>
          {agent.realPath === undefined ? null : (
            <span className="block">
              {gt("Linked from {path}", { path: displayPath(agent.realPath) })}
            </span>
          )}
          {agent.tools === undefined ? null : (
            <span className="block">{gt("Tools: {tools}", { tools: agent.tools })}</span>
          )}
        </TooltipPopup>
      </Tooltip>
    </li>
  );
}
