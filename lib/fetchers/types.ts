export type RawPostSource =
  | "reddit"
  | "hn"
  | "github"
  | "producthunt"
  | "stackoverflow";

/** A raw_posts row ready for insertion; Postgres generates the UUID id. */
export interface RawPost {
  source: RawPostSource;
  external_id: string;
  title: string;
  body: string;
  url: string;
  score: number;
  subreddit_or_repo: string | null;
  created_at: string;
  fetched_at: string;
}

/** Details about a recoverable failure that produced a partial fetch result. */
export interface FetchError {
  message: string;
  scope?: string;
  code?: string;
}

export interface FetchResult {
  data: RawPost[];
  errors: FetchError[];
}

export type SourceFetcher<Options = void> = (
  options: Options,
) => Promise<FetchResult>;
