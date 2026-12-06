import { z } from 'zod';
import { ForumHttpClient } from './http.js';
import { errorDetails, ForumError } from './errors.js';
import { AuthorSchema, CommentSchema, FlairSchema, ListingSchema, PostSchema, TextBudget, UUID_PATTERN,
  flattenComments, normalizeAuthor, normalizeComment, normalizePost, parse, postId, userId,
  type NormalizedComment } from './schema.js';

export type Sort = 'new' | 'hot' | 'rising' | 'top' | 'best' | 'controversial';
export interface ListOptions { sort?: Sort; page?: number; pageSize?: number; excludeFlairIds?: string[]; maxContentChars?: number; fresh?: boolean; signal?: AbortSignal }
export interface SearchOptions extends ListOptions { query: string; searchType?: 'all' | 'posts' | 'comments'; commentOffset?: number; commentLimit?: number }
export interface ThreadOptions { post: string; commentOffset?: number; maxComments?: number; maxContentChars?: number; fresh?: boolean; signal?: AbortSignal }
type HttpResult = Awaited<ReturnType<ForumHttpClient['get']>>;
function source(result: HttpResult) { return { forum: 'bugbounty.forum', endpoint: result.sourceUrl, fetchedAt: result.fetchedAt, cacheHit: result.cacheHit, transport: 'anonymous_public_frontend_api', evidenceType: 'community_discussion' }; }
function pagination(page: number, pageSize: number, length: number, total?: number) {
  return { page, pageSize, returned: length, reportedTotal: total ?? null, nextPage: length >= pageSize && (total === undefined || page * pageSize < total) ? page + 1 : null,
    totalVerified: false, basis: total === undefined ? 'full_page_may_have_more_including_tombstones' : 'upstream_count_and_page_length' };
}
function params(options: ListOptions) {
  return { sort: options.sort ?? 'new', page: options.page ?? 1, page_size: options.pageSize ?? 20,
    exclude_flair_ids: options.excludeFlairIds?.length ? options.excludeFlairIds.join(',') : undefined };
}

export class ForumClient {
  constructor(readonly http: ForumHttpClient) {}

  async listPosts(options: ListOptions = {}) {
    const result = await this.http.get('/posts', params(options), options);
    const data = parse(ListingSchema, result.data, 'post listing');
    const budget = new TextBudget(options.maxContentChars ?? 2000);
    const warnings: string[] = [];
    if (!data.posts.length && !data.bottom_posts.length && data.total > 0) {
      if ((data.page - 1) * data.page_size >= data.total) warnings.push('This page is beyond the upstream reported result window. No later page is advertised; the total is not independently verified.');
      else if (data.page === 1 && ['hot', 'rising'].includes(options.sort ?? 'new')) warnings.push('This first-page sort returned no posts despite a positive upstream total. Try sort=new; Hot/Rising may have no recent entries. No fallback sort was silently substituted.');
      else warnings.push('This page returned no posts within the upstream reported result window. Counts and ordering can change between reads; no later page or different sort was silently substituted.');
    }
    return { posts: data.posts.map(post => normalizePost(post, budget)), lowerRankedPosts: data.bottom_posts.map(post => normalizePost(post, budget)),
      sort: options.sort ?? 'new', pagination: pagination(data.page, data.page_size, new Set([...data.posts, ...data.bottom_posts].map(post => post.id)).size, data.total), source: source(result), warnings };
  }

  async search(options: SearchOptions) {
    const searchType = options.searchType ?? 'all';
    const result = await this.http.get('/posts', { ...params(options), search: options.query, search_type: searchType }, options);
    const data = parse(ListingSchema, result.data, 'search');
    const budget = new TextBudget(options.maxContentChars ?? 2000);
    const offset = options.commentOffset ?? 0;
    const limit = options.commentLimit ?? 20;
    const comments = data.comments.slice(offset, offset + limit).map(comment => normalizeComment(comment, budget));
    return {
      query: options.query, searchType, matching: 'native_forum_search_not_a_verified_exact_or_boolean_match',
      posts: searchType === 'comments' ? [] : data.posts.map(post => normalizePost(post, budget)),
      lowerRankedPosts: searchType === 'comments' ? [] : data.bottom_posts.map(post => normalizePost(post, budget)),
      comments: searchType === 'posts' ? [] : comments,
      postPagination: searchType === 'comments' ? null : pagination(data.page, data.page_size, new Set([...data.posts, ...data.bottom_posts].map(post => post.id)).size, data.total),
      commentCoverage: searchType === 'posts' ? null : {
        mode: 'local_window_of_upstream_matches', offset, limit, returned: comments.length,
        returnedByUpstream: data.comments.length, nextOffset: offset + comments.length < data.comments.length ? offset + comments.length : null,
        upstreamPaginationIgnored: true, upstreamReportedTotal: data.total, exhaustive: false,
        notice: 'The backend ignores page/page_size for comment matches. Its total describes posts (site-wide in comments-only mode), never comment matches. Use commentOffset for the returned match set; it is not a stable snapshot across live updates or proof of exhaustive search.',
      },
      source: source(result), warnings: ['Search hits are discovery evidence. Read the full thread before using a claim. Search result ordering may change between calls.'],
    };
  }

  async readPost(post: string, options: { maxContentChars?: number; fresh?: boolean; signal?: AbortSignal } = {}) {
    const id = postId(post);
    const result = await this.http.get('/posts/' + id, {}, { fresh: options.fresh ?? true, signal: options.signal });
    const raw = parse(PostSchema, result.data, 'post');
    if (raw.id !== id) throw new ForumError('SCHEMA_CHANGED', 'The requested and returned post IDs differ.');
    return { post: normalizePost(raw, new TextBudget(options.maxContentChars ?? 15_000)), source: source(result), commentsIncluded: false };
  }

  async readThread(options: ThreadOptions) {
    const id = postId(options.post);
    const result = await this.http.get('/posts/' + id, {}, { fresh: options.fresh ?? true, signal: options.signal });
    const raw = parse(PostSchema, result.data, 'post');
    if (raw.id !== id) throw new ForumError('SCHEMA_CHANGED', 'The requested and returned post IDs differ.');
    const budget = new TextBudget(options.maxContentChars ?? 15_000);
    const post = normalizePost(raw, budget);
    const offset = options.commentOffset ?? 0;
    const limit = options.maxComments ?? 50;
    try {
      const response = await this.http.get('/posts/' + id + '/comments', {}, { fresh: options.fresh ?? true, signal: options.signal });
      const tree = flattenComments(response.data, id);
      const selected = tree.comments.slice(offset, offset + limit);
      const comments = selected.map(item => normalizeComment(item.raw, budget, item.parent, item.depth));
      const allIncluded = offset === 0 && comments.length === tree.comments.length;
      return { post, comments, source: source(result), commentSource: source(response), coverage: {
        offset, limit, returned: comments.length, totalReturnedByUpstream: tree.comments.length,
        rootCount: tree.rootCount, visibleCount: tree.visibleCount, deletedCount: tree.comments.length - tree.visibleCount,
        reportedCommentCount: raw.comment_count, matchesReportedVisibleCount: tree.visibleCount === raw.comment_count,
        allReturnedCommentsIncluded: allIncluded,
        completeAgainstReportedCount: allIncluded && tree.graphComplete && tree.visibleCount === raw.comment_count,
        graphComplete: tree.graphComplete, missingParentIds: tree.missingParentIds,
        contentTruncated: post.contentTruncated || comments.some(comment => comment.contentTruncated),
        nextOffset: offset + comments.length < tree.comments.length ? offset + comments.length : null,
        upstreamCommentPagination: false, ordering: 'upstream_tree_preorder', snapshotAtomic: false,
        warnings: [...(!tree.graphComplete ? ['Some reply parents are missing or incorrectly rooted in the upstream response.'] : []),
          ...(tree.visibleCount !== raw.comment_count ? ['The visible node count differs from the post counter; the post and replies are separate live requests.'] : []),
          ...(raw.is_deleted || raw.deleted_by_mod ? ['The post is deleted. Tombstones and surviving comments are retained.'] : [])],
      } };
    } catch (error) {
      if (error instanceof ForumError && error.code === 'CANCELLED') throw error;
      return { post, comments: [] as NormalizedComment[], source: source(result), commentSource: null, coverage: {
        offset, limit, returned: 0, totalReturnedByUpstream: null, rootCount: null, visibleCount: null, deletedCount: null,
        reportedCommentCount: raw.comment_count, matchesReportedVisibleCount: false,
        allReturnedCommentsIncluded: false, completeAgainstReportedCount: false, graphComplete: false, missingParentIds: [] as string[], contentTruncated: post.contentTruncated,
        nextOffset: null, upstreamCommentPagination: false, ordering: 'upstream_tree_preorder', snapshotAtomic: false,
        warnings: ['The post was read, but its comments could not be read. Do not treat this as an empty conversation.'], error: errorDetails(error),
      } };
    }
  }

  async readComment(post: string, commentId: string, options: { maxContentChars?: number; fresh?: boolean; signal?: AbortSignal } = {}) {
    const id = postId(post);
    if (!UUID_PATTERN.test(commentId)) throw new ForumError('INVALID_COMMENT', 'Use a comment UUID.');
    const requestedCommentId = commentId.toLowerCase();
    const result = await this.http.get('/posts/' + id + '/comments', {}, { fresh: options.fresh ?? true, signal: options.signal });
    const tree = flattenComments(result.data, id);
    const target = tree.comments.find(item => item.raw.id === requestedCommentId);
    if (!target) throw new ForumError('NOT_FOUND', 'This comment was not present in the public thread response.');
    const budget = new TextBudget(options.maxContentChars ?? 15_000);
    const ancestors: typeof tree.comments = [];
    let parent = target.parent;
    const visited = new Set([target.raw.id]);
    while (parent) { const entry = tree.comments.find(item => item.raw.id === parent); if (!entry || visited.has(entry.raw.id)) break; visited.add(entry.raw.id); ancestors.unshift(entry); parent = entry.parent; }
    const comment = normalizeComment(target.raw, budget, target.parent, target.depth);
    const normalizedAncestors = ancestors.map(item => normalizeComment(item.raw, budget, item.parent, item.depth));
    return { comment, ancestors: normalizedAncestors,
      directReplyIds: tree.comments.filter(item => item.parent === target.raw.id).map(item => item.raw.id), source: source(result),
      coverage: { totalReturnedByUpstream: tree.comments.length, graphComplete: tree.graphComplete, missingParentIds: tree.missingParentIds,
        context: 'ancestors_and_direct_reply_ids', contentTruncated: comment.contentTruncated || normalizedAncestors.some(entry => entry.contentTruncated) } };
  }

  async listFlairs(options: { fresh?: boolean; signal?: AbortSignal } = {}) {
    const result = await this.http.get('/flairs', {}, options);
    const data = parse(z.array(FlairSchema), result.data, 'flairs');
    return { flairs: data.map(flair => ({ id: flair.id, label: flair.label, description: flair.description ?? null })),
      source: source(result), notice: 'These are native forum flairs mixing post formats and technical topics, not an exhaustive vulnerability taxonomy. Listings/search support excluding flair IDs, not positive inclusion.' };
  }

  async userProfile(user: string, options: { fresh?: boolean; signal?: AbortSignal } = {}) {
    const id = userId(user);
    const result = await this.http.get('/users/' + id, {}, options);
    const raw = parse(AuthorSchema, result.data, 'public author profile');
    if (raw.odai?.toLowerCase() !== id) throw new ForumError('SCHEMA_CHANGED', 'The requested and returned public user IDs differ.');
    return { user: normalizeAuthor(raw), counts: { posts: raw.post_count ?? null, comments: raw.comment_count ?? null, followers: raw.followers_count ?? null },
      joinedAt: raw.created_at ?? null, source: source(result), notice: 'Badges, karma and public counts do not verify vulnerability claims or authorize tests. Counts may exclude tombstones.' };
  }

  async userActivity(user: string, kind: 'posts' | 'comments', options: { page?: number; pageSize?: number; maxContentChars?: number; fresh?: boolean; signal?: AbortSignal } = {}) {
    const id = userId(user);
    const page = options.page ?? 1;
    const pageSize = options.pageSize ?? 20;
    const result = await this.http.get('/users/' + id + '/' + kind, { page, page_size: pageSize }, options);
    const budget = new TextBudget(options.maxContentChars ?? 2000);
    const records = kind === 'posts'
      ? parse(z.array(PostSchema), result.data, 'public user posts').map(post => normalizePost(post, budget))
      : parse(z.array(CommentSchema), result.data, 'public user comments').map(comment => normalizeComment(comment, budget));
    return { userId: id, kind, records, pagination: pagination(page, pageSize, records.length), source: source(result),
      notice: 'A full page only indicates that another page is possible. Public counters may exclude deleted records; they are not used to end pagination.' };
  }

  async status(fresh = true, signal?: AbortSignal) {
    const result = await this.listPosts({ sort: 'new', pageSize: 1, maxContentChars: 100, fresh, signal });
    const sample = result.posts[0] ?? result.lowerRankedPosts[0];
    return { liveReadable: Boolean(sample), state: sample ? 'public_posts_readable' : 'no_public_posts_returned',
      authentication: 'anonymous_no_key_required', storage: 'bounded_memory_cache_only_no_local_mirror', samplePost: sample ? { id: sample.id, title: sample.title, url: sample.url } : null,
      upstreamReportedTotal: result.pagination.reportedTotal, source: result.source, transport: this.http.status(),
      knownLimitations: ['The anonymous frontend API is undocumented and can change.', 'Hot/Rising can return no rows while New contains posts.', 'Comment search ignores backend pagination and its total is not a comment-match count.', 'No operator-published quota was found; local pacing is not a service entitlement.'] };
  }
}
