#!/usr/bin/env node
/**
 * colophon-ui — local preview UI for colophon (zero runtime deps beyond the core).
 *
 *   colophon-ui [port]        default 4173
 */
import { createUiServer, parsePort } from '../src/ui/server.js';

const port = parsePort(process.argv[2] || '4173');
if (!port) {
  console.error(`colophon-ui: invalid port: ${process.argv[2]}`);
  process.exit(2);
}

const server = createUiServer();
server.listen(port, '127.0.0.1', () => {
  // The token is part of the URL on purpose: it is what gates every route.
  console.log(`colophon ui running at http://127.0.0.1:${port}/?key=${server.uiToken}`);
});
