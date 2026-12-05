/** Small structured logger: one JSON line per event (easy to ship to any log service). */
const write = (level, event, data) => {
  if (process.env.NODE_ENV === 'test' && level === 'info') return;
  const line = JSON.stringify({ t: new Date().toISOString(), level, event, ...data });
  (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(line);
};
module.exports = {
  info: (event, data = {}) => write('info', event, data),
  warn: (event, data = {}) => write('warn', event, data),
  error: (event, data = {}) => write('error', event, data),
};
