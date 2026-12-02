class ApplicationError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'ApplicationError';
    this.status = status;
  }
}

// Only messages deliberately authored by the app are safe to display. A status
// property from PostgreSQL, a parser, or another dependency is not that guarantee.
function httpError(status, message) {
  return new ApplicationError(status, message);
}

function responseError(error) {
  if (error instanceof ApplicationError && Number.isInteger(error.status)
      && error.status >= 400 && error.status < 600) {
    return { status: error.status, message: error.message };
  }
  if (error?.status === 413 || error?.type === 'entity.too.large'
      || error?.type === 'parameters.too.many') {
    return { status: 413, message: 'This submission is too large. Shorten it or attach fewer photos, then try again.' };
  }
  if (['entity.parse.failed', 'request.size.invalid', 'request.aborted'].includes(error?.type)) {
    return { status: 400, message: 'This submission could not be read. Reload the form and try again.' };
  }
  if (error?.status === 415) {
    return { status: 415, message: 'This submission uses an unsupported format. Submit it using the website form.' };
  }
  if (error?.code === '23505') {
    return { status: 409, message: 'A record with these details already exists. Reload the page before continuing.' };
  }
  if (['23503', '40001', '40P01'].includes(error?.code)) {
    return { status: 409, message: 'The related records changed. Reload the page and review the current information before trying again.' };
  }
  if (['23502', '23514', '22001', '22003', '22007', '22008', '22P02'].includes(error?.code)) {
    return { status: 400, message: 'Some submitted values are invalid. Review the form and try again.' };
  }
  if (error?.code === 'P0001') {
    return { status: 409, message: 'This change conflicts with the current record or its validation rules. Reload the page and review your entries.' };
  }
  if (/^08[A-Z0-9]{3}$/.test(error?.code)
      || ['53300', '57P01', '57P02', '57P03', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN'].includes(error?.code)) {
    return { status: 503, message: 'This service is temporarily unavailable. Please try again shortly.' };
  }
  return { status: 500, message: 'We could not complete this request. Please try again later.' };
}

function logServerError(error, context) {
  // Do not log messages, SQL, submitted data, token values, or connection strings.
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,30}$/.test(error.code) ? error.code : 'UNEXPECTED_ERROR';
  console.error(context, code);
}

module.exports = { httpError, logServerError, responseError };
