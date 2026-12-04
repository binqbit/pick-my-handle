// Shared UI primitives. Keep exports additive: other tasks append to this list.
export { Button, type ButtonProps, type ButtonVariant, type ButtonSize } from './Button';
export { Input, Textarea, type InputProps, type TextareaProps, type FieldStatus } from './Field';
export { Chip, type ChipProps, type ChipTone } from './Chip';
export { Toggle, type ToggleProps } from './Toggle';
export { Checkbox, type CheckboxProps } from './Checkbox';
export { Card, type CardProps, type CardSurface } from './Card';
export { Badge, type BadgeProps, type BadgeKind } from './Badge';
export { Skeleton, type SkeletonProps } from './Skeleton';
export { FlameSpinner, type FlameSpinnerProps } from './FlameSpinner';
export { Tooltip, type TooltipProps, type TooltipPlacement } from './Tooltip';
export { Popover, type PopoverProps, type PopoverPlacement } from './Popover';
export {
  ToastProvider,
  useToast,
  TOAST_DURATION_MS,
  type ToastApi,
  type ToastKind,
  type ToastOptions,
} from './Toast';
export { cx } from './cx';
export * from './icons';
export { StageHeader, type StageHeaderProps } from './StageHeader';
export {
  StageEmpty,
  type StageEmptyProps,
  type StageEmptyVariant,
  type StageEmptyAction,
} from './StageEmpty';
export { Header, clampProgress, type HeaderProps } from './Header';
export {
  AgentPresence,
  AGENT_STATUS_LABEL,
  AGENT_START_COMMAND,
  type AgentPresenceProps,
} from './AgentPresence';
export { Journey, JOURNEY_COMPACT_QUERY, LOCKED_MESSAGE_MS, type JourneyProps } from './Journey';
export { VerdictBar, type VerdictBarProps } from './VerdictBar';
export {
  VERDICT_STATES,
  VERDICT_STATE_META,
  VERDICT_BURST_MS,
  verdictCounts,
  verdictSegments,
  verdictHeadline,
  verdictHeadlineText,
  shouldCelebrate,
  type VerdictFilter,
  type VerdictCounts,
  type VerdictPattern,
  type VerdictSegment,
  type VerdictHeadline,
  type VerdictStateMeta,
} from './verdict';
export { SpiritCard, type SpiritCardProps } from './SpiritCard';
export {
  SPIRIT_STATES,
  EMBER_SPARK_COUNT,
  EMBER_SPARK_MS,
  entranceDelay,
  type SpiritStateConfig,
  type SpiritFrame,
  type SpiritBorder,
  type SpiritEntrance,
  type SpiritIdle,
} from './spiritStates';
export { CoverageDial, dialRings, type CoverageDialProps } from './CoverageDial';
export {
  CoverageModes,
  radioKeyTarget,
  type CoverageModesProps,
  type CoverageModeOption,
} from './CoverageModes';
export { SealGate, SEAL_RELEASE_MS, SEAL_FX_MS, type SealGateProps } from './SealGate';
export {
  VaultItem,
  VAULT_REVEAL_MS,
  VAULT_COPIED_MS,
  MASKED_AT_TEXT,
  type VaultItemProps,
} from './VaultItem';
export {
  LiveViewFrame,
  LIVE_VIEW_MODE_LABEL,
  LIVE_VIEW_CLOSE_MS,
  LIVE_VIEW_CLOSE_REDUCED_MS,
  type LiveViewFrameProps,
  type LiveViewMode,
} from './LiveViewFrame';
export {
  AttentionBanner,
  scrollNodeIntoView,
  type AttentionBannerProps,
  type AttentionBannerNode,
} from './AttentionBanner';
export {
  PipelineNode,
  type PipelineNodeProps,
  type PipelineNodeHandlers,
  type ResumeMode,
} from './PipelineNode';
export {
  PIPELINE_STATES,
  PIPELINE_STATUSES,
  REORDER_INSTRUCTIONS,
  type PipelineStatus,
  type PipelineStateConfig,
  type PipelineFrame,
  type PipelineMotion,
} from './pipelineStates';
export { ChatDrawer, QUICK_ASKS } from './ChatDrawer';
