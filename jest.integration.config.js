module.exports = {
  testEnvironment: 'node',
  testMatch: [
    '<rootDir>/tests/integration/infrastructure.test.js',
    '<rootDir>/tests/integration/auth.test.js',
  ],
  testTimeout: 20000,
};
