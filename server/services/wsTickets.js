// server/services/wsTickets.js — short-lived, single-use tickets for opening
// the WebSocket without putting the long-lived JWT in the URL.
const crypto = require('crypto');

const TTL_MS = 30 * 1000;
const tickets = new Map(); // ticket -> { userId, sid, exp }

function sweep() {
  const now = Date.now();
  for (const [t, v] of tickets) if (v.exp <= now) tickets.delete(t);
}
const timer = setInterval(sweep, 30 * 1000);
if (timer.unref) timer.unref();

function issueWsTicket({ userId, sid }) {
  if (tickets.size > 50000) sweep(); // bound memory under abuse
  const ticket = crypto.randomBytes(24).toString('hex');
  tickets.set(ticket, { userId, sid: sid || null, exp: Date.now() + TTL_MS });
  return ticket;
}

// Returns { userId, sid } once, or null. Consumed on first use.
function redeemWsTicket(ticket) {
  if (typeof ticket !== 'string') return null;
  const v = tickets.get(ticket);
  if (!v) return null;
  tickets.delete(ticket);
  if (v.exp <= Date.now()) return null;
  return { userId: v.userId, sid: v.sid };
}

module.exports = { issueWsTicket, redeemWsTicket };
