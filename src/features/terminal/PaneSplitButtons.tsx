import type { LayoutDirection } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { getShortcutKeycaps } from '@/core/shortcuts/registry';
import { SkinIcon } from '@/design-system/icons';
import { encodeTooltipKeys } from '@/design-system/primitives';
import { MAX_PANES_PER_TAB, type SplitCheckResult } from './splitTree';
import { useTerminalStore } from './store';

export type PaneSplitChecks = Record<LayoutDirection, SplitCheckResult>;

interface PaneSplitButtonsProps {
  paneId: string;
  checks: PaneSplitChecks;
  showTerminalShortcuts?: boolean | undefined;
}

const directions = [
  {
    direction: 'horizontal',
    label: 'pane.splitRightAria',
    icon: 'split-horizontal',
    shortcut: 'terminal.splitRight',
  },
  {
    direction: 'vertical',
    label: 'pane.splitDownAria',
    icon: 'split-vertical',
    shortcut: 'terminal.splitDown',
  },
] as const;

export function PaneSplitButtons({
  paneId,
  checks,
  showTerminalShortcuts = false,
}: PaneSplitButtonsProps) {
  const { t } = useI18n();
  const splitPane = useTerminalStore((s) => s.splitPane);
  return directions.map(({ direction, label, icon, shortcut }) => {
    const check = checks[direction];
    const ariaLabel = t(label);
    let tooltip = ariaLabel;
    if (!check.allowed) {
      tooltip =
        check.reason === 'max-panes'
          ? t('pane.splitMaxPanesTooltip', { max: MAX_PANES_PER_TAB })
          : t('pane.splitNoSpaceTooltip');
    }
    return (
      <button
        key={direction}
        type="button"
        aria-label={ariaLabel}
        aria-disabled={!check.allowed}
        data-tooltip={tooltip}
        data-tooltip-keys={
          showTerminalShortcuts && check.allowed
            ? encodeTooltipKeys(getShortcutKeycaps(shortcut))
            : undefined
        }
        onClick={(event) => {
          event.stopPropagation();
          if (check.allowed) splitPane(paneId, direction);
        }}
        className={[
          'rounded-[4px] p-0.5 text-muted',
          check.allowed
            ? 'cursor-pointer hover:bg-hover hover:text-primary'
            : 'cursor-not-allowed opacity-35',
        ].join(' ')}
      >
        <SkinIcon name={icon} size={14} />
      </button>
    );
  });
}
