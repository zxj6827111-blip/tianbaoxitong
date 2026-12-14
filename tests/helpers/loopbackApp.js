// Supertest connects to 127.0.0.1, but when given an Express function it
// creates a wildcard listen(0) server for each request. On macOS an IPv6
// wildcard can share its port with a different IPv4 loopback listener.
// Bind a single real server per Jest suite on the exact address used by the
// client. The explicit ../../ import loads the unmodified application.
const { createServer } = require('node:http');
const { once } = require('node:events');
const server = createServer(require('../../src/app'));

beforeAll(async () => {
  const ready = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await ready;
});

afterAll(async () => {
  if (server.listening) {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

module.exports = server;
