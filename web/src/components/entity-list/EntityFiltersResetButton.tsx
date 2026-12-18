/**
 * @module web/src/components/entity-list/EntityFiltersResetButton
 * Active filter counter and one-click clear button aligned with Clicks/Conversions Log (#1685).
 */
import { Button } from "@mantine/core";
import i18n from "../../lib/i18n";
import type { EntityListToolbarProps } from "./EntityListToolbar";

export function EntityFiltersResetButton(props: EntityListToolbarProps) {
  const {
    name,
    state,
    group,
    source,
    network,
    landing,
    withClicks,
    favouriteOnly,
    writeWithClicks,
    writeFavouriteOnly,
    writeListState,
    clearSelection,
  } = props;
  const activeCount =
    Number(Boolean(state)) +
    Number(Boolean(group)) +
    Number(Boolean(source)) +
    Number(Boolean(network)) +
    Number(Boolean(landing)) +
    Number(Boolean(withClicks)) +
    Number(Boolean(favouriteOnly));
  if (activeCount === 0) return null;
  return (
    <Button
      type="button"
      size="xs"
      variant="subtle"
      data-testid={name + "-filters-reset"}
      onClick={() => {
        writeWithClicks(false);
        writeFavouriteOnly(false);
        writeListState(
          {
            state: undefined,
            group: undefined,
            source: undefined,
            network: undefined,
            landing: undefined,
            withClicks: undefined,
            favourite: undefined,
            page: 0,
          },
          { replace: true },
        );
        clearSelection();
      }}
    >
      {i18n.t("logs.clearFilters", { defaultValue: "Clear filters" })} ({activeCount})
    </Button>
  );
}
