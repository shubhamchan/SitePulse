// Stand-in for socket.io Server: records emitted events for assertions.
const emitted = [];
class Server {
  constructor() {}
  use() {}
  on() {}
  to(room) { return { emit: (event, payload) => emitted.push({ room, event, payload }) }; }
}
module.exports = { Server, emitted };
