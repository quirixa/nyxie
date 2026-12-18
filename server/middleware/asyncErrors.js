// server/middleware/asyncErrors.js — makes rejected promises from async
// Express 4 route handlers reach the error handler instead of becoming
// unhandled rejections (which crash Node 15+). Express 5 does this natively,
// so on 5.x this is a no-op. Must be required BEFORE any routes are created.
let major = 4;
try { major = parseInt(require('express/package.json').version.split('.')[0], 10); } catch (_) {}

if (major < 5) {
  try {
    const Layer = require('express/lib/router/layer');
    if (!Layer.prototype.__nyxieAsyncPatched) {
      Layer.prototype.handle_request = function handleRequest(req, res, next) {
        const fn = this.handle;
        if (fn.length > 3) return next(); // error-handling middleware: leave alone
        try {
          const ret = fn(req, res, next);
          if (ret && typeof ret.catch === 'function') ret.catch(next);
        } catch (err) {
          next(err);
        }
      };
      Layer.prototype.__nyxieAsyncPatched = true;
    }
  } catch (e) {
    console.error('asyncErrors: could not patch Express router:', e.message);
  }
}
