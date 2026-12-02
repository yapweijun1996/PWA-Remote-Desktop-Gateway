/** Abstract message channel. A real transport (wss) implements the same four members. */
export function channelPair() {
  const make = () => ({ handlers: [], closers: [], closed: false, peer: null });
  const a = make(), b = make();
  const wrap = (self, other) => ({
    send(message) {
      if (self.closed || other.closed) throw new Error('CHANNEL_CLOSED');
      const copy = JSON.parse(JSON.stringify(message));   // wire semantics: no shared references
      queueMicrotask(() => { if (!other.closed) for (const h of other.handlers) h(copy); });
    },
    onMessage(handler) { self.handlers.push(handler); },
    onClose(handler) { self.closers.push(handler); },
    close() {
      for (const side of [self, other]) if (!side.closed) { side.closed = true; queueMicrotask(() => side.closers.forEach(h => h())); }
    },
    get closed() { return self.closed; },
  });
  return [wrap(a, b), wrap(b, a)];
}
