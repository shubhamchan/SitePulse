/* Socket.IO connection shared by the whole app, with a tiny pub/sub for components. */
import { useEffect, useRef } from 'react';
import { io } from 'socket.io-client';

let socket = null;
const listeners = new Map();

function dispatch(event, payload) {
  (listeners.get(event) || []).forEach((fn) => {
    try { fn(payload); } catch (e) { console.error(e); }
  });
}

export function connectRealtime(token) {
  disconnectRealtime();
  socket = io({ auth: { token }, transports: ['websocket', 'polling'], reconnectionDelayMax: 10000 });
  socket.onAny((event, payload) => dispatch(event, payload));
  socket.on('connect', () => dispatch('realtime:status', { connected: true }));
  socket.on('disconnect', () => dispatch('realtime:status', { connected: false }));
  return socket;
}

export function disconnectRealtime() {
  if (socket) {
    socket.offAny();
    socket.disconnect();
    socket = null;
  }
}

export const emit = (event, payload) => socket && socket.emit(event, payload);

export function subscribe(event, fn) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(fn);
  return () => listeners.get(event).delete(fn);
}

/** Subscribe a component to a realtime event for its lifetime. */
export function useRealtime(event, handler) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => subscribe(event, (p) => ref.current(p)), [event]);
}
