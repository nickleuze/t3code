import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  agentDefinitionFolders,
  listAgentDefinitions,
  resolveSkillLinks,
  tomlAgentFields,
} from "./agentDefinitions.ts";

const write = Effect.fn(function* (file: string, contents: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.dirname(file), { recursive: true });
  yield* fs.writeFileString(file, contents);
});

it.layer(NodeServices.layer)("agent definitions", (it) => {
  it.effect("lists each agent's definitions from its own folders, links resolved", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // Real path, so the temp folder itself doesn't read as a link (macOS /var → /private/var).
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "t3-agents-" }));
      const home = path.join(root, "home");
      const project = path.join(root, "project");
      const shared = path.join(root, "shared", "reviewer.md");
      yield* write(
        shared,
        "---\nname: reviewer\ndescription: Reviews diffs.\nmodel: sonnet\ntools: [Read, Grep]\n---\nBody",
      );
      yield* fs.makeDirectory(path.join(home, ".claude", "agents", "nested"), { recursive: true });
      yield* fs.symlink(shared, path.join(home, ".claude", "agents", "nested", "reviewer.md"));
      yield* write(
        path.join(home, ".codex", "agents", "planner.toml"),
        'name = "planner"\ndescription = "Plans work."\nmodel = "gpt-6"\nmodel_reasoning_effort = "high"\ndeveloper_instructions = """\nLong\n"""\n',
      );
      yield* write(
        path.join(home, ".agents", "planner.md"),
        "---\nname: planner\ndescription: Read-only planner: turns goals into plans.\n---\n",
      );
      yield* write(
        path.join(home, ".agents", "fusion.md"),
        "---\nname: fusion\ndescription: Drives Fusion.\nthinking: high\ntools: read, mcp__fusion__*\n---\n",
      );
      yield* write(path.join(home, ".agents", "skills", "x", "SKILL.md"), "---\nname: x\n---\n");
      yield* write(path.join(project, ".claude", "agents", "e2e.md"), "No front matter.");

      const folders = agentDefinitionFolders(path, { home, env: {}, cwd: project });
      const agents = yield* listAgentDefinitions(folders);

      assert.deepStrictEqual(
        agents.map((agent) => [agent.harness, agent.scope, agent.name]),
        [
          ["claude", "project", "e2e"],
          ["claude", "global", "reviewer"],
          ["codex", "global", "planner"],
          ["pi", "global", "fusion"],
          ["pi", "global", "planner"],
        ],
      );
      const reviewer = agents.find((agent) => agent.name === "reviewer");
      assert.strictEqual(reviewer?.tools, "Read, Grep");
      assert.strictEqual(reviewer?.realPath, shared);
      const planner = agents.find((agent) => agent.name === "planner");
      assert.strictEqual(planner?.model, "gpt-6 · high");
      assert.strictEqual(planner?.realPath, undefined);
      assert.strictEqual(agents.find((agent) => agent.name === "fusion")?.model, "high");
      assert.strictEqual(
        agents.find((agent) => agent.harness === "pi" && agent.name === "planner")?.description,
        "Read-only planner: turns goals into plans.",
      );
    }),
  );

  it.effect("reports only skill files that resolve elsewhere", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "t3-links-" }));
      const source = path.join(root, "agentic-setup", "skills", "cad");
      yield* write(path.join(source, "SKILL.md"), "---\nname: cad\n---\n");
      yield* fs.makeDirectory(path.join(root, "skills"), { recursive: true });
      yield* fs.symlink(source, path.join(root, "skills", "cad"));
      yield* write(path.join(root, "skills", "plain", "SKILL.md"), "---\nname: plain\n---\n");

      const links = yield* resolveSkillLinks([
        path.join(root, "skills", "cad", "SKILL.md"),
        path.join(root, "skills", "plain", "SKILL.md"),
        path.join(root, "skills", "missing", "SKILL.md"),
      ]);

      assert.deepStrictEqual(links, [
        {
          path: path.join(root, "skills", "cad", "SKILL.md"),
          realPath: path.join(source, "SKILL.md"),
        },
      ]);
    }),
  );
});

it("reads top-level Codex keys and stops at the first table", () => {
  assert.deepStrictEqual(
    tomlAgentFields(`name = "a"\ndescription = 'lit'  # note\n[mcp_servers.x]\nname = "b"\n`),
    { name: "a", description: "lit" },
  );
});
