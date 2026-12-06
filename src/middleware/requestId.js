const { randomUUID } = require('crypto');

function requestId(_request, response, next) {
  const id = randomUUID();
  response.locals.requestId = id;
  response.set('X-Request-ID', id);
  next();
}

module.exports = { requestId };
