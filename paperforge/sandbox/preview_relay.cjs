// A fixed TCP destination supports both HTTP and the development WebSocket.
const net = require("node:net");
const hostname = process.argv[1];
net.createServer((browser) => {
  const app = net.connect(3000, hostname);
  browser.on("error", () => app.destroy());
  app.on("error", () => browser.destroy());
  browser.on("close", () => app.destroy());
  app.on("close", () => browser.destroy());
  browser.pipe(app).pipe(browser);
}).listen(3000, "0.0.0.0");
