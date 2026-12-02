import type { McpServerConfig, McpServerTransport } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { LockIcon, LockOpenIcon, PlusIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  EMPTY_MCP_SERVER_DRAFT,
  mcpServerDraftFrom,
  type McpServerDraft,
  type McpServerDraftError,
  mcpServerFromDraft,
  type McpVariableDraft,
  nextMcpVariableDraftId,
  parseMcpServerJson,
} from "./toolsSettings.logic";

/**
 * Add or edit one MCP server. Pasting the JSON snippet from a vendor's docs
 * fills the form. Env vars and headers default to secret, so they go to the
 * environment's secret store and come back only as "stored".
 */
export function McpServerDialog({
  open,
  onOpenChange,
  scopeLabel,
  initial,
  takenNames,
  onSave,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Where the server is saved: the environment's or the project's name. */
  readonly scopeLabel: string;
  readonly initial: { readonly name: string; readonly config: McpServerConfig } | null;
  readonly takenNames: ReadonlySet<string>;
  readonly onSave: (server: { name: string; transport: McpServerTransport }) => void;
}) {
  const gt = useGT();
  const id = useId();
  const [draft, setDraft] = useState<McpServerDraft>(() =>
    initial ? mcpServerDraftFrom(initial.name, initial.config) : EMPTY_MCP_SERVER_DRAFT,
  );
  const [paste, setPaste] = useState("");
  const [pasteError, setPasteError] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const result = mcpServerFromDraft(draft, takenNames, initial?.name ?? null);
  const error: McpServerDraftError | null = attempted && !result.ok ? result.error : null;
  const errorText: Record<McpServerDraftError, string> = {
    name: gt("Use lowercase letters, digits, - or _, starting with a letter."),
    reserved: gt("This name is reserved for T3 Code's own server."),
    taken: gt("A server with this name already exists here."),
    command: gt("Enter the command that starts the server."),
    url: gt("Enter an http:// or https:// URL."),
    "blank-name": gt("Give every variable with a value a name, or remove it."),
  };
  const fieldError = (fields: ReadonlyArray<McpServerDraftError>) =>
    error !== null && fields.includes(error) ? (
      <p className="text-xs text-destructive-foreground">{errorText[error]}</p>
    ) : null;

  const update = (patch: Partial<McpServerDraft>) =>
    setDraft((current) => ({ ...current, ...patch }));
  const variablesKey = draft.type === "stdio" ? "env" : "headers";
  const setVariables = (next: ReadonlyArray<McpVariableDraft>) => update({ [variablesKey]: next });

  const applyPaste = (text: string) => {
    setPaste(text);
    if (text.trim().length === 0) {
      setPasteError(false);
      return;
    }
    const parsed = parseMcpServerJson(text);
    setPasteError(parsed === null);
    if (parsed !== null) {
      setDraft((current) => ({ ...parsed, name: parsed.name || current.name }));
    }
  };

  const save = () => {
    setAttempted(true);
    if (!result.ok) return;
    onSave({ name: result.name, transport: result.transport });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {initial ? gt("Edit {name}", { name: initial.name }) : gt("Add MCP server")}
          </DialogTitle>
          <DialogDescription>
            {gt("Saved for {scope}. Agents get it in their next session.", { scope: scopeLabel })}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            {initial === null ? (
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-paste`}>
                  <T>Paste config (optional)</T>
                </Label>
                <Textarea
                  id={`${id}-paste`}
                  size="sm"
                  rows={3}
                  // oxlint-disable-next-line t3code/no-untranslated-copy -- example JSON stays as written
                  placeholder={'{ "linear": { "url": "https://mcp.linear.app/mcp" } }'}
                  value={paste}
                  onChange={(event) => applyPaste(event.target.value)}
                  spellCheck={false}
                />
                {pasteError ? (
                  <p className="text-xs text-destructive-foreground">
                    <T>Couldn't find a server in that JSON. Fill in the fields below instead.</T>
                  </p>
                ) : null}
              </div>
            ) : null}
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-name`}>
                <T>Name</T>
              </Label>
              <Input
                id={`${id}-name`}
                font="mono"
                placeholder="linear"
                value={draft.name}
                onChange={(event) => update({ name: event.target.value.toLowerCase() })}
                aria-invalid={
                  error === "name" || error === "reserved" || error === "taken" || undefined
                }
                autoFocus={initial !== null}
                spellCheck={false}
              />
              {fieldError(["name", "reserved", "taken"])}
            </div>
            <div className="grid gap-1.5">
              <Label>
                <T>Type</T>
              </Label>
              <ToggleGroup
                aria-label={gt("Server type")}
                variant="segmented"
                value={[draft.type]}
                onValueChange={(next) => {
                  const value = next[0];
                  if (value === "stdio" || value === "http") update({ type: value });
                }}
              >
                <Toggle value="stdio">
                  <T>Command</T>
                </Toggle>
                <Toggle value="http">{gt("URL", { $context: "MCP server type" })}</Toggle>
              </ToggleGroup>
            </div>
            {draft.type === "stdio" ? (
              <>
                <div className="grid gap-1.5">
                  <Label htmlFor={`${id}-command`}>
                    <T>Command</T>
                  </Label>
                  <Input
                    id={`${id}-command`}
                    font="mono"
                    placeholder="npx"
                    value={draft.command}
                    onChange={(event) => update({ command: event.target.value })}
                    aria-invalid={error === "command" || undefined}
                    spellCheck={false}
                  />
                  {fieldError(["command"])}
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor={`${id}-args`}>
                    <T>Arguments</T>
                  </Label>
                  <Input
                    id={`${id}-args`}
                    font="mono"
                    placeholder="-y @playwright/mcp@latest"
                    value={draft.args}
                    onChange={(event) => update({ args: event.target.value })}
                    spellCheck={false}
                  />
                </div>
              </>
            ) : (
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-url`}>{gt("URL", { $context: "MCP server type" })}</Label>
                <Input
                  id={`${id}-url`}
                  font="mono"
                  placeholder="https://mcp.example.com/mcp"
                  value={draft.url}
                  onChange={(event) => update({ url: event.target.value })}
                  aria-invalid={error === "url" || undefined}
                  spellCheck={false}
                />
                {fieldError(["url"])}
              </div>
            )}
            <VariablesEditor
              label={draft.type === "stdio" ? gt("Environment variables") : gt("Headers")}
              // oxlint-disable-next-line t3code/no-untranslated-copy -- variable and header names stay as written
              namePlaceholder={draft.type === "stdio" ? "API_KEY" : "Authorization"}
              variables={draft[variablesKey]}
              onChange={setVariables}
            />
            {fieldError(["blank-name"])}
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            <T>Cancel</T>
          </Button>
          <Button onClick={save}>{initial ? gt("Save") : gt("Add server")}</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function VariablesEditor({
  label,
  namePlaceholder,
  variables,
  onChange,
}: {
  readonly label: string;
  readonly namePlaceholder: string;
  readonly variables: ReadonlyArray<McpVariableDraft>;
  readonly onChange: (next: ReadonlyArray<McpVariableDraft>) => void;
}) {
  const gt = useGT();
  const update = (id: string, patch: Partial<McpVariableDraft>) =>
    onChange(
      variables.map((variable) =>
        variable.id === id
          ? {
              ...variable,
              ...patch,
              // Typing replaces a stored secret. Clearing it again while still secret brings it back.
              ...(patch.value !== undefined
                ? {
                    stored:
                      patch.value.length === 0 &&
                      (patch.sensitive ?? variable.sensitive) &&
                      variable.storedName !== undefined,
                  }
                : {}),
            }
          : variable,
      ),
    );
  return (
    <div className="grid gap-1.5">
      <div className="flex items-center justify-between">
        <Label>{label}</Label>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() =>
            onChange([
              ...variables,
              { id: nextMcpVariableDraftId(), name: "", value: "", sensitive: true, stored: false },
            ])
          }
        >
          <PlusIcon className="size-3" aria-hidden />
          <T>Add</T>
        </Button>
      </div>
      {variables.length === 0 ? null : (
        <div className="grid gap-1.5">
          {variables.map((variable, index) => {
            const rowName = variable.name || `${label} ${index + 1}`;
            return (
              <div key={variable.id} className="flex min-w-0 items-center gap-1.5">
                <Input
                  size="sm"
                  font="mono"
                  className="w-36 shrink-0"
                  placeholder={namePlaceholder}
                  value={variable.name}
                  onChange={(event) => update(variable.id, { name: event.target.value })}
                  aria-label={gt("{label} name {index}", { label, index: index + 1 })}
                  spellCheck={false}
                />
                <Input
                  size="sm"
                  font="mono"
                  className="min-w-0 flex-1"
                  type={variable.sensitive ? "password" : undefined}
                  autoComplete="off"
                  placeholder={variable.stored ? gt("Stored secret, type to replace") : gt("value")}
                  value={variable.value}
                  onChange={(event) => update(variable.id, { value: event.target.value })}
                  aria-label={gt("{label} value {index}", { label, index: index + 1 })}
                  spellCheck={false}
                />
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-micro"
                        variant="ghost-muted"
                        aria-pressed={variable.sensitive}
                        aria-label={gt("Mark {name} as secret", { name: rowName })}
                        onClick={() =>
                          update(variable.id, {
                            sensitive: !variable.sensitive,
                            // A stored secret waits while the variable is plain text, and
                            // comes back when it is secret again with nothing typed.
                            stored:
                              !variable.sensitive &&
                              variable.storedName !== undefined &&
                              variable.value.length === 0,
                          })
                        }
                      />
                    }
                  >
                    {variable.sensitive ? (
                      <LockIcon className="size-3" />
                    ) : (
                      <LockOpenIcon className="size-3" />
                    )}
                  </TooltipTrigger>
                  <TooltipPopup side="top">
                    {variable.sensitive
                      ? gt("Secret, kept on the server")
                      : variable.storedName !== undefined
                        ? gt("Plain text. Saving with no value deletes the stored secret.")
                        : gt("Plain text")}
                  </TooltipPopup>
                </Tooltip>
                <Button
                  type="button"
                  size="icon-micro"
                  variant="ghost-destructive"
                  aria-label={gt("Remove {name}", { name: rowName })}
                  onClick={() => onChange(variables.filter((entry) => entry.id !== variable.id))}
                >
                  <XIcon className="size-3" />
                </Button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
