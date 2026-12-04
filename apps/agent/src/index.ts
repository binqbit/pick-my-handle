import {
  formatMissingKeyMessage,
  formatStartupSummary,
  isKeyMissing,
  loadConfig,
  loadedEnvFilePath,
} from './config.js';
import { startAgentServer } from './server.js';

function main(): void {
  const config = loadConfig();
  startAgentServer(config);

  const keyMissing = isKeyMissing(config.openAiApiKey);
  const missingKeyMessage = formatMissingKeyMessage({
    mode: config.mode,
    keyMissing,
    envFilePath: loadedEnvFilePath,
  });
  if (missingKeyMessage !== null) {
    // eslint-disable-next-line no-console
    console.error(missingKeyMessage);
  }
  // eslint-disable-next-line no-console
  console.log(
    formatStartupSummary({
      mode: config.mode,
      host: config.host,
      port: config.port,
      openAiKeyPresent: !keyMissing,
    }),
  );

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
