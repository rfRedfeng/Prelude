export const hexByte = b => b.toString(16).padStart(2, '0').toUpperCase();
export const word = (a, b, value, ack) => ({ a, b, value, ack });
export const frame = (a, b, label, data, check, words) => ({ a, b, label, data, check, words });
