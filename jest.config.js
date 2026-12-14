module.exports = {
  testEnvironment: 'node',
  testMatch: ['**/tests/**/*.test.js'],
  setupFiles: ['<rootDir>/tests/setup.js'],
  // Supertest suites import this entry; bind the real app on IPv4 loopback.
  moduleNameMapper: { '^\\.\\./src/app$': '<rootDir>/tests/helpers/loopbackApp.js' },
  verbose: true
};
