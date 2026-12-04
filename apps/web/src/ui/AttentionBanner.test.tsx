import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { AttentionBanner, scrollNodeIntoView } from './AttentionBanner';

describe('AttentionBanner', () => {
  it('renders nothing when no node needs the user', () => {
    render(<AttentionBanner node={null} onGo={() => {}} />);
    expect(screen.queryByRole('region', { name: 'Needs attention' })).toBeNull();
  });

  it('names the node and calls onGo with its id', () => {
    const onGo = vi.fn();
    render(
      <AttentionBanner node={{ nodeId: 'service:github', displayName: 'GitHub' }} onGo={onGo} />,
    );
    const region = screen.getByRole('region', { name: 'Needs attention' });
    expect(region).toHaveTextContent('GitHub needs you');
    fireEvent.click(screen.getByRole('button', { name: 'Take me there' }));
    expect(onGo).toHaveBeenCalledWith('service:github');
  });
});

describe('scrollNodeIntoView', () => {
  it('centres the matching card, smoothly unless reduced', () => {
    const card = document.createElement('div');
    card.dataset.nodeId = 'service:github';
    document.body.appendChild(card);
    const spy = vi.spyOn(card, 'scrollIntoView');
    expect(scrollNodeIntoView('service:github')).toBe(card);
    expect(spy).toHaveBeenLastCalledWith({ block: 'center', behavior: 'smooth' });
    scrollNodeIntoView('service:github', true);
    expect(spy).toHaveBeenLastCalledWith({ block: 'center', behavior: 'auto' });
    card.remove();
  });

  it('returns null when no card matches', () => {
    expect(scrollNodeIntoView('nope')).toBeNull();
  });
});
