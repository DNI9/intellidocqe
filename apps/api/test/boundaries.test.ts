import { ESLint } from 'eslint';
import { expect, it } from 'vitest';

it('enforces package boundaries without disabling checks in tests', async () => {
  const lint = new ESLint();
  for (const [path, code, rejected] of [
    ['packages/domain/src/probe.ts', "import '@intellidocqe/api';", true],
    ['apps/worker/test/probe.ts', "import 'express';", true],
    ['apps/api/src/probe.ts', "import '@intellidocqe/pdf-engine';", true],
    [
      'packages/application/src/probe.ts',
      "import '@intellidocqe/persistence/internal';",
      true,
    ],
    [
      'packages/config/src/probe.ts',
      "import '../../domain/src/index.js';",
      true,
    ],
    ['apps/api/test/probe.ts', "import '../src/app.js';", false],
    ['apps/api/src/probe.ts', "import './app.js';", false],
  ] as const) {
    const [result] = await lint.lintText(code, { filePath: path });
    expect(
      result?.messages.some(
        (message) => message.ruleId === 'no-restricted-imports',
      ),
      path,
    ).toBe(rejected);
  }
});
