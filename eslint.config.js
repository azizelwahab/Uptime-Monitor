const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  { ignores: ['coverage/**', 'frontend/dist/**'] },
  js.configs.recommended,
  {
    languageOptions: { sourceType: 'commonjs', globals: globals.node },
  },
  { files: ['tests/**/*.js'], languageOptions: { globals: globals.jest } },
  {
    files: ['frontend/**/*.js'],
    languageOptions: { sourceType: 'module' },
  },
  {
    files: ['frontend/src/**/*.js'],
    languageOptions: { globals: globals.browser },
  },
];
