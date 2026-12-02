const http = require('node:http');
const net = require('node:net');
const { once } = require('node:events');
const { closeServer } = require('../../src/server');

test('closes a stalled request before cleaning up dependencies', async () => {
  const server = http.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const connected = once(server, 'connection');
  const socket = net.connect(server.address().port, '127.0.0.1');
  const [serverSocket] = await connected;
  const received = once(serverSocket, 'data');
  socket.write('GET / HTTP/1.1\r\nHost: localhost\r\n');
  await received;
  const closeReadiness = jest.fn(async () => {
    expect(serverSocket.destroyed).toBe(true);
  });
  try {
    await closeServer(server, closeReadiness, 25);
    expect(closeReadiness).toHaveBeenCalledTimes(1);
  } finally {
    socket.destroy();
  }
});
