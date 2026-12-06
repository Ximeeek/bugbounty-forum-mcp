import { z } from 'zod';
import { ForumError } from './errors.js';
import { unicodePrefix } from './unicode.js';

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const USER_PATTERN = /^[0-9a-f]{8}$/i;
// UUID case is presentation, never identity. Normalize before graph checks,
// pagination deduplication, or citation URLs can observe an upstream spelling.
const id = z.string().regex(UUID_PATTERN).transform(value => value.toLowerCase());
const count = z.number().int().nonnegative();
export const FlairSchema = z.object({ id, label: z.string(), description: z.string().nullish(), color: z.string().nullish() });
export const AuthorSchema = z.object({
  odai: z.string().nullish(), nickname: z.string().nullish(), avatar: z.string().nullish(),
  karma: z.number().nullish(), is_moderator: z.boolean().optional(),
  flairs: z.array(z.object({ label: z.string(), color: z.string().nullish(), icon: z.string().nullish() })).nullish(),
  post_count: count.nullish(), comment_count: count.nullish(), followers_count: count.nullish(),
  created_at: z.string().nullish(),
});
export const PostSchema = z.object({
  id, title: z.string().nullable(), content: z.string().nullable(), post_type: z.string().optional(),
  author: AuthorSchema.nullable(), flair: FlairSchema.nullish(),
  created_at: z.string(), updated_at: z.string().nullish(),
  upvotes: z.number().int().default(0), downvotes: z.number().int().default(0),
  comment_count: count, is_deleted: z.boolean().default(false),
  deleted_by_mod: z.boolean().default(false), is_pinned: z.boolean().default(false),
  image_url: z.string().nullish(), video_url: z.string().nullish(),
  media_urls: z.array(z.string()).nullish(),
  poll_options: z.array(z.object({ id, option_text: z.string(), votes: count, display_order: z.number().int().optional() })).nullish(),
});
export const CommentSchema = z.object({
  id, post_id: id, content: z.string().nullable(), author: AuthorSchema.nullable(),
  parent_comment_id: id.nullish(), post_title: z.string().nullish(),
  created_at: z.string(), updated_at: z.string().nullish(),
  upvotes: z.number().int().default(0), downvotes: z.number().int().default(0),
  is_deleted: z.boolean().default(false), deleted_by_mod: z.boolean().default(false),
  replies: z.array(z.unknown()).optional(),
});
export const ListingSchema = z.object({
  posts: z.array(PostSchema), bottom_posts: z.array(PostSchema).default([]),
  comments: z.array(CommentSchema).default([]), total: count,
  page: z.number().int().positive(), page_size: z.number().int().positive(),
});
export type RawPost = z.infer<typeof PostSchema>;
export type RawComment = z.infer<typeof CommentSchema>;
export type RawAuthor = z.infer<typeof AuthorSchema>;
export type RawFlair = z.infer<typeof FlairSchema>;

export function parse<T>(schema: z.ZodType<T>, data: unknown, context: string): T {
  const result = schema.safeParse(data);
  if (!result.success) throw new ForumError('SCHEMA_CHANGED', 'The public forum response no longer matches the expected ' + context + ' format.', {
    issues: result.error.issues.slice(0, 5).map(issue => ({ path: issue.path.join('.'), code: issue.code })),
  });
  return result.data;
}

export function postId(input: string): string {
  if (UUID_PATTERN.test(input)) return input.toLowerCase();
  let url: URL;
  try { url = new URL(input); } catch { throw new ForumError('INVALID_POST', 'Use a post UUID or an HTTPS bugbounty.forum/post/UUID URL.'); }
  const match = /^\/post\/([^/]+)(?:\/comment\/[^/]+)?\/?$/.exec(url.pathname);
  if (url.protocol !== 'https:' || url.hostname !== 'bugbounty.forum' || url.port || url.username || url.password || !match?.[1] || !UUID_PATTERN.test(match[1])) {
    throw new ForumError('INVALID_POST', 'Only public HTTPS bugbounty.forum post URLs are accepted.');
  }
  return match[1].toLowerCase();
}

export function userId(input: string): string {
  if (USER_PATTERN.test(input)) return input.toLowerCase();
  let url: URL;
  try { url = new URL(input); } catch { throw new ForumError('INVALID_USER', 'Use the public eight-character author ID or an HTTPS bugbounty.forum/u/ID URL.'); }
  const match = /^\/u\/([0-9a-f]{8})\/?$/i.exec(url.pathname);
  if (url.protocol !== 'https:' || url.hostname !== 'bugbounty.forum' || url.port || url.username || url.password || !match?.[1]) throw new ForumError('INVALID_USER', 'Only public HTTPS bugbounty.forum/u/ID profile URLs are accepted.');
  return match[1].toLowerCase();
}

export function safeHttpUrl(input: string | null | undefined): string | undefined {
  if (!input) return undefined;
  try { const url = new URL(input); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : undefined; } catch { return undefined; }
}

export function normalizeAuthor(author: RawAuthor | null | undefined) {
  if (!author) return null;
  const publicId = author.odai && USER_PATTERN.test(author.odai) ? author.odai.toLowerCase() : null;
  return {
    id: publicId, nickname: author.nickname ?? null,
    url: publicId ? 'https://bugbounty.forum/u/' + publicId : null,
    karma: author.karma ?? null, moderator: author.is_moderator ?? false,
    badges: (author.flairs ?? []).map(item => ({ label: item.label })),
  };
}

export class TextBudget {
  remaining: number;
  constructor(public perItem: number, total = 80_000) { this.remaining = total; }
  take(text: string) {
    const content = unicodePrefix(text, Math.min(this.perItem, this.remaining));
    this.remaining -= content.length;
    return { content, contentLength: text.length, contentTruncated: content.length < text.length };
  }
}

export function normalizePost(post: RawPost, budget: TextBudget) {
  const deleted = post.is_deleted || post.deleted_by_mod;
  const body = budget.take(deleted ? '[deleted]' : post.content ?? '');
  const pollOptions = deleted ? [] : [...(post.poll_options ?? [])].sort((left, right) => (left.display_order ?? 0) - (right.display_order ?? 0)).map(option => {
    const bounded = budget.take(option.option_text);
    return { id: option.id, text: bounded.content, textLength: bounded.contentLength, textTruncated: bounded.contentTruncated, votes: option.votes, displayOrder: option.display_order ?? null };
  });
  return {
    id: post.id, url: 'https://bugbounty.forum/post/' + post.id,
    title: deleted ? '[deleted]' : post.title ?? '', ...body,
    contentTruncated: body.contentTruncated || pollOptions.some(option => option.textTruncated),
    author: deleted ? null : normalizeAuthor(post.author), type: post.post_type ?? 'text',
    flair: post.flair ? { id: post.flair.id, label: post.flair.label, description: post.flair.description ?? null } : null,
    createdAt: post.created_at, updatedAt: post.updated_at ?? null,
    upvotes: post.upvotes, downvotes: post.downvotes, reportedCommentCount: post.comment_count,
    deleted, pinned: post.is_pinned,
    pollOptions,
    mediaUrls: deleted ? [] : [...new Set([post.image_url, post.video_url, ...(post.media_urls ?? [])].map(safeHttpUrl).filter((url): url is string => Boolean(url)))],
  };
}

export function normalizeComment(comment: RawComment, budget: TextBudget, parent: string | null = comment.parent_comment_id ?? null, depth: number | null = null) {
  const deleted = comment.is_deleted || comment.deleted_by_mod;
  return {
    id: comment.id, postId: comment.post_id, parentCommentId: parent, depth,
    parentRelationshipKnown: depth !== null || comment.parent_comment_id !== undefined,
    url: 'https://bugbounty.forum/post/' + comment.post_id + '#comment-' + comment.id,
    threadUrl: 'https://bugbounty.forum/post/' + comment.post_id,
    ...(comment.post_title ? { postTitle: comment.post_title } : {}),
    ...budget.take(deleted ? '[deleted]' : comment.content ?? ''),
    author: deleted ? null : normalizeAuthor(comment.author),
    createdAt: comment.created_at, updatedAt: comment.updated_at ?? null,
    upvotes: comment.upvotes, downvotes: comment.downvotes, deleted,
  };
}

export type NormalizedComment = ReturnType<typeof normalizeComment>;

export function flattenComments(input: unknown, expectedPostId: string) {
  if (!Array.isArray(input)) throw new ForumError('SCHEMA_CHANGED', 'Expected a public comments array.');
  const roots: unknown[] = input;
  const stack = roots.map(value => ({ value, parent: null as string | null, depth: 0 })).reverse();
  const seen = new Set<string>();
  const comments: { raw: RawComment; parent: string | null; depth: number }[] = [];
  while (stack.length) {
    const entry = stack.pop()!;
    if (entry.depth > 100 || comments.length >= 10_000) throw new ForumError('RESPONSE_TOO_LARGE', 'The comment tree exceeds the safe traversal limit.');
    const raw = parse(CommentSchema, entry.value, 'comment');
    if (raw.post_id !== expectedPostId.toLowerCase() || seen.has(raw.id)) throw new ForumError('SCHEMA_CHANGED', 'The comments contain a duplicate ID or an unexpected parent post.');
    if (entry.parent && raw.parent_comment_id && raw.parent_comment_id !== entry.parent) throw new ForumError('SCHEMA_CHANGED', 'A nested comment has an inconsistent parent ID.');
    const parent = entry.parent ?? raw.parent_comment_id ?? null;
    if (parent === raw.id) throw new ForumError('SCHEMA_CHANGED', 'A comment cannot be its own parent.');
    seen.add(raw.id);
    comments.push({ raw, parent, depth: entry.depth });
    for (const child of [...(raw.replies ?? [])].reverse()) stack.push({ value: child, parent: raw.id, depth: entry.depth + 1 });
  }
  const missingParentIds = [...new Set(comments.flatMap(item => item.parent && !seen.has(item.parent) ? [item.parent] : []))];
  const rootsWithParents = comments.filter(item => item.depth === 0 && item.parent !== null).length;
  return { comments, rootCount: roots.length, visibleCount: comments.filter(item => !item.raw.is_deleted && !item.raw.deleted_by_mod).length,
    graphComplete: missingParentIds.length === 0 && rootsWithParents === 0, missingParentIds, rootsWithParents };
}
