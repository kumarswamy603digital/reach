import type { FetchError, FetchResult, RawPost } from "./types";

/**
 * Product Hunt developer-token setup (free):
 * 1. Sign in at https://api.producthunt.com/v2/oauth/applications.
 * 2. Create an application and copy its developer token.
 * 3. Store the token in a server-only secret such as PRODUCT_HUNT_TOKEN.
 * 4. Pass that value as `token` to `fetchProductHuntPosts`.
 *
 * Never expose this token in browser code or commit it to source control. Product
 * Hunt requires authentication even for public reads; review its API terms before
 * using the data commercially.
 */
const PRODUCT_HUNT_GRAPHQL_ENDPOINT =
  "https://api.producthunt.com/v2/api/graphql";

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_REQUEST_DELAY_MS = 250;
const DEFAULT_PRODUCTS_PER_PAGE = 50;
const DEFAULT_MAX_PRODUCT_PAGES = 10;
const DEFAULT_COMMENTS_PER_PAGE = 10;
const MAX_COMMENTS_PER_PRODUCT = 20;
const DAY_IN_MS = 24 * 60 * 60 * 1_000;

/** Same raw_posts insert shape as the other source fetchers. */
export type RawProductHuntPostInsert = Omit<RawPost, "source"> & {
  source: "producthunt";
};

interface PageInfo {
  hasNextPage?: boolean;
  endCursor?: string | null;
}

interface ProductHuntProduct {
  id?: unknown;
  name?: unknown;
  tagline?: unknown;
  url?: unknown;
  createdAt?: unknown;
}

interface ProductHuntComment {
  id?: unknown;
  body?: unknown;
  votesCount?: unknown;
  createdAt?: unknown;
}

interface ProductEdge {
  node?: ProductHuntProduct;
}

interface CommentEdge {
  node?: ProductHuntComment;
}

interface ProductsQueryData {
  posts?: {
    edges?: ProductEdge[];
    pageInfo?: PageInfo;
  };
}

interface CommentsQueryData {
  post?: {
    comments?: {
      edges?: CommentEdge[];
      pageInfo?: PageInfo;
    };
  } | null;
}

interface GraphQLErrorItem {
  message?: string;
}

interface GraphQLResponse<T> {
  data?: T;
  errors?: GraphQLErrorItem[];
}

export interface FetchProductHuntOptions {
  /** Product Hunt developer token; inject it from server-side secret storage. */
  token: string;
  timeoutMs?: number;
  requestDelayMs?: number;
  productsPerPage?: number;
  maxProductPages?: number;
  commentsPerPage?: number;
  now?: Date;
  fetchImpl?: typeof fetch;
}

interface GraphQLClientOptions {
  token: string;
  timeoutMs: number;
  requestDelayMs: number;
  fetchImpl: typeof fetch;
}

const PRODUCTS_QUERY = `
  query RecentProducts(
    $after: String
    $first: Int!
    $postedAfter: DateTime!
    $postedBefore: DateTime!
  ) {
    posts(
      after: $after
      first: $first
      order: NEWEST
      postedAfter: $postedAfter
      postedBefore: $postedBefore
    ) {
      edges {
        node {
          id
          name
          tagline
          url
          createdAt
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`;

const COMMENTS_QUERY = `
  query ProductComments($postId: ID!, $after: String, $first: Int!) {
    post(id: $postId) {
      comments(after: $after, first: $first, order: VOTES_COUNT) {
        edges {
          node {
            id
            body
            votesCount
            createdAt
          }
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
`;

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asFiniteNumber(value: unknown): number | null {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.name === "AbortError"
      ? "request timed out"
      : error.message;
  }

  return String(error);
}

function utcStartOfToday(now: Date): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
}

function createGraphQLClient(options: GraphQLClientOptions) {
  let lastRequestStartedAt = 0;

  return async function request<T>(
    query: string,
    variables: Record<string, unknown>,
  ): Promise<T> {
    const elapsed = Date.now() - lastRequestStartedAt;
    const delay = options.requestDelayMs - elapsed;
    if (delay > 0) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }

    lastRequestStartedAt = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs);

    try {
      const response = await options.fetchImpl(PRODUCT_HUNT_GRAPHQL_ENDPOINT, {
        method: "POST",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${options.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ query, variables }),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`Product Hunt returned HTTP ${response.status}`);
      }

      const payload = (await response.json()) as GraphQLResponse<T>;
      if (payload.errors?.length) {
        const messages = payload.errors
          .map((error) => error.message || "Unknown GraphQL error")
          .join("; ");
        throw new Error(`Product Hunt GraphQL error: ${messages}`);
      }
      if (!payload.data) {
        throw new Error("Product Hunt returned no GraphQL data");
      }

      return payload.data;
    } finally {
      clearTimeout(timeout);
    }
  };
}

async function fetchProducts(
  request: <T>(query: string, variables: Record<string, unknown>) => Promise<T>,
  postedAfter: string,
  postedBefore: string,
  productsPerPage: number,
  maxProductPages: number,
): Promise<ProductHuntProduct[]> {
  const products: ProductHuntProduct[] = [];
  let after: string | null = null;

  for (let page = 0; page < maxProductPages; page += 1) {
    const data: ProductsQueryData = await request(PRODUCTS_QUERY, {
      after,
      first: productsPerPage,
      postedAfter,
      postedBefore,
    });
    const connection = data.posts;
    const edges = Array.isArray(connection?.edges) ? connection.edges : [];

    for (const edge of edges) {
      if (edge.node) {
        products.push(edge.node);
      }
    }

    if (
      !connection?.pageInfo?.hasNextPage ||
      !connection.pageInfo.endCursor ||
      edges.length === 0
    ) {
      break;
    }

    after = connection.pageInfo.endCursor;
  }

  return products;
}

async function fetchTopComments(
  request: <T>(query: string, variables: Record<string, unknown>) => Promise<T>,
  productId: string,
  commentsPerPage: number,
): Promise<ProductHuntComment[]> {
  const comments: ProductHuntComment[] = [];
  let after: string | null = null;

  while (comments.length < MAX_COMMENTS_PER_PRODUCT) {
    const first = Math.min(
      commentsPerPage,
      MAX_COMMENTS_PER_PRODUCT - comments.length,
    );
    const data: CommentsQueryData = await request(COMMENTS_QUERY, {
      postId: productId,
      after,
      first,
    });
    const connection = data.post?.comments;
    const edges = Array.isArray(connection?.edges) ? connection.edges : [];

    for (const edge of edges) {
      if (edge.node) {
        comments.push(edge.node);
      }
    }

    if (
      !connection?.pageInfo?.hasNextPage ||
      !connection.pageInfo.endCursor ||
      edges.length === 0
    ) {
      break;
    }

    after = connection.pageInfo.endCursor;
  }

  // The API's VOTES_COUNT order is descending; sorting again is defensive.
  return comments
    .sort(
      (left, right) =>
        (asFiniteNumber(right.votesCount) ?? 0) -
        (asFiniteNumber(left.votesCount) ?? 0),
    )
    .slice(0, MAX_COMMENTS_PER_PRODUCT);
}

function mapComment(
  product: ProductHuntProduct,
  comment: ProductHuntComment,
  fetchedAt: string,
): RawProductHuntPostInsert | null {
  const productId = asString(product.id).trim();
  const commentId = asString(comment.id).trim();
  const productName = asString(product.name).trim();
  const tagline = asString(product.tagline).trim();
  const commentBody = asString(comment.body).trim();
  const createdAt = new Date(asString(comment.createdAt));

  if (
    !productId ||
    !commentId ||
    !commentBody ||
    Number.isNaN(createdAt.getTime())
  ) {
    return null;
  }

  return {
    source: "producthunt",
    external_id: `${productId}:${commentId}`,
    title: tagline ? `${productName} — ${tagline}` : productName,
    body: commentBody,
    url: asString(product.url),
    score: Math.trunc(asFiniteNumber(comment.votesCount) ?? 0),
    subreddit_or_repo: productName,
    created_at: createdAt.toISOString(),
    fetched_at: fetchedAt,
  };
}

/**
 * Fetches products launched today and yesterday (UTC), then emits one raw_posts
 * insert per top comment. Product launch records themselves are not emitted.
 */
export async function fetchProductHuntPosts(
  options: FetchProductHuntOptions,
): Promise<FetchResult> {
  const {
    token,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    requestDelayMs = DEFAULT_REQUEST_DELAY_MS,
    productsPerPage = DEFAULT_PRODUCTS_PER_PAGE,
    maxProductPages = DEFAULT_MAX_PRODUCT_PAGES,
    commentsPerPage = DEFAULT_COMMENTS_PER_PAGE,
    now = new Date(),
    fetchImpl = fetch,
  } = options;

  if (!token?.trim()) {
    throw new Error("A Product Hunt developer token is required");
  }
  if (Number.isNaN(now.getTime())) {
    throw new Error("now must be a valid Date");
  }
  if (
    timeoutMs <= 0 ||
    requestDelayMs < 0 ||
    productsPerPage <= 0 ||
    maxProductPages <= 0 ||
    commentsPerPage <= 0 ||
    commentsPerPage > MAX_COMMENTS_PER_PRODUCT
  ) {
    throw new Error("Product Hunt pagination and delay options are invalid");
  }

  const startOfToday = utcStartOfToday(now);
  const startOfYesterday = new Date(startOfToday.getTime() - DAY_IN_MS);
  const fetchedAt = now.toISOString();
  const request = createGraphQLClient({
    token: token.trim(),
    timeoutMs,
    requestDelayMs,
    fetchImpl,
  });
  const products = await fetchProducts(
    request,
    startOfYesterday.toISOString(),
    now.toISOString(),
    productsPerPage,
    maxProductPages,
  );
  const postsByExternalId = new Map<string, RawProductHuntPostInsert>();
  const errors: FetchError[] = [];

  for (const product of products) {
    const productId = asString(product.id).trim();
    if (!productId) {
      continue;
    }

    try {
      const comments = await fetchTopComments(
        request,
        productId,
        commentsPerPage,
      );

      for (const comment of comments) {
        const post = mapComment(product, comment, fetchedAt);
        if (post) {
          postsByExternalId.set(post.external_id, post);
        }
      }
    } catch (error) {
      const message =
        `Comment fetch failed for product ${productId}: ` + errorMessage(error);
      errors.push({
        message,
        scope: productId,
        code: "COMMENTS_FAILED",
      });
      console.warn(`[producthunt] ${message}`);
    }
  }

  return { data: [...postsByExternalId.values()], errors };
}
