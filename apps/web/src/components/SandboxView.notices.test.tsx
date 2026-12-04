import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SandboxNotices, isConnectionLost } from './SandboxView.js';
import { shouldQueueWhileOffline } from '../agent/AgentProvider.js';

describe('live view notices', () => {
  it('shows connection-lost, input error and restore messages', () => {
    render(
      <SandboxNotices
        connectionLost
        streamInterrupted="frames stopped"
        inputError="Text is too long to paste"
        restoreNotice="Previously open tabs may not have been kept."
      />,
    );
    const alerts = screen.getAllByRole('alert').map((n) => n.textContent ?? '');
    expect(alerts.some((t) => t.includes('Connection to the agent lost'))).toBe(true);
    expect(alerts.some((t) => t.includes('Text is too long'))).toBe(true);
    expect(screen.getByText(/tabs may not have been kept/)).toBeTruthy();
    // The connection-lost banner supersedes the stream-interrupted one.
    expect(screen.queryByText('frames stopped')).toBeNull();
  });

  it('asks the user to confirm an undetermined submission and reports the answer', () => {
    const answers: string[] = [];
    render(
      <SandboxNotices
        connectionLost={false}
        streamInterrupted={null}
        inputError={null}
        restoreNotice={null}
        submitPrompt={{
          message: "I couldn't tell whether the last form submission went through",
          url: 'https://x.test/step2',
        }}
        onConfirmSubmit={(o) => answers.push(o)}
      />,
    );
    expect(screen.getByText(/Current page: https:\/\/x.test\/step2/)).toBeTruthy();
    fireEvent.click(screen.getByText('It went through'));
    fireEvent.click(screen.getByText("It didn't go through"));
    expect(answers).toEqual(['accepted', 'rejected']);
  });

  it('puts text and buttons in separate groups so the buttons sit at the end of the row', () => {
    const { container } = render(
      <SandboxNotices
        connectionLost={false}
        streamInterrupted={null}
        inputError="Text is too long to paste"
        restoreNotice="Tabs may be lost."
        submitPrompt={{ message: 'Did it go through?', url: `https://x.test/${'a'.repeat(300)}` }}
        onDismissInputError={() => {}}
        onDismissRestore={() => {}}
        onConfirmSubmit={() => {}}
      />,
    );
    for (const kind of ['submit-unknown', 'input-error', 'restored']) {
      const row = container.querySelector(`.pmh-sv-notice[data-kind="${kind}"]`)!;
      const children = Array.from(row.children).map((c) => c.className);
      expect(children).toEqual(['pmh-sv-notice-text', 'pmh-sv-notice-actions']);
      expect(row.querySelector('.pmh-sv-notice-text button')).toBeNull();
      expect(row.querySelectorAll('.pmh-sv-notice-actions button').length).toBeGreaterThan(0);
    }
    const detail = container.querySelector('.pmh-sv-notice-detail')!;
    expect(detail.closest('.pmh-sv-notice-text')).not.toBeNull();
    expect(detail.getAttribute('title')).toMatch(/^https:\/\/x\.test\//);
  });

  it('styles the notice groups: text grows, actions are pushed right and do not shrink', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/theme.css'), 'utf8');
    const rule = (sel: string) => {
      const i = css.indexOf(`${sel} {`);
      return css.slice(i, css.indexOf('}', i));
    };
    expect(rule('.pmh-sv-notice-text')).toMatch(/flex:\s*1/);
    expect(rule('.pmh-sv-notice-text')).toMatch(/min-width:\s*0/);
    expect(rule('.pmh-sv-notice-actions')).toMatch(/margin-left:\s*auto/);
    expect(rule('.pmh-sv-notice-actions')).toMatch(/flex-shrink:\s*0/);
    expect(rule('.pmh-sv-notice-detail')).toMatch(/text-overflow:\s*ellipsis/);
  });

  it('renders nothing when all is well', () => {
    const { container } = render(
      <SandboxNotices
        connectionLost={false}
        streamInterrupted={null}
        inputError={null}
        restoreNotice={null}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('flags a lost connection only after the socket was online', () => {
    expect(isConnectionLost('connecting', false)).toBe(false);
    expect(isConnectionLost('online', true)).toBe(false);
    expect(isConnectionLost('offline', true)).toBe(true);
    expect(isConnectionLost('connecting', true)).toBe(true);
  });
});

describe('outbox (Req 5.9)', () => {
  it('never queues live input for replay, but keeps control messages', () => {
    expect(
      shouldQueueWhileOffline({
        type: 'sandboxInput',
        service: 'github',
        input: { kind: 'text', text: 'a' },
      }),
    ).toBe(false);
    expect(shouldQueueWhileOffline({ type: 'openSandboxView', service: 'github' })).toBe(true);
  });
});
