const shapes = {
  auth: ['ticket'],
  join: ['gameId'],
  start: [],
  bid: ['quantity', 'face'],
  challenge: []
};

export function parseMessage(data) {
  if (typeof data !== 'string' || Buffer.byteLength(data) > 1024) return null;
  let message;
  try {
    message = JSON.parse(data);
  } catch {
    return null;
  }
  if (!message || Array.isArray(message) || typeof message !== 'object' ||
      !Object.hasOwn(shapes, message.type) ||
      Object.keys(message).length !== 2 || !Object.hasOwn(message, 'payload') ||
      !message.payload || Array.isArray(message.payload) || typeof message.payload !== 'object') {
    return null;
  }
  const keys = shapes[message.type];
  if (Object.keys(message.payload).length !== keys.length ||
      !keys.every((key) => Object.hasOwn(message.payload, key))) return null;
  if (message.type === 'auth' &&
      (typeof message.payload.ticket !== 'string' || !message.payload.ticket)) return null;
  if (message.type === 'join' &&
      (typeof message.payload.gameId !== 'string' ||
       !/^[0-9a-f]{24}$/i.test(message.payload.gameId))) return null;
  if (message.type === 'bid' &&
      (!Number.isSafeInteger(message.payload.quantity) ||
       !Number.isInteger(message.payload.face))) return null;
  return message;
}
