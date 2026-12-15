import { randomUUID } from 'node:crypto';
import { sign, verify } from 'hono/jwt';

export function createTickets(db, secret) {
  const used = new Map();

  return {
    async issue(user, sessionKey) {
      if (!secret) throw new Error('TICKET_SECRET is not configured.');
      const exp = Math.floor(Date.now() / 1000) + 30;
      const ticket = await sign({
        sub: user.id,
        username: user.username,
        sid: sessionKey,
        jti: randomUUID(),
        exp
      }, secret);
      return { ticket, expiresIn: 30 };
    },

    async consume(ticket) {
      if (!secret || typeof ticket !== 'string' || ticket.length > 2048) return null;
      let claims;
      try {
        claims = await verify(ticket, secret, 'HS256');
      } catch {
        return null;
      }
      if (typeof claims.sub !== 'string' || typeof claims.username !== 'string' ||
          typeof claims.sid !== 'string' || typeof claims.jti !== 'string' ||
          !Number.isInteger(claims.exp) || claims.exp <= Math.floor(Date.now() / 1000)) {
        return null;
      }
      for (const [jti, expiresAt] of used) {
        if (expiresAt <= Date.now()) used.delete(jti);
      }
      if (used.has(claims.jti)) return null;
      used.set(claims.jti, claims.exp * 1000);
      let session;
      try {
        session = await db.collection('sessions').findOne({
          _id: claims.sid,
          expiresAt: { $gt: new Date() }
        });
      } catch (error) {
        used.delete(claims.jti);
        throw error;
      }
      if (!session || session.userId.toHexString() !== claims.sub) {
        used.delete(claims.jti);
        return null;
      }
      return { id: claims.sub, username: claims.username };
    }
  };
}
