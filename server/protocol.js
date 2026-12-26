export const PROTOCOL_VERSION = 1;
export const MAX_MESSAGE_BYTES = 64 * 1024;

export function serializeMessage(message) {
  return JSON.stringify(message);
}

export function parseMessage(buffer) {
  if (buffer.length > MAX_MESSAGE_BYTES) throw new Error('message_too_large');
  const value = JSON.parse(buffer.toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid_message');
  return value;
}

export function isHelloMessage(message) {
  return message?.type === 'hello' && message.protocolVersion === PROTOCOL_VERSION &&
    typeof message.sessionCapability === 'string' && Number.isInteger(message.lastSeq) && message.lastSeq >= 0;
}

export function isCommandMessage(message) {
  return message?.type === 'command' && typeof message.commandId === 'string' &&
    /^[A-Za-z0-9_-]{1,80}$/.test(message.commandId) && typeof message.roomId === 'string' && typeof message.action === 'string';
}
