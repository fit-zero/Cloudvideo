import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', 'uploads/**/*', 'public/media/**/*'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
