import { createFileRoute, retainSearchParams } from "@tanstack/react-router";

import { ToolsSettings } from "../components/settings/ToolsSettings";
import { validateToolsSearch } from "../components/settings/toolsSettings.logic";

function SettingsToolsRoute() {
  const { tab } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <ToolsSettings
      tab={tab ?? "skills"}
      onTabChange={(next) =>
        void navigate({ search: (previous) => ({ ...previous, tab: next }), replace: true })
      }
    />
  );
}

export const Route = createFileRoute("/_chat/settings/tools")({
  validateSearch: validateToolsSearch,
  // The settings scope menu rewrites the search; the open tab stays.
  search: { middlewares: [retainSearchParams(["tab"])] },
  component: SettingsToolsRoute,
});
