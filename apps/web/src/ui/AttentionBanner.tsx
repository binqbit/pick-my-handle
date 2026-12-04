import { useRef } from 'react';
import { useMotion } from '../motion/MotionProvider';
import { Presence } from '../motion/primitives/Presence';
import { Button } from './Button';
import { cx } from './cx';
import './AttentionBanner.css';

export interface AttentionBannerNode {
  nodeId: string;
  displayName: string;
}

export interface AttentionBannerProps {
  /** The node waiting for the user, or null to hide the banner. */
  node: AttentionBannerNode | null;
  /** Called with the node's id when the user picks "Take me there". */
  onGo: (nodeId: string) => void;
  className?: string;
}

/**
 * Sticky banner at the top of the Register page naming the node that needs the
 * user. Slides in from above; under reduced motion it appears without movement.
 * Announcements are left to the page's live region.
 */
export function AttentionBanner({ node, onGo, className }: AttentionBannerProps) {
  const { reduced } = useMotion();
  // Keep the last node so the banner keeps its text while it plays its exit.
  const lastNode = useRef<AttentionBannerNode | null>(node);
  if (node) lastNode.current = node;
  const shown = node ?? lastNode.current;
  return (
    <Presence
      show={node !== null}
      role="region"
      aria-label="Needs attention"
      className={cx('ui-attention', reduced && 'is-static', className)}
    >
      {shown && (
        <>
          <span className="ui-attention__beacon" aria-hidden="true" />
          <p className="ui-attention__text">
            <strong className="ui-attention__name">{shown.displayName}</strong> needs you
          </p>
          <Button variant="primary" size="sm" iconEnd="lantern" onClick={() => onGo(shown.nodeId)}>
            Take me there
          </Button>
        </>
      )}
    </Presence>
  );
}

/**
 * Scrolls the card for `nodeId` (marked with `data-node-id`) to the middle of
 * the viewport. Jumps instantly under reduced motion. Returns the element, or
 * null when no card matches.
 */
export function scrollNodeIntoView(
  nodeId: string,
  reduced = false,
  root: ParentNode = document,
): HTMLElement | null {
  const id =
    typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(nodeId)
      : nodeId.replace(/["\\]/g, '\\$&');
  const el = root.querySelector<HTMLElement>(`[data-node-id="${id}"]`);
  el?.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
  return el;
}
