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
      `   mode:   ${config.mode}${config.mode === 'playwright' ? ' (coming soon)' : ''}`,
      `   headed: ${config.headed}`,
      `   listen: ${url}`,
      `   data:   ${config.dataDir}`,
      config.openAiApiKey ? '   openai: key present' : '   openai: offline suggester (no key)',
    ].join('\n'),
  );
}

main();
