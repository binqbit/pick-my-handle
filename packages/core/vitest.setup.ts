import fc from 'fast-check';

/**
 * Some properties exercise the real `withTimeout` path (an 8s provider hang),
 * so cap the number of fast-check runs globally. This keeps total wall-clock
 * bounded while still sampling a meaningful spread of inputs. Individual tests
 * may still override via `fc.assert(..., { numRuns })`.
 */
fc.configureGlobal({ numRuns: 25 });
