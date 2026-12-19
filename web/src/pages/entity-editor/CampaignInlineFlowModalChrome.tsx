import { ActionIcon, Button } from "@mantine/core";
import { Icon } from "../../components/icons";
import type { useFlowCreation } from "../../lib/use-flow-creation";

export function InlineFlowModalHeader({
  flowCloseBlocked,
  onRequestClose,
}: {
  flowCloseBlocked: boolean;
  onRequestClose: () => void;
}) {
  return (
    <header className="flex shrink-0 items-center justify-between gap-2 px-4 pb-2 pt-4 sm:px-6 sm:pt-5">
      <h2 className="min-w-0 truncate text-[18px] font-medium">Create Flow</h2>
      <ActionIcon
        variant="default"
        size="input-sm"
        aria-label="Close"
        disabled={flowCloseBlocked}
        className="min-h-[44px] min-w-[44px] shrink-0 sm:min-h-0 sm:min-w-0"
        onClick={onRequestClose}
      >
        <Icon name="close" width={18} height={18} />
      </ActionIcon>
    </header>
  );
}

export function InlineFlowModalFooter(p: {
  applyBlockReason: string | null;
  applyDisabled: boolean;
  creation: ReturnType<typeof useFlowCreation>;
  flowCloseBlocked: boolean;
  newFlowRulesError: string;
  onRequestClose: () => void;
  onCreateFlow: () => void;
}) {
  return (
    <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--tc-border)] px-6 py-4">
      <div className="min-w-0 flex-1">
        {!p.creation.isPending && !p.creation.locked && p.applyBlockReason && (
          <p
            role="status"
            data-testid="create-flow-block-reason"
            className="truncate text-xs text-[var(--tc-danger)]"
            title={p.applyBlockReason}
          >
            {p.applyBlockReason}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button type="button" variant="default" disabled={p.flowCloseBlocked} onClick={p.onRequestClose}>
          Cancel
        </Button>
        <Button
          variant="action-primary"
          type="button"
          disabled={p.applyDisabled}
          onClick={() => {
            if (!p.newFlowRulesError) p.onCreateFlow();
          }}
        >
          {p.creation.isPending ? "Applying…" : "Apply"}
        </Button>
      </div>
    </footer>
  );
}
