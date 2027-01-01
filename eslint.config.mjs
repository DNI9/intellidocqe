import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const applicationImports = [
  '@intellidocqe/api',
  '@intellidocqe/api/**',
  '@intellidocqe/worker',
  '@intellidocqe/worker/**',
  '**/apps/**',
];
const sourceImports = ['**/src/**', '!../src/**'];
const httpFrameworks = ['express', 'express/**', 'cors', 'helmet'];
const infrastructureImports = [
  'config',
  'observability',
  'persistence',
  'jobs',
  'pdf-engine',
  'source-connectors',
  'artifact-storage',
  'security',
].flatMap((name) => [`@intellidocqe/${name}`, `@intellidocqe/${name}/**`]);

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', 'coverage/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: [...sourceImports, ...applicationImports] }] },
      ],
    },
  },
  {
    files: ['packages/**/*.ts', 'apps/worker/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                ...sourceImports,
                ...applicationImports,
                ...httpFrameworks,
              ],
            },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/api/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                ...sourceImports,
                ...applicationImports,
                '@intellidocqe/pdf-engine',
                '@intellidocqe/pdf-engine/**',
              ],
            },
          ],
        },
      ],
    },
  },
  {
    files: ['packages/domain/**/*.ts', 'packages/application/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                ...sourceImports,
                ...applicationImports,
                ...httpFrameworks,
                ...infrastructureImports,
                'node:*',
                'pino',
                'zod',
              ],
            },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    languageOptions: {
      globals: {
        window: 'readonly',
        document: 'readonly',
        fetch: 'readonly',
        localStorage: 'readonly',
        navigator: 'readonly',
        location: 'readonly',
        history: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        Headers: 'readonly',
        File: 'readonly',
        Blob: 'readonly',
        FormData: 'readonly',
        AbortController: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        crypto: 'readonly',
        console: 'readonly',
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                ...sourceImports,
                ...applicationImports,
                ...httpFrameworks,
                ...infrastructureImports,
                'node:*',
                'pino',
                'zod',
              ],
            },
          ],
        },
      ],
    },
  },
  {
    files: ['packages/persistence/**/*.mjs', 'scripts/**/*.mjs'],
    languageOptions: {
      globals: {
        process: 'readonly',
        URL: 'readonly',
        console: 'readonly',
        Buffer: 'readonly',
        fetch: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        AbortSignal: 'readonly',
      },
    },
  },
);
