import { SidebarThreadSortOrder } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { ArrowUpDownIcon } from "lucide-react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import type { SidebarActiveThreadSortOrder } from "../Sidebar.logic";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

// Fork: the sidebar's Sort threads menu. Kept out of Sidebar.tsx, which upstream changes often.

const INBOX_SORT_ORDER_KEY = "t3code:sidebar:inbox-sort-order";
const SidebarInboxSortOrder = Schema.Literals(["returned", "activity", "updated_at", "created_at"]);
const isSidebarInboxSortOrder = Schema.is(SidebarInboxSortOrder);
const isSidebarThreadSortOrder = Schema.is(SidebarThreadSortOrder);

/** The Working section keeps its order per browser; without it the order is a client setting. */
export function useSidebarThreadSortOrder(input: {
  readonly workingShelfEnabled: boolean;
  readonly groupedByFolder: boolean;
}) {
  const sortActiveByActivity = useClientSettings((s) => s.sidebarSortActiveByActivity);
  const flatSortOrder = useClientSettings((s) => s.sidebarFlatThreadSortOrder);
  const [inboxSortOrder, setInboxSortOrder] = useLocalStorage(
    INBOX_SORT_ORDER_KEY,
    "returned",
    SidebarInboxSortOrder,
  );
  const threadSortOrder: SidebarActiveThreadSortOrder = input.workingShelfEnabled
    ? inboxSortOrder
    : input.groupedByFolder
      ? "manual"
      : (flatSortOrder ?? (sortActiveByActivity ? "activity" : "manual"));
  const selectThreadSortOrder = (value: unknown) => {
    if (input.workingShelfEnabled) {
      if (isSidebarInboxSortOrder(value)) setInboxSortOrder(value);
    } else if (value === "manual" || value === "activity" || isSidebarThreadSortOrder(value)) {
      void updateClientSettings({
        sidebarSortActiveByActivity: value === "activity",
        sidebarFlatThreadSortOrder: isSidebarThreadSortOrder(value) ? value : null,
      });
    }
  };
  return { threadSortOrder, selectThreadSortOrder };
}

export function SidebarThreadSortMenu(props: {
  readonly threadSortOrder: SidebarActiveThreadSortOrder;
  readonly workingShelfEnabled: boolean;
  readonly onSelect: (value: unknown) => void;
}) {
  const gt = useGT();
  const labels = {
    returned: gt("Last returned"),
    manual: gt("Manual"),
    activity: gt("Last activity"),
    updated_at: gt("Last message"),
    created_at: gt("Created"),
  };
  const options = [
    props.workingShelfEnabled ? "returned" : "manual",
    "activity",
    "updated_at",
    "created_at",
  ] as const;
  return (
    <Menu>
      <MenuTrigger
        render={
          <SidebarHeaderIconButton
            label={gt("Sort threads: {order}", { order: labels[props.threadSortOrder] })}
          />
        }
      >
        <ArrowUpDownIcon className="size-4" />
      </MenuTrigger>
      <MenuPopup align="end" side="bottom">
        <MenuRadioGroup value={props.threadSortOrder} onValueChange={props.onSelect}>
          {options.map((order) => (
            <MenuRadioItem key={order} value={order}>
              {labels[order]}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}
