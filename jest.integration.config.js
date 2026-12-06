module.exports = {
  testEnvironment: 'node',
  testMatch: [
    '<rootDir>/tests/integration/infrastructure.test.js',
    '<rootDir>/tests/integration/auth.test.js',
    '<rootDir>/tests/integration/monitors.test.js',
    '<rootDir>/tests/integration/checks.test.js',
    '<rootDir>/tests/integration/alertOutbox.test.js',
    '<rootDir>/tests/integration/alertOutboxDispatch.test.js',
  ],
  testTimeout: 20000,
};
