import { ObjectId } from 'mongodb';

export class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function gameId(c) {
  const value = c.req.param('id');
  if (!/^[0-9a-f]{24}$/i.test(value)) throw new RequestError(400, 'Invalid game ID.');
  return new ObjectId(value);
}

export async function readFields(c, keys) {
  const text = await c.req.text();
  if (!text && keys.length === 0) return {};
  if (c.req.header('content-type')?.split(';')[0].trim() !== 'application/json') {
    throw new RequestError(400, 'Send a JSON object.');
  }
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new RequestError(400, 'Invalid JSON.');
  }
  if (
    !body ||
    Array.isArray(body) ||
    typeof body !== 'object' ||
    Object.keys(body).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(body, key))
  ) {
    throw new RequestError(400, 'The request fields are invalid.');
  }
  return body;
}

export function credentials(body, signup = false) {
  if (
    typeof body.email !== 'string' ||
    body.email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email.trim())
  ) {
    throw new RequestError(400, 'Enter a valid email address.');
  }
  if (
    typeof body.password !== 'string' ||
    !body.password.length ||
    Buffer.byteLength(body.password, 'utf8') > 72 ||
    (signup && body.password.length < 8)
  ) {
    throw new RequestError(
      400,
      'Passwords must be at least 8 characters when registering and at most 72 bytes.'
    );
  }
  if (
    signup &&
    (typeof body.username !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{1,23}$/.test(body.username))
  ) {
    throw new RequestError(
      400,
      'Use 2–24 letters, digits, hyphens or underscores for your username. Start with a letter or digit.'
    );
  }
  return { ...body, email: body.email.trim().toLowerCase() };
}

export function coordinates({ x, y }) {
  if (![x, y].every((value) => Number.isInteger(value) && value >= 0 && value < 10)) {
    throw new RequestError(400, 'Choose a square from A1 to J10.');
  }
  return { x, y };
}
