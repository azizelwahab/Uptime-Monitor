function info(event) {
  console.log(JSON.stringify({ level: 'info', event }));
}

function error(event, cause) {
  // Log the error class/code instead of messages that can contain connection credentials.
  console.error(
    JSON.stringify({
      level: 'error',
      event,
      name: cause.name,
      code: cause.code,
      requestId: cause.requestId,
    }),
  );
}

module.exports = { info, error };
