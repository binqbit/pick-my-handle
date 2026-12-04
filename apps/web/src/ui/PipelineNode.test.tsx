import { fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { PipelineNodeView } from '@pmh/core';
import { describe, expect, it, vi } from 'vitest';
import { isMovable } from '../stages/launch/reorder';
import { PipelineNode } from './PipelineNode';
import {
  PIPELINE_STATES,
  PIPELINE_STATUSES,
  REORDER_INSTRUCTIONS,
  type PipelineStatus,
} from './pipelineStates';

function node(status: PipelineStatus, extra: Partial<PipelineNodeView> = {}): PipelineNodeView {
  return {
    nodeId: 'service:github',
    kind: 'service',
    displayName: 'GitHub',
    viewKey: 'github',
    status,
    detail: 'Doing things',
    ...extra,
  } as PipelineNodeView;
}

function renderNode(
  status: PipelineStatus,
  props: Partial<Parameters<typeof PipelineNode>[0]> = {},
) {
  return render(
    <PipelineNode node={node(status)} viewing={false} movable={isMovable(status)} {...props} />,
  );
}

describe('PipelineNode', () => {
  it.each(PIPELINE_STATUSES)('%s shows its own label and icon and none of the others', (status) => {
    const { container } = renderNode(status);
    const cfg = PIPELINE_STATES[status];
    const card = screen.getByRole('article', { name: `GitHub: ${cfg.label}` });
    expect(card).toHaveAttribute('data-node-id', 'service:github');
    expect(card).toHaveAttribute('data-status', status);
    expect(card).toHaveClass(`ui-pipe--${status}`);

    const badge = container.querySelector('.ui-pipe__status')!;
    expect(badge).toHaveTextContent(cfg.label);
    expect(badge.querySelector(`[data-sigil="${cfg.icon}"]`)).not.toBeNull();

    for (const other of PIPELINE_STATUSES.filter((s) => s !== status)) {
      const o = PIPELINE_STATES[other];
      expect(badge.textContent).not.toContain(o.label);
      expect(card).not.toHaveClass(`ui-pipe--${other}`);
      if (o.icon !== cfg.icon) expect(badge.querySelector(`[data-sigil="${o.icon}"]`)).toBeNull();
    }
  });

  it('every status has a distinct label and icon', () => {
    const labels = PIPELINE_STATUSES.map((s) => PIPELINE_STATES[s].label);
    const icons = PIPELINE_STATUSES.map((s) => PIPELINE_STATES[s].icon);
    expect(new Set(labels).size).toBe(9);
    expect(new Set(icons).size).toBe(9);
  });

  it('updates label and icon on the next render after a status change', () => {
    const { rerender } = render(<PipelineNode node={node('working')} viewing={false} movable />);
    expect(screen.getByRole('article')).toHaveTextContent('Working');
    rerender(<PipelineNode node={node('done')} viewing={false} movable={false} />);
    const card = screen.getByRole('article', { name: 'GitHub: Done' });
    expect(card.querySelector('[data-sigil="lantern"]')).not.toBeNull();
    expect(card).not.toHaveTextContent('Working');
  });

  it('only live statuses loop', () => {
    const looping = PIPELINE_STATUSES.filter((s) => PIPELINE_STATES[s].loop);
    expect(looping).toEqual(['working', 'waitingForAgent', 'needsHuman']);
    const css = readFileSync(resolve(__dirname, 'PipelineNode.css'), 'utf8').replace(
      /\/\*[\s\S]*?\*\//g,
      '',
    );
    const infiniteRules = css.split('}').filter((r) => r.includes('infinite'));
    expect(infiniteRules.length).toBeGreaterThan(0);
    for (const rule of infiniteRules)
      expect(rule).toMatch(/data-status='(working|waitingForAgent|needsHuman)'/);
    expect(css).toMatch(/:root\[data-motion='reduce'\] \.ui-pipe \* ?,/);
  });

  it('grip has an accessible name, instructions, grabbed state, and forwards keydown', () => {
    const onGripKeyDown = vi.fn();
    const { rerender } = render(
      <PipelineNode node={node('queued')} viewing={false} movable handlers={{ onGripKeyDown }} />,
    );
    const grip = screen.getByRole('button', { name: 'Reorder GitHub' });
    expect(grip).toHaveAccessibleDescription(REORDER_INSTRUCTIONS);
    expect(grip).toHaveAttribute('aria-pressed', 'false');
    fireEvent.keyDown(grip, { key: ' ' });
    fireEvent.keyDown(grip, { key: 'ArrowDown' });
    expect(onGripKeyDown).toHaveBeenCalledTimes(2);
    expect(onGripKeyDown.mock.calls[1]![0].key).toBe('ArrowDown');

    rerender(
      <PipelineNode
        node={node('queued')}
        viewing={false}
        movable
        grabbed
        dropTarget
        handlers={{ onGripKeyDown }}
      />,
    );
    expect(screen.getByRole('button', { name: 'Reorder GitHub' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('article')).toHaveClass('is-grabbed', 'is-drop-target');
  });

  it('done and failed nodes are not draggable and have no grip', () => {
    for (const status of ['done', 'failed'] as const) {
      const { unmount } = renderNode(status);
      expect(screen.getByRole('article')).toHaveAttribute('draggable', 'false');
      expect(screen.queryByRole('button', { name: /Reorder/ })).toBeNull();
      unmount();
    }
  });

  it('forwards native drag handlers on movable nodes', () => {
    const onDragStart = vi.fn();
    const onDragOver = vi.fn();
    const onDrop = vi.fn();
    renderNode('queued', { handlers: { onDragStart, onDragOver, onDrop } });
    const card = screen.getByRole('article');
    expect(card).toHaveAttribute('draggable', 'true');
    fireEvent.dragStart(card);
    fireEvent.dragOver(card);
    fireEvent.drop(card);
    expect(onDragStart).toHaveBeenCalledTimes(1);
    expect(onDragOver).toHaveBeenCalledTimes(1);
    expect(onDrop).toHaveBeenCalledTimes(1);
  });

  it.each(PIPELINE_STATUSES)('%s shows the same actions as the previous LaunchPage', (status) => {
    renderNode(status);
    const has = (name: string) => screen.queryByRole('button', { name }) !== null;
    // LaunchPage: queued → "Start next", otherwise "View".
    expect(has('Start next')).toBe(status === 'queued');
    expect(has('View')).toBe(status !== 'queued');
    // LaunchPage: Stop/Continue unless done, failed, queued, needsConfig.
    const pausable = !['done', 'failed', 'queued', 'needsConfig'].includes(status);
    expect(has('Stop')).toBe(pausable);
    expect(has('Continue')).toBe(false);
    // LaunchPage: needsHuman → "I did it" + "You decide".
    expect(has('I did it')).toBe(status === 'needsHuman');
    expect(has('You decide')).toBe(status === 'needsHuman');
  });

  it('wires actions to handlers and respects stopped / online / viewing', () => {
    const h = {
      onView: vi.fn(),
      onStop: vi.fn(),
      onContinue: vi.fn(),
      onResume: vi.fn(),
      onStart: vi.fn(),
    };
    const { rerender } = render(
      <PipelineNode node={node('needsHuman')} viewing={false} movable handlers={h} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    fireEvent.click(screen.getByRole('button', { name: 'I did it' }));
    fireEvent.click(screen.getByRole('button', { name: 'You decide' }));
    expect(h.onView).toHaveBeenCalledTimes(1);
    expect(h.onStop).toHaveBeenCalledTimes(1);
    expect(h.onResume.mock.calls).toEqual([['didItMyself'], ['letAgentDecide']]);

    rerender(
      <PipelineNode node={node('needsHuman')} viewing stopped movable handlers={h}>
        <div>live view</div>
      </PipelineNode>,
    );
    expect(screen.getByRole('button', { name: 'Hide' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(h.onContinue).toHaveBeenCalledTimes(1);
    expect(screen.getByText('live view')).toBeInTheDocument();
    expect(screen.getByRole('article')).toHaveClass('is-viewing');

    rerender(
      <PipelineNode node={node('queued')} viewing={false} movable online={false} handlers={h} />,
    );
    expect(screen.getByRole('button', { name: 'Start next' })).toBeDisabled();
  });
});
