import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { defineConfig, globalIgnores } from 'eslint/config';

export default defineConfig([
  globalIgnores([
    '**/dist/**',
    'apps/agent-web/public/preview/**',
    '**/.turbo/**',
    '**/.umi/**',
    '**/.umi-*/**',
    '**/coverage/**',
    '**/test-results/**',
    '**/playwright-report/**',
  ]),
  {
    files: ['**/*.{js,cjs,mjs,ts,tsx,mts,cts}'],
    extends: [js.configs.recommended],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    extends: [tseslint.configs.recommended],
  },
  {
    files: ['packages/database/src/migrations/*.ts'],
    rules: { '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^queryRunner$' }] },
  },
  {
    files: ['apps/agent-web/src/**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
  },
]);
