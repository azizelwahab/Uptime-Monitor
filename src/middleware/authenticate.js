const { HttpError } = require('./errors');

function authenticate(verifyAccess) {
  return (request, _response, next) => {
    const match = /^Bearer ([A-Za-z0-9_.-]+)$/i.exec(
      request.get('authorization') ?? '',
    );
    if (!match)
      throw new HttpError(401, 'INVALID_ACCESS_TOKEN', 'Invalid access token');
    request.userId = verifyAccess(match[1]);
    next();
  };
}
module.exports = { authenticate };
