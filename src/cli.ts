#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig } from './config.js';
import { errorDetails } from './errors.js';
import { createServer, VERSION } from './server.js';

async function main() {
  const command = process.argv[2] ?? 'serve';
  if (['help', '--help', '-h'].includes(command)) {
    console.log('bugbounty-forum-mcp ' + VERSION + '\n\nserve    Run read-only MCP over stdio (default).\ndoctor   Show local controls; no network request.\ncheck    Verify live public post access.\n\nNo account, API key, browser or local content mirror is required.\nOptional BBF_* process environment variables are documented in README.md.\n.env files are not automatically loaded. stdout is MCP JSON-RPC in serve mode.');
    return;
  }
  if (!['serve', 'doctor', 'check'].includes(command)) throw new Error('Unknown command. Use --help.');
  const config = loadConfig();
  if (command === 'doctor') { console.log(JSON.stringify({ version: VERSION, node: process.version, config, authentication: 'anonymous', storage: 'memory_only' }, null, 2)); return; }
  const { server, forum } = createServer(config);
  if (command === 'check') { const status = await forum.status(); console.log(JSON.stringify(status, null, 2)); if (!status.liveReadable) process.exitCode = 1; return; }
  let closing = false;
  const close = async () => { if (closing) return; closing = true; await server.close(); };
  process.once('SIGINT', () => { void close(); });
  process.once('SIGTERM', () => { void close(); });
  process.stdin.once('end', () => { void close(); });
  await server.connect(new StdioServerTransport());
}

main().catch(error => { console.error(JSON.stringify({ ok: false, error: errorDetails(error) })); process.exitCode = 1; });
