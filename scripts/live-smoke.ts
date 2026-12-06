import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// These are opt-in LIVE tests, not imported by the offline test suite.
const AMA = '0198fcf1-d3c6-4a79-a377-1fb90b28c21c';
const transport = new StdioClientTransport({
  command: process.execPath, args: ['dist/cli.js', 'serve'], cwd: process.cwd(), stderr: 'pipe',
  env: { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string')), BBF_REQUEST_INTERVAL_MS: '1000', BBF_CACHE_TTL_MS: '300000' },
});
const client = new Client({ name: 'bbforum-live-acceptance', version: '1.0.0' });
const stderr: string[] = [];
transport.stderr?.on('data', data => stderr.push(String(data)));
const checks: { tool: string; passed: boolean; evidence: unknown }[] = [];
async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 90_000 });
  assert.notEqual(result.isError, true, name + ': ' + JSON.stringify(result.structuredContent));
  const envelope = result.structuredContent as { ok: boolean; data: any };
  assert.equal(envelope.ok, true, name);
  return envelope.data;
}
function pass(tool: string, evidence: unknown) { checks.push({ tool, passed: true, evidence }); console.log('PASS ' + tool + ' ' + JSON.stringify(evidence)); }

try {
  await client.connect(transport);
  const tools = await client.listTools();
  assert.equal(tools.tools.length, 12);
  pass('initialize/tools-list', { count: tools.tools.length, protocol: 'real_stdio_child_process' });
  const status = await call('forum_status');
  assert.equal(status.liveReadable, true);
  pass('forum_status', { liveReadable: status.liveReadable, reportedPosts: status.upstreamReportedTotal, fetchedAt: status.source.fetchedAt });

  const firstPage = await call('list_posts', { sort: 'new', pageSize: 2, page: 1 });
  const secondPage = await call('list_posts', { sort: 'new', pageSize: 2, page: 2 });
  assert.equal(firstPage.posts.length, 2);
  assert.equal(secondPage.posts.length, 2);
  assert.notEqual(firstPage.posts[0].id, secondPage.posts[0].id);
  pass('list_posts', { pages: [1, 2], firstIds: [firstPage.posts[0].id, secondPage.posts[0].id], nextPage: secondPage.pagination.nextPage });

  const search = await call('search_forum', { query: 'xss', searchType: 'all', pageSize: 3, commentLimit: 2 });
  assert(search.posts.length > 0);
  assert(search.comments.length > 0);
  assert.equal(search.commentCoverage.upstreamPaginationIgnored, true);
  const continued = await call('search_forum', { query: 'xss', searchType: 'all', pageSize: 3, commentLimit: 2, commentOffset: 2 });
  assert.notEqual(search.comments[0].id, continued.comments[0].id);
  pass('search_forum', { posts: search.posts.length, commentsReturned: search.comments.length, upstreamCommentMatches: search.commentCoverage.returnedByUpstream, continuedCommentId: continued.comments[0].id, continuationCacheHit: continued.source.cacheHit });

  const post = await call('read_post', { post: AMA, fresh: false });
  assert(post.post.content.length > 100);
  pass('read_post', { id: post.post.id, title: post.post.title, chars: post.post.contentLength, reportedComments: post.post.reportedCommentCount });
  const poll = await call('read_post', { post: '3344988f-8a9e-4943-bbdb-7376b403e061' });
  assert.equal(poll.post.type, 'poll');
  assert(poll.post.pollOptions.length >= 2);
  pass('read_post/poll', { id: poll.post.id, options: poll.post.pollOptions.map((option: any) => ({ text: option.text, votes: option.votes })) });
  const thread = await call('read_thread', { post: AMA, maxComments: 200, fresh: false });
  assert(thread.comments.length > 1);
  assert(thread.comments.some((comment: any) => comment.parentCommentId !== null));
  assert.equal(thread.coverage.allReturnedCommentsIncluded, true);
  assert.equal(thread.coverage.matchesReportedVisibleCount, true);
  assert.equal(thread.coverage.graphComplete, true);
  pass('read_thread', { nodes: thread.comments.length, visible: thread.coverage.visibleCount, deleted: thread.coverage.deletedCount, completeAgainstReportedCount: thread.coverage.completeAgainstReportedCount, contentTruncated: thread.coverage.contentTruncated });
  const window = await call('read_thread', { post: AMA, maxComments: 2, commentOffset: 2, fresh: false });
  assert.equal(window.comments[0].id, thread.comments[2].id);
  assert.equal(window.coverage.completeAgainstReportedCount, false);
  pass('read_thread/continuation', { offset: 2, returned: window.comments.length, nextOffset: window.coverage.nextOffset });

  const nested = thread.comments.find((comment: any) => comment.parentCommentId !== null && !comment.deleted);
  const comment = await call('read_comment', { post: AMA, comment: nested.id, fresh: false });
  assert.equal(comment.comment.id, nested.id);
  assert(comment.ancestors.length > 0);
  pass('read_comment', { id: comment.comment.id, ancestors: comment.ancestors.length, sourceUrl: comment.comment.url });

  const flairs = await call('list_flairs');
  assert(flairs.flairs.length > 0);
  pass('list_flairs', { count: flairs.flairs.length });
  const authorId = thread.post.author.id;
  const profile = await call('user_profile', { user: authorId });
  assert.equal(profile.user.id, authorId);
  pass('user_profile', { id: authorId, nickname: profile.user.nickname });
  const activity = await call('user_activity', { user: authorId, kind: 'comments', pageSize: 2 });
  assert(activity.records.length > 0);
  const activityTwo = await call('user_activity', { user: authorId, kind: 'comments', pageSize: 2, page: 2 });
  assert.notEqual(activity.records[0].id, activityTwo.records[0].id);
  pass('user_activity', { kind: 'comments', pages: [1, 2], counts: [activity.records.length, activityTwo.records.length] });

  const refs = await call('extract_references', { post: AMA, maxComments: 200, fresh: false });
  assert.equal(refs.extraction.externalUrlsFetched, false);
  pass('extract_references', { links: refs.links.length, codeBlocks: refs.codeBlocks.length, extraction: refs.extraction });
  const batch = await call('read_threads', { posts: [AMA, firstPage.posts[0].id], maxComments: 2, fresh: false });
  assert.equal(batch.attempted, 2);
  assert(batch.results.every((item: any) => item.ok));
  pass('read_threads', { requested: batch.requested, attempted: batch.attempted });
  const plan = await call('research_plan', { topic: 'IDOR authorization in APIs' });
  assert(plan.queries.length > 0 && plan.queries.length <= 4);
  pass('research_plan', { theme: plan.theme, queries: plan.queries });
  const guide = await client.readResource({ uri: 'bbforum://research-guide' });
  assert(guide.contents.length > 0);
  const prompt = await client.getPrompt({ name: 'research_topic', arguments: { topic: 'OAuth' } });
  assert(prompt.messages.length > 0);
  pass('resource/prompt', { resources: 1, prompts: 1 });
  assert.equal(stderr.join(''), '', 'MCP server stderr should remain clean.');
  const summary = { checkedAt: new Date().toISOString(), transport: 'stdio', live: true, mocked: false, passed: checks.length, checks };
  if (process.argv.includes('--record')) await writeFile('docs/live-validation-2026-12-06.json', JSON.stringify(summary, null, 2) + '\n');
  console.log(JSON.stringify({ ok: true, passed: checks.length, recorded: process.argv.includes('--record') }));
} finally { await client.close(); }
