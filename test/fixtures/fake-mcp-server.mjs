// A stdio MCP server for the checks: one JSON-RPC message per line, after a banner line like many `npx` servers print. Its
// tools are `echo` and `secret_is_set`, which says whether FAKE_KEY has a value (never the value).
import { createInterface } from 'node:readline';

const TOOLS = [
  { name: 'echo', description: 'Returns the text.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
  { name: 'secret_is_set', description: 'Whether FAKE_KEY has a value.', inputSchema: { type: 'object', properties: {} } },
];

const text = (value) => ({ content: [{ type: 'text', text: String(value) }] });

function answer({ method, params }) {
  if (method === 'initialize') return { result: { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1.0.0' } } };
  if (method === 'tools/list') return { result: { tools: TOOLS } };
  if (method === 'tools/call' && params?.name === 'echo') return { result: text(params.arguments?.text ?? '') };
  if (method === 'tools/call' && params?.name === 'secret_is_set') return { result: text(Boolean(process.env.FAKE_KEY)) };
  return { error: { code: -32601, message: `unknown method ${method}` } };
}

process.stdout.write('fake-mcp-server is ready\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  // A notification gets no answer.
  if (message.id === undefined) return;
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, ...answer(message) })}\n`);
});
