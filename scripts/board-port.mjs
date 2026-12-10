// The port the Board listens on: PORT, as the server reads it (server/config.ts), else 47831.
export const DEFAULT_PORT = 47831;
export function boardPort(env = process.env) {
  if (env.PORT === undefined || env.PORT === '') return DEFAULT_PORT;
  const port = Number(env.PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error(`PORT must be a whole number from 1 to 65535, not "${env.PORT}".`);
  return port;
}
export const boardOrigin = (env = process.env) => `http://127.0.0.1:${boardPort(env)}`;
