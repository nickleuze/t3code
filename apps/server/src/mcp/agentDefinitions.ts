import * as NodeOS from "node:os";

import type {
  AgentDefinition,
  AgentDefinitionFolder,
  AgentDefinitionHarness,
  AgentToolsSkillLink,
  ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { parse as parseYaml } from "yaml";

/*
 * Read-only listing for the fork's Settings → Tools page: the subagent files
 * each agent reads, and where linked skill files really live. Folders follow
 * each agent's docs: Claude Code (`agents/**.md`), Codex (`agents/*.toml`) and
 * Pi's pi-subagents extension (`~/.pi/agent/agents`, `~/.agents`, `.pi/agents`).
 */

const MAX_FILES_PER_FOLDER = 200;

export function agentDefinitionFolders(
  path: Path.Path,
  input: {
    readonly home: string;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly cwd?: string | undefined;
  },
): ReadonlyArray<AgentDefinitionFolder> {
  const dir = (value: string | undefined, fallback: string) => {
    const trimmed = value?.trim();
    return trimmed ? path.resolve(trimmed) : fallback;
  };
  const claudeHome = dir(input.env.CLAUDE_CONFIG_DIR, path.join(input.home, ".claude"));
  const codexHome = dir(input.env.CODEX_HOME, path.join(input.home, ".codex"));
  const piHome = dir(input.env.PI_CODING_AGENT_DIR, path.join(input.home, ".pi", "agent"));
  const folders: AgentDefinitionFolder[] = [];
  if (input.cwd !== undefined) {
    const cwd = input.cwd;
    folders.push(
      { harness: "claude", scope: "project", path: path.join(cwd, ".claude", "agents") },
      { harness: "codex", scope: "project", path: path.join(cwd, ".codex", "agents") },
      { harness: "pi", scope: "project", path: path.join(cwd, ".pi", "agents") },
      { harness: "pi", scope: "project", path: path.join(cwd, ".agents") },
    );
  }
  folders.push(
    { harness: "claude", scope: "global", path: path.join(claudeHome, "agents") },
    { harness: "codex", scope: "global", path: path.join(codexHome, "agents") },
    { harness: "pi", scope: "global", path: path.join(piHome, "agents") },
    { harness: "pi", scope: "global", path: path.join(input.home, ".agents") },
  );
  return folders;
}

const textValue = (value: unknown): string | undefined => {
  if (typeof value === "string") return value.trim() || undefined;
  if (Array.isArray(value)) {
    const parts = value.filter((part): part is string => typeof part === "string");
    return parts.length === 0 ? undefined : parts.join(", ");
  }
  return undefined;
};

/**
 * The front matter of a Markdown agent file, or an empty record. Agents accept
 * unquoted values with `: ` in them, which YAML rejects, so those files are
 * read line by line instead.
 */
function markdownAgentFields(contents: string): Record<string, unknown> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(contents);
  if (match === null) return {};
  const frontMatter = match[1] ?? "";
  try {
    const parsed: unknown = parseYaml(frontMatter);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    const fields: Record<string, unknown> = {};
    for (const line of frontMatter.split(/\r?\n/)) {
      const field = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
      if (field?.[1] !== undefined && field[2] !== undefined) fields[field[1]] = field[2].trim();
    }
    return fields;
  }
}

/**
 * Top-level string keys of a Codex agent file. Only the keys the list shows
 * are read, so this is not a TOML parser: tables and multi-line strings stop it.
 */
export function tomlAgentFields(contents: string): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const line of contents.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) break;
    const match = /^([A-Za-z_][\w-]*)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\s*(?:#.*)?$/.exec(
      trimmed,
    );
    if (match === null) continue;
    const [, key, basic, literal] = match;
    if (key === undefined) continue;
    fields[key] =
      basic !== undefined ? basic.replaceAll(/\\(["\\])/g, "$1").replaceAll("\\n", "\n") : literal;
  }
  return fields;
}

function definitionFrom(
  folder: AgentDefinitionFolder,
  file: string,
  fileName: string,
  contents: string,
  realPath: string,
): AgentDefinition {
  const fields =
    folder.harness === "codex" ? tomlAgentFields(contents) : markdownAgentFields(contents);
  const description = textValue(fields.description);
  const effort = textValue(fields.model_reasoning_effort) ?? textValue(fields.thinking);
  const baseModel = textValue(fields.model);
  const model =
    baseModel !== undefined && effort !== undefined
      ? `${baseModel} · ${effort}`
      : (baseModel ?? effort);
  const tools = textValue(fields.tools);
  return {
    harness: folder.harness,
    scope: folder.scope,
    name: textValue(fields.name) ?? fileName.replace(/\.(md|toml)$/i, ""),
    ...(description === undefined ? {} : { description }),
    ...(model === undefined ? {} : { model }),
    ...(tools === undefined ? {} : { tools }),
    path: file,
    ...(realPath === file ? {} : { realPath }),
  };
}

const isDefinitionFile = (harness: AgentDefinitionHarness, name: string) =>
  harness === "codex" ? name.toLowerCase().endsWith(".toml") : name.toLowerCase().endsWith(".md");

/** Every definition in the folders that exist; a missing or unreadable file is skipped. */
export const listAgentDefinitions = Effect.fnUntraced(function* (
  folders: ReadonlyArray<AgentDefinitionFolder>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const perFolder = yield* Effect.forEach(
    folders,
    (folder) =>
      Effect.gen(function* () {
        // Claude also reads subfolders; Codex and Pi read only the folder itself.
        const names = yield* fileSystem
          .readDirectory(folder.path, { recursive: folder.harness === "claude" })
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
        const files = names
          .filter((name) => isDefinitionFile(folder.harness, name))
          .toSorted()
          .slice(0, MAX_FILES_PER_FOLDER);
        return yield* Effect.forEach(files, (name) => {
          const file = path.join(folder.path, name);
          return Effect.all([fileSystem.readFileString(file), fileSystem.realPath(file)]).pipe(
            Effect.map(([contents, realPath]) => [
              definitionFrom(folder, file, path.basename(name), contents, realPath),
            ]),
            Effect.orElseSucceed((): AgentDefinition[] => []),
          );
        });
      }),
    { concurrency: 4 },
  );
  return perFolder.flat(2);
});

/** The skill files whose real location differs from where the agent found them. */
export const resolveSkillLinks = Effect.fnUntraced(function* (paths: ReadonlyArray<string>) {
  const fileSystem = yield* FileSystem.FileSystem;
  const links = yield* Effect.forEach(
    [...new Set(paths)],
    (path) =>
      fileSystem.realPath(path).pipe(
        Effect.map((realPath): AgentToolsSkillLink[] =>
          realPath === path ? [] : [{ path, realPath }],
        ),
        Effect.orElseSucceed((): AgentToolsSkillLink[] => []),
      ),
    { concurrency: 16 },
  );
  return links.flat();
});

/** What Settings → Tools adds to `tools.list`: linked skills and the agents' definition files. */
export const toolsListExtras = Effect.fnUntraced(function* (input: {
  readonly cwd: string | undefined;
  readonly providers: ReadonlyArray<ServerProvider>;
}) {
  const path = yield* Path.Path;
  const home = NodeOS.homedir();
  const skillPaths = input.providers.flatMap((provider) => {
    // Claude lists no skills machine-wide. Without a project, its scan of home stands in.
    const scanCwd = input.cwd ?? (provider.skills.length === 0 ? home : undefined);
    const snapshot = provider.workspaceSnapshots?.find((candidate) => candidate.cwd === scanCwd);
    return (snapshot?.skills ?? provider.skills)
      .map((skill) => skill.path)
      .filter((skillPath) => path.isAbsolute(skillPath));
  });
  const agentFolders = agentDefinitionFolders(path, {
    home,
    env: process.env,
    cwd: input.cwd,
  });
  const [skillLinks, agents] = yield* Effect.all(
    [resolveSkillLinks(skillPaths), listAgentDefinitions(agentFolders)],
    { concurrency: 2 },
  );
  return { skillLinks, agents, agentFolders: [...agentFolders], homeDirectory: home };
});
