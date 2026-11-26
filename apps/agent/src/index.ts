import { loadConfig } from './config.js';
import { startAgentServer } from './server.js';

function main(): void {
  const config = loadConfig();
  startAgentServer(config);

  const url = `ws://${config.host}:${config.port}`;
  // eslint-disable-next-line no-console
  console.log(
    [
      '🎃 PickMyHandle agent',
      `   mode:   ${config.mode}${config.mode === 'debug' ? ' (sequential + full trace, dev only)' : ''}`,
      `   headed: ${config.headed}`,
      `   browser: ${config.browserPath ?? 'bundled chromium'}`,
      `   listen: ${url}`,
      `   data:   ${config.dataDir}`,
      config.openAiApiKey
        ? `   openai: key present · model ${config.openAiModel} · reasoning ${config.openAiReasoningEffort}`
        : '   openai: offline suggester (no key)',
      `   vision: ${config.vision ? (config.openAiApiKey ? 'on (page screenshot sent to the model)' : 'on (inactive: no key)') : 'off'}`,
    ].join('\n'),
  );
}

main();
