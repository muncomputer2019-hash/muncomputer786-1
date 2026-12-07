import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: [
      'dist/**/*',
      'node_modules/**/*',
      '.backups/**/*',
      'backups/**/*',
      'api/_serverHandler.cjs',
      'api/_server.cjs',
      'api/_captcha.cjs',
      'frontend/**/*',
      'server/**/*',
      'src/**/*',
      'tests/**/*',
    ],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
