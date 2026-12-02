module.exports = {
  testEnvironment: 'node',
  testMatch: [
    '<rootDir>/tests/integration/infrastructure.test.js',
    '<rootDir>/tests/integration/auth.test.js',
    '<rootDir>/tests/integration/monitors.test.js',
  ],
  testTimeout: 20000,
};
