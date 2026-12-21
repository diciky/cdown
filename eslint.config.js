// ESLint 9 扁平配置
// 目标不是一次性把历史代码全部规整，而是给出可持续的护栏：
//   - 主进程 / 引擎 / 脚本：Node 环境，CommonJS
//   - 渲染进程 / 扩展：浏览器环境（无 Node 全局）
// 未使用变量先记为 warn，避免历史残留让 CI 直接变红。
const js = require('@eslint/js');
const globals = require('globals');

const baseRules = {
  ...js.configs.recommended.rules,
  'no-unused-vars': ['warn', { args: 'none', varsIgnorePattern: '^_' }],
  'no-empty': ['warn', { allowEmptyCatch: true }],
  'no-control-regex': 'off'
};

module.exports = [
  { ignores: ['dist/**', 'node_modules/**', 'bin/**', 'data/**', 'build/**', 'artifacts/**'] },
  {
    files: ['src/main/**/*.js', 'src/engine/**/*.js', 'scripts/**/*.js', '*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'commonjs',
      globals: { ...globals.node }
    },
    rules: baseRules
  },
  {
    files: ['src/renderer/**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'script',
      globals: { ...globals.browser }
    },
    rules: baseRules
  },
  {
    files: ['extension/**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'script',
      globals: { ...globals.browser, chrome: 'readonly' }
    },
    rules: baseRules
  }
];
