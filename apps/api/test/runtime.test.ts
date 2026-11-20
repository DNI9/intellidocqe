import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('exits unsuccessfully when its port is occupied', async () => {
  const occupied = createServer();
  occupied.listen(0, '127.0.0.1');
  await once(occupied, 'listening');
  const address = occupied.address();
  if (!address || typeof address === 'string') throw new Error('Missing port');
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL('../dist/index.js', import.meta.url))],
    {
      env: {
        ...process.env,
        PORT: String(address.port),
        HOST: '127.0.0.1',
        LOG_LEVEL: 'silent',
      },
      stdio: 'ignore',
    },
  );
  try {
    const [code] = await once(child, 'exit', {
      signal: AbortSignal.timeout(5000),
    });
    expect(code).toBe(1);
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    await new Promise<void>((resolve) => occupied.close(() => resolve()));
  }
});
