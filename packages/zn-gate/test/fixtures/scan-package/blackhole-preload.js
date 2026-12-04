'use strict';
// Test preload: when B9869_BLACKHOLE=1, every TCP connection goes to an unroutable address (10.255.255.1:81), which
// never answers, so the connect hangs as it would on a network that drops packets. A real socket is used, so the
// process keeps its handle open exactly as it would on a real black hole.
const net = require('net');
if (process.env.B9869_BLACKHOLE === '1') {
  const realConnect = net.connect;
  net.connect = net.createConnection = function blackholeConnect() {
    return realConnect({ host: '10.255.255.1', port: 81 });
  };
}
