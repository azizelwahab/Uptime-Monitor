const logger = require('../utils/logger');

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function handleError(error, _request, response, next) {
  if (response.headersSent) return next(new Error('Response already started'));
  if (error instanceof HttpError) {
    if (error.code === 'INVALID_ACCESS_TOKEN')
      response.set('WWW-Authenticate', 'Bearer');
    return response
      .status(error.status)
      .json({ error: { code: error.code, message: error.message } });
  }
  const parserErrors = {
    'entity.parse.failed': [400, 'INVALID_REQUEST', 'Invalid JSON body'],
    'entity.too.large': [413, 'BODY_TOO_LARGE', 'Request body is too large'],
    'encoding.unsupported': [
      415,
      'UNSUPPORTED_BODY',
      'Unsupported request encoding',
    ],
    'charset.unsupported': [
      415,
      'UNSUPPORTED_BODY',
      'Unsupported request encoding',
    ],
    'request.size.invalid': [400, 'INVALID_REQUEST', 'Invalid request size'],
    'request.aborted': [400, 'INVALID_REQUEST', 'Request was aborted'],
  };
  if (Object.hasOwn(parserErrors, error.type)) {
    const [status, code, message] = parserErrors[error.type];
    return response.status(status).json({ error: { code, message } });
  }
  // Database and parser error messages can contain values from the request.
  logger.error('http.request_failed', {
    name: 'Error',
    requestId: response.locals.requestId,
  });
  const body = {
    error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
  };
  return response.status(500).json(body);
}
module.exports = { HttpError, handleError };
