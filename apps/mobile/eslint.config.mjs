import { defineConfig } from 'eslint/config'
import expoConfig from 'eslint-config-expo/flat.js'

export default defineConfig([
  ...expoConfig,
  {
    ignores: ['.expo/**', 'coverage/**', 'dist/**', 'ios/**', 'android/**'],
  },
  {
    rules: {
      // Expo SDK 58 带来 eslint-plugin-react-hooks 7：推荐集新增了一批 React Compiler 规则。
      // 本 App 未开启 experiments.reactCompiler（编译器不参与打包），这些规则只是对编译器可优化性的建议；
      // 下面 6 条对存量代码一次性报出 800 多个错误，先关闭以保持升级前的 lint 口径，治理另行安排。
      // 其余新规则（use-memo、globals、set-state-in-render 等）存量代码已满足，继续生效约束新代码。
      'react-hooks/refs': 'off',
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/preserve-manual-memoization': 'off',
      'react-hooks/purity': 'off',
      'react-hooks/immutability': 'off',
      'react-hooks/static-components': 'off',
    },
  },
  {
    files: ['plugins/**/*.{js,cjs,mjs}', 'scripts/**/*.{js,cjs,mjs}'],
    languageOptions: {
      globals: {
        __dirname: 'readonly',
      },
    },
    rules: {
      // 构建与校验脚本需要读取 CI 环境变量，不属于 Expo 客户端运行时代码。
      'expo/no-env-var-destructuring': 'off',
    },
  },
  {
    files: ['src/shared/network/index.ts'],
    rules: {
      // 该 barrel 有意汇总 hook 的兼容再导出；TypeScript typecheck 负责验证导出契约。
      'import/export': 'off',
    },
  },
])
