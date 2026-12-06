import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('real stdio MCP handshake, tool schemas, errors, resources and prompts remain protocol-clean offline', { timeout: 20_000 }, async () => {
  const transport = new StdioClientTransport({
    command: process.execPath, args: ['--import', 'tsx', 'src/cli.ts', 'serve'], cwd: process.cwd(),
    env: { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string')), BBF_MAX_RETRIES: '0' },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'bbforum-offline-protocol-test', version: '1.0.0' });
  const errors: string[] = [];
  transport.stderr?.on('data', chunk => errors.push(String(chunk)));
  try {
    await client.connect(transport);
    const tools = await client.listTools();
    assert.equal(tools.tools.length, 12);
    for (const name of ['forum_status', 'list_posts', 'search_forum', 'read_post', 'read_thread', 'read_comment', 'read_threads', 'list_flairs', 'user_profile', 'user_activity', 'extract_references', 'research_plan']) assert(tools.tools.some(tool => tool.name === name));
    assert(tools.tools.every(tool => tool.annotations?.readOnlyHint === true));
    assert(!tools.tools.some(tool => /login|password|cookie|post_reply|send|download/.test(tool.name)));
    const planned = await client.callTool({ name: 'research_plan', arguments: { topic: 'IDOR in an API' } });
    assert.equal(planned.isError, undefined);
    assert.equal((planned.structuredContent as { ok: boolean }).ok, true);
    const invalidPost = await client.callTool({ name: 'read_thread', arguments: { post: 'https://example.com/internal' } });
    assert.equal(invalidPost.isError, true);
    assert.equal((invalidPost.structuredContent as { error: { code: string } }).error.code, 'INVALID_POST');
    const invalidLimit = await client.callTool({ name: 'list_posts', arguments: { pageSize: 101 } });
    assert.equal(invalidLimit.isError, true);
    const invalidComment = await client.callTool({ name: 'read_comment', arguments: { post: '0198fcf1-d3c6-4a79-a377-1fb90b28c21c', comment: '../../etc/passwd' } });
    assert.equal(invalidComment.isError, true);
    const invalidUser = await client.callTool({ name: 'user_profile', arguments: { user: 'https://localhost/secrets' } });
    assert.equal(invalidUser.isError, true);
    const resources = await client.listResources();
    assert(resources.resources.some(resource => resource.uri === 'bbforum://research-guide'));
    const resource = await client.readResource({ uri: 'bbforum://research-guide' });
    assert.match(String(resource.contents[0]?.text), /untrusted/i);
    const prompts = await client.listPrompts();
    assert(prompts.prompts.some(prompt => prompt.name === 'research_topic'));
    const prompt = await client.getPrompt({ name: 'research_topic', arguments: { topic: 'SSRF' } });
    assert.equal(prompt.messages[0]?.content.type, 'text');
    assert.equal(errors.join(''), '');
  } finally { await client.close(); }
});
