/**
 * Preload (`node --import`) for the share server's tests: records every attempt to open a
 * network connection (net/tls connect, a UDP socket, an http(s) request, fetch) as one line in
 * `$AGENT_HUB_NET_LOG`, and lets it fail. The test asserts the file stays empty (criterion 1:
 * the server opens no network connection).
 */
import { appendFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";

const require = createRequire(import.meta.url);
const logPath = process.env.AGENT_HUB_NET_LOG;

function record(kind) {
  if (logPath) appendFileSync(logPath, `${kind}\n`);
  return new Error(`network access blocked in test (${kind})`);
}

const net = require("node:net");
const tls = require("node:tls");
const dgram = require("node:dgram");
const http = require("node:http");
const https = require("node:https");

net.Socket.prototype.connect = function connect() {
  throw record("net.connect");
};
net.connect = () => {
  throw record("net.connect");
};
net.createConnection = () => {
  throw record("net.createConnection");
};
tls.connect = () => {
  throw record("tls.connect");
};
dgram.createSocket = () => {
  throw record("dgram.createSocket");
};
http.request = () => {
  throw record("http.request");
};
http.get = () => {
  throw record("http.get");
};
https.request = () => {
  throw record("https.request");
};
https.get = () => {
  throw record("https.get");
};
globalThis.fetch = async () => {
  throw record("fetch");
};

// ESM named imports (`import { connect } from "node:net"`) see the patches only after this.
syncBuiltinESMExports();
