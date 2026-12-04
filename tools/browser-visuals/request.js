/** Non-volatile socket request with an acknowledgement timeout. */
export const requester = (socket, timeoutMs = 600) => (event, payload) => new Promise((resolve, reject) => {
  if (!socket.connected) { reject(new Error('Lightshow disconnected')); return; }
  const ack = (error, response) => error ? reject(new Error('Lightshow acknowledgement timed out')) : resolve(response);
  const send = socket.timeout(timeoutMs);
  if (payload === undefined) send.emit(event, ack); else send.emit(event, payload, ack);
});
