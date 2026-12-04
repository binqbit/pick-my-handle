import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('../agent/useAgent.js', () => ({
  useAgent: () => ({ status: 'online', send: () => {} }),
}));

import { ChatSidebar } from './ChatSidebar.js';

describe('ChatSidebar focus timer', () => {
  let focusSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    focusSpy = vi.spyOn(HTMLInputElement.prototype, 'focus');
  });

  afterEach(() => {
    cleanup();
    focusSpy.mockRestore();
    vi.useRealTimers();
  });

  it('focuses the input 240ms after opening', () => {
    render(<ChatSidebar />);
    fireEvent.click(screen.getByLabelText('Toggle agent chat'));
    act(() => {
      vi.advanceTimersByTime(240);
    });
    expect(focusSpy).toHaveBeenCalledTimes(1);
  });

  it('does not focus when unmounted before 240ms', () => {
    const { unmount } = render(<ChatSidebar />);
    fireEvent.click(screen.getByLabelText('Toggle agent chat'));
    act(() => {
      vi.advanceTimersByTime(100);
    });
    unmount();
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(focusSpy).not.toHaveBeenCalled();
  });

  it('does not focus when closed again before 240ms', () => {
    render(<ChatSidebar />);
    const toggle = screen.getByLabelText('Toggle agent chat');
    fireEvent.click(toggle);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    fireEvent.click(toggle);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(focusSpy).not.toHaveBeenCalled();
  });
});
