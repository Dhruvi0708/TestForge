import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['node_modules/**', 'data/**', 'public/**', 'test-results/**'] },
  {
    files: ['**/*.mjs'],
    ...js.configs.recommended,
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      ...js.configs.recommended.rules,
      'no-control-regex': 'off',
      'no-unused-vars': ['error', { args: 'none', ignoreRestSiblings: true }]
    }
  }
];
