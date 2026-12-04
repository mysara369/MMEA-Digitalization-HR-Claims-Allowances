import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import globals from 'globals'

export default tseslint.config(
  {
    ignores: [
      'node_modules',
      '.output',
      '.nitro',
      '.tanstack',
      '.vercel',
      'src/routeTree.gen.ts',
      'src/db/migrations',
      'mockups',
      'archive',
      'tests/fixtures',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // Money is whole sen. parseFloat is a smell anywhere in this codebase.
      'no-restricted-globals': ['error', { name: 'parseFloat', message: 'Money is whole sen (integer). Use Number.parseInt or a Zod int schema.' }],
    },
  },
  {
    files: ['**/*.{js,mjs}', 'scripts/**'],
    languageOptions: { globals: globals.node },
  },
)
