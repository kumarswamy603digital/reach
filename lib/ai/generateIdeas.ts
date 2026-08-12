import { callLLM } from "./client";
import type { RawPostSource } from "../fetchers/types";

const DAY_IN_MS = 24 * 60 * 60 * 1_000;
const DEFAULT_SIMILARITY_THRESHOLD = 0.48;
const MAX_CLUSTERS_IN_PROMPT = 40;
const MAX_EXAMPLES_PER_CLUSTER = 3;
const REQUIRED_BRIEFING_SOURCES: RawPostSource[] = [
  "reddit",
  "hn",
  "stackoverflow",
];

const VALID_SOURCES = new Set<RawPostSource>([
  "reddit",
  "hn",
  "github",
  "producthunt",
  "stackoverflow",
]);

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "been",
  "but",
  "by",
  "can",
  "do",
  "does",
  "for",
  "from",
  "had",
  "has",
  "have",
  "how",
  "i",
  "if",
  "in",
  "is",
  "it",
  "its",
  "me",
  "my",
  "of",
  "on",
  "or",
  "our",
  "so",
  "that",
  "the",
  "their",
  "this",
  "to",
  "too",
  "us",
  "was",
  "we",
  "what",
  "when",
  "where",
  "which",
  "with",
  "would",
  "you",
  "your",
]);

export const IDEA_GENERATION_SYSTEM_PROMPT = `You are a practical startup researcher. You receive clusters of genuine user pain points collected today from multiple internet sources. Your job is to choose the five strongest opportunities and turn each into one focused, realistically buildable startup idea.

RANKING RULES
1. Generate exactly five distinct ideas, then order them by build difficulty: easy first, moderate next, advanced last.
2. Within the same difficulty, rank primarily by combined_signal_score.
3. Prefer pain points independently observed across more source types. Source diversity is stronger evidence than many copies from one source.
4. Prefer specific, repeated, costly, urgent, or time-consuming problems with a clearly identifiable user.
5. Do not reward hype, market size guesses, trendy technology, or an idea merely because it sounds impressive.
6. Do not invent evidence, customer types, features, or pain points absent from the supplied clusters.
7. Ranks 1 through 5 must follow the easy-to-advanced ordering. Do not produce two variations of the same solution.

WRITING STYLE
Explain like you're texting a smart friend, not writing a business report.
Use plain, simple language. Be concrete and direct. Avoid jargon and phrases such as "AI-powered ecosystem," "synergy," "revolutionize," "leverage," "best-in-class," "platform play," and "TAM." Each line should be understandable on the first read.

CONTENT FOR EACH IDEA
- pain_point_summary: one short line stating the user pain, not the solution.
- idea_text: exactly two short lines in one JSON string. Line 1 starts with "Idea: " and explains the product in one line. Line 2 starts with "Why it's quick: " and explains why a useful first version can be built quickly, naming only the smallest essential workflow.
- target_user: one short, specific description of who has this problem.
- build_difficulty: exactly one of easy, moderate, advanced. Judge the smallest useful version, including integrations, compliance, data, and workflow complexity.
- build_summary: one short sentence explaining what must be built and why that difficulty is accurate.
- market_demand: exactly one of emerging, validated, strong. Base this only on repetition, urgency, score, and source diversity in the supplied evidence.
- market_demand_summary: one short sentence explaining the observed demand signal without inventing market-size numbers.
- sources_used: a JSON array containing only source names supported by the evidence: reddit, hn, github, producthunt, stackoverflow.
- rank: an integer from 1 to 5. Rank 1 is the easiest to build; ties are broken by opportunity strength.
- date: copy the target_date from the user input exactly.
- sent_at: always null.

STRICT OUTPUT CONTRACT
Return one valid JSON array containing exactly five objects and nothing else. Do not include Markdown fences, headings, notes, reasoning, or text before or after the JSON.

Every object must contain exactly these fields, matching this shape:
[
  {
    "date": "YYYY-MM-DD copied from target_date",
    "idea_text": "Idea: one plain-language product line\\nWhy it's quick: one plain-language buildability line",
    "pain_point_summary": "one-line user pain",
    "target_user": "specific affected user",
    "build_difficulty": "easy",
    "build_summary": "one-sentence implementation assessment",
    "market_demand": "strong",
    "market_demand_summary": "one-sentence evidence-based demand assessment",
    "sources_used": ["reddit", "github"],
    "rank": 1,
    "sent_at": null
  }
]

JSON RULES
- Use double-quoted JSON strings and keys with no trailing commas.
- Return exactly five objects with unique ranks 1, 2, 3, 4, and 5.
- sources_used must be a non-empty array with no duplicate source names.
- Ranks must never move from a harder build_difficulty back to an easier one.
- Do not add an id; Postgres generates it.
- Do not add fields outside the schema shown above.
- Keep embedded line breaks in idea_text valid by encoding them as \\n inside the JSON string.

Before responding, silently verify that JSON.parse can parse the output, that all five ranks are present once, and that every object follows the exact schema. The visible response must be only the JSON array.`;

const IDEA_JSON_REPAIR_SYSTEM_PROMPT = `You repair malformed JSON. Return only one valid JSON array with exactly the same five idea objects and values supplied by the user. Preserve all fields and meaning. Escape embedded quotes and line breaks correctly, remove trailing commas, and add only missing JSON punctuation. Do not add commentary or Markdown fences.`;

export interface TodayPainPointRow {
  id: string;
  post_id: string;
  pain_point_text: string;
  signal_score: number;
  created_at: string;
  raw_posts:
    | { source: RawPostSource }
    | Array<{ source: RawPostSource }>
    | null;
}

export interface DailyIdeaInsert {
  date: string;
  idea_text: string;
  pain_point_summary: string;
  target_user: string;
  build_difficulty: "easy" | "moderate" | "advanced";
  build_summary: string;
  market_demand: "emerging" | "validated" | "strong";
  market_demand_summary: string;
  sources_used: RawPostSource[];
  rank: number;
  sent_at: null;
}

export interface IdeasQueryResult<T> {
  data: T | null;
  error: { message: string } | null;
}

export interface PainPointSelectBuilder {
  gte(column: "created_at", value: string): {
    lt(
      column: "created_at",
      value: string,
    ): PromiseLike<IdeasQueryResult<TodayPainPointRow[]>>;
  };
}

export interface PainPointsTable {
  select(columns: string): PainPointSelectBuilder;
}

export interface DailyIdeasTable {
  upsert(
    rows: DailyIdeaInsert[],
    options: { onConflict: "date,rank" },
  ): PromiseLike<IdeasQueryResult<unknown>>;
}

/** Minimal structural contract for the server-side Supabase client methods used. */
export interface IdeasSupabaseClient {
  from(table: "pain_points"): PainPointsTable;
  from(table: "daily_ideas"): DailyIdeasTable;
}

export interface GenerateIdeasOptions {
  supabase: IdeasSupabaseClient;
  now?: Date;
  similarityThreshold?: number;
}

interface PainPointEvidence {
  id: string;
  text: string;
  signalScore: number;
  source: RawPostSource;
  tokens: Set<string>;
}

interface PainPointCluster {
  members: PainPointEvidence[];
  tokens: Set<string>;
}

export interface PromptCluster {
  cluster_id: string;
  combined_signal_score: number;
  report_count: number;
  source_diversity: number;
  sources: RawPostSource[];
  average_signal_score: number;
  examples: string[];
}

interface ModelIdea {
  date?: unknown;
  idea_text?: unknown;
  pain_point_summary?: unknown;
  target_user?: unknown;
  build_difficulty?: unknown;
  build_summary?: unknown;
  market_demand?: unknown;
  market_demand_summary?: unknown;
  sources_used?: unknown;
  rank?: unknown;
  sent_at?: unknown;
}

function stemToken(token: string): string {
  if (token.length > 5 && token.endsWith("ing")) {
    return token.slice(0, -3);
  }
  if (token.length > 4 && token.endsWith("ed")) {
    return token.slice(0, -2);
  }
  if (token.length > 4 && token.endsWith("s")) {
    return token.slice(0, -1);
  }
  return token;
}

function tokenize(text: string): Set<string> {
  const plainText = text
    .toLocaleLowerCase()
    .replace(/<[^>]*>/g, " ")
    .replace(/[^a-z0-9\s-]/g, " ");
  const tokens = plainText
    .split(/\s+/)
    .map(stemToken)
    .filter((token) => token.length > 2 && !STOP_WORDS.has(token));

  return new Set(tokens);
}

/**
 * Token-overlap similarity used to decide whether two pain points belong to
 * the same cluster. Exported for unit tests.
 */
export function overlapSimilarity(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 || right.size === 0) {
    return 0;
  }

  let intersection = 0;
  for (const token of left) {
    if (right.has(token)) {
      intersection += 1;
    }
  }

  const union = left.size + right.size - intersection;
  const jaccard = intersection / union;
  const containment = intersection / Math.min(left.size, right.size);

  // Containment catches a concise report that restates a longer one.
  return Math.max(jaccard, containment * 0.8);
}

function mergeTokens(target: Set<string>, additions: Set<string>): void {
  for (const token of additions) {
    target.add(token);
  }
}

function sourceFromRelation(
  relation: TodayPainPointRow["raw_posts"],
): RawPostSource | null {
  const source = Array.isArray(relation) ? relation[0]?.source : relation?.source;
  return source && VALID_SOURCES.has(source) ? source : null;
}

/**
 * Groups pain points into clusters by token overlap. Exported for unit tests.
 */
export function clusterPainPoints(
  rows: TodayPainPointRow[],
  similarityThreshold: number,
): PainPointCluster[] {
  const evidence = rows
    .map((row): PainPointEvidence | null => {
      const source = sourceFromRelation(row.raw_posts);
      const text = typeof row.pain_point_text === "string"
        ? row.pain_point_text.trim()
        : "";
      const score = Number(row.signal_score);

      if (!source || !text || !Number.isFinite(score)) {
        return null;
      }

      return {
        id: row.id,
        text,
        signalScore: Math.max(1, Math.min(10, Math.round(score))),
        source,
        tokens: tokenize(text),
      };
    })
    .filter((item): item is PainPointEvidence => item !== null)
    .sort((left, right) => right.signalScore - left.signalScore);
  const clusters: PainPointCluster[] = [];

  for (const item of evidence) {
    let bestCluster: PainPointCluster | undefined;
    let bestSimilarity = 0;

    for (const cluster of clusters) {
      const similarity = overlapSimilarity(item.tokens, cluster.tokens);
      if (similarity >= similarityThreshold && similarity > bestSimilarity) {
        bestCluster = cluster;
        bestSimilarity = similarity;
      }
    }

    if (bestCluster) {
      bestCluster.members.push(item);
      mergeTokens(bestCluster.tokens, item.tokens);
    } else {
      clusters.push({ members: [item], tokens: new Set(item.tokens) });
    }
  }

  return clusters;
}

/**
 * Builds the prompt cluster shape used for ranking. Exported for unit tests.
 */
export function toPromptCluster(
  cluster: PainPointCluster,
  index: number,
): PromptCluster {
  const sources = [...new Set(cluster.members.map((member) => member.source))];
  const totalSignal = cluster.members.reduce(
    (total, member) => total + member.signalScore,
    0,
  );
  const averageSignal = totalSignal / cluster.members.length;
  // Diversity and independent repetition increase confidence beyond raw scores.
  const combinedSignal =
    totalSignal + sources.length * 3 + Math.min(cluster.members.length, 5) * 2;

  return {
    cluster_id: `cluster_${index + 1}`,
    combined_signal_score: combinedSignal,
    report_count: cluster.members.length,
    source_diversity: sources.length,
    sources,
    average_signal_score: Number(averageSignal.toFixed(1)),
    examples: cluster.members
      .slice(0, MAX_EXAMPLES_PER_CLUSTER)
      .map((member) => member.text),
  };
}

export function buildFallbackIdeas(
  clusters: PromptCluster[],
  targetDate: string,
): DailyIdeaInsert[] {
  const difficulties: DailyIdeaInsert["build_difficulty"][] = [
    "easy",
    "easy",
    "moderate",
    "moderate",
    "advanced",
  ];

  const selected: PromptCluster[] = [];
  for (const source of REQUIRED_BRIEFING_SOURCES) {
    if (selected.some((cluster) => cluster.sources.includes(source))) continue;
    const match = clusters.find(
      (cluster) => cluster.sources.includes(source) && !selected.includes(cluster),
    );
    if (match) selected.push(match);
  }
  for (const cluster of clusters) {
    if (selected.length >= 5) break;
    if (!selected.includes(cluster)) selected.push(cluster);
  }

  return selected.slice(0, 5).map((cluster, index) => {
    const pain = cluster.examples[0]?.trim() || "Users face a repeated workflow problem";
    const concisePain = pain.length > 220 ? `${pain.slice(0, 217)}...` : pain;
    const difficulty = difficulties[index];
    const demand: DailyIdeaInsert["market_demand"] =
      cluster.source_diversity >= 2 && cluster.report_count >= 3
        ? "strong"
        : cluster.report_count >= 2 || cluster.average_signal_score >= 7
          ? "validated"
          : "emerging";

    return {
      date: targetDate,
      idea_text:
        `Idea: Build a focused tool that helps users resolve this problem: ${concisePain}\n` +
        "Why it's quick: Start with one guided workflow and a simple results history.",
      pain_point_summary: concisePain,
      target_user: "Teams and professionals repeatedly encountering this workflow problem",
      build_difficulty: difficulty,
      build_summary:
        difficulty === "easy"
          ? "A useful first version needs one guided workflow and basic persistence."
          : difficulty === "moderate"
            ? "A useful version needs a guided workflow, integrations, and shared history."
            : "A useful version needs multiple integrations, automation, and robust operational controls.",
      market_demand: demand,
      market_demand_summary:
        `The evidence includes ${cluster.report_count} report${cluster.report_count === 1 ? "" : "s"} across ${cluster.source_diversity} source type${cluster.source_diversity === 1 ? "" : "s"}.`,
      sources_used: cluster.sources.length ? cluster.sources : ["hn"],
      rank: index + 1,
      sent_at: null,
    };
  });
}

function requireAvailableSourceCoverage(
  ideas: DailyIdeaInsert[],
  clusters: PromptCluster[],
): void {
  const available = REQUIRED_BRIEFING_SOURCES.filter((source) =>
    clusters.some((cluster) => cluster.sources.includes(source)),
  );
  const represented = new Set(ideas.flatMap((idea) => idea.sources_used));
  const missing = available.filter((source) => !represented.has(source));
  if (missing.length) {
    throw new Error(`Generated ideas omitted required source evidence: ${missing.join(", ")}`);
  }
}

export function extractJsonArray(response: string): unknown {
  const withoutFence = response
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();

  try {
    return JSON.parse(withoutFence);
  } catch {
    const start = withoutFence.indexOf("[");
    const end = withoutFence.lastIndexOf("]");
    if (start === -1 || end <= start) {
      throw new Error("Groq response did not contain a JSON array");
    }
    return JSON.parse(withoutFence.slice(start, end + 1));
  }
}

/**
 * Validates parsed model output against the five-ideas contract and returns
 * the insert rows sorted by rank. Exported for unit tests.
 */
export function validateIdeas(
  parsed: unknown,
  targetDate: string,
): DailyIdeaInsert[] {
  if (!Array.isArray(parsed) || parsed.length !== 5) {
    throw new Error("Groq must return exactly five daily ideas");
  }

  const ideas: DailyIdeaInsert[] = [];
  const ranks = new Set<number>();
  const validDifficulties = new Set(["easy", "moderate", "advanced"]);
  const validDemandLevels = new Set(["emerging", "validated", "strong"]);

  for (const value of parsed) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Every daily idea must be a JSON object");
    }

    const item = value as ModelIdea;
    const date = typeof item.date === "string" ? item.date : "";
    const ideaText = typeof item.idea_text === "string"
      ? item.idea_text.trim()
      : "";
    const painPoint = typeof item.pain_point_summary === "string"
      ? item.pain_point_summary.trim()
      : "";
    const targetUser = typeof item.target_user === "string"
      ? item.target_user.trim()
      : "";
    const buildDifficulty = typeof item.build_difficulty === "string"
      ? item.build_difficulty
      : "";
    const buildSummary = typeof item.build_summary === "string"
      ? item.build_summary.trim()
      : "";
    const marketDemand = typeof item.market_demand === "string"
      ? item.market_demand
      : "";
    const marketDemandSummary = typeof item.market_demand_summary === "string"
      ? item.market_demand_summary.trim()
      : "";
    const rank = item.rank;
    const sources = Array.isArray(item.sources_used)
      ? item.sources_used.filter(
          (source): source is RawPostSource =>
            typeof source === "string" &&
            VALID_SOURCES.has(source as RawPostSource),
        )
      : [];
    const uniqueSources = [...new Set(sources)];

    if (
      date !== targetDate ||
      !ideaText.startsWith("Idea: ") ||
      !ideaText.includes("\nWhy it's quick: ") ||
      !painPoint ||
      !targetUser ||
      !validDifficulties.has(buildDifficulty) ||
      !buildSummary ||
      !validDemandLevels.has(marketDemand) ||
      !marketDemandSummary ||
      !Number.isInteger(rank) ||
      (rank as number) < 1 ||
      (rank as number) > 5 ||
      ranks.has(rank as number) ||
      uniqueSources.length === 0 ||
      uniqueSources.length !== sources.length ||
      item.sent_at !== null
    ) {
      throw new Error("Groq returned an idea that violates the output schema");
    }

    ranks.add(rank as number);
    ideas.push({
      date,
      idea_text: ideaText,
      pain_point_summary: painPoint,
      target_user: targetUser,
      build_difficulty: buildDifficulty as DailyIdeaInsert["build_difficulty"],
      build_summary: buildSummary,
      market_demand: marketDemand as DailyIdeaInsert["market_demand"],
      market_demand_summary: marketDemandSummary,
      sources_used: uniqueSources,
      rank: rank as number,
      sent_at: null,
    });
  }

  const sortedIdeas = ideas.sort((left, right) => left.rank - right.rank);
  const difficultyOrder: Record<DailyIdeaInsert["build_difficulty"], number> = {
    easy: 1,
    moderate: 2,
    advanced: 3,
  };

  for (let index = 1; index < sortedIdeas.length; index += 1) {
    if (
      difficultyOrder[sortedIdeas[index].build_difficulty] <
      difficultyOrder[sortedIdeas[index - 1].build_difficulty]
    ) {
      throw new Error("Groq must rank ideas from easiest to hardest to build");
    }
  }

  return sortedIdeas;
}

/** Pulls today's pain points, clusters them, generates five ideas, and upserts. */
export async function generateIdeas(
  options: GenerateIdeasOptions,
): Promise<DailyIdeaInsert[]> {
  if (!options?.supabase) {
    throw new Error("A server-side Supabase client is required");
  }

  const now = options.now ?? new Date();
  const similarityThreshold =
    options.similarityThreshold ?? DEFAULT_SIMILARITY_THRESHOLD;

  if (Number.isNaN(now.getTime())) {
    throw new Error("now must be a valid Date");
  }
  if (similarityThreshold <= 0 || similarityThreshold > 1) {
    throw new Error("similarityThreshold must be greater than 0 and at most 1");
  }

  const startOfToday = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const startOfTomorrow = new Date(startOfToday.getTime() + DAY_IN_MS);
  const targetDate = startOfToday.toISOString().slice(0, 10);
  const { data, error } = await options.supabase
    .from("pain_points")
    .select(
      "id, post_id, pain_point_text, signal_score, created_at, raw_posts!inner(source)",
    )
    .gte("created_at", startOfToday.toISOString())
    .lt("created_at", startOfTomorrow.toISOString());

  if (error) {
    throw new Error(`Could not load today's pain points: ${error.message}`);
  }

  const clusters = clusterPainPoints(data ?? [], similarityThreshold)
    .map(toPromptCluster)
    .sort(
      (left, right) =>
        right.combined_signal_score - left.combined_signal_score ||
        right.source_diversity - left.source_diversity,
    )
    .slice(0, MAX_CLUSTERS_IN_PROMPT);

  if (clusters.length < 5) {
    throw new Error(
      `At least five distinct pain-point clusters are required; found ${clusters.length}`,
    );
  }

  const userPrompt = `Generate today's five startup ideas from these ranked pain-point clusters.\n\nTARGET DATE:\n${targetDate}\n\nCLUSTERS:\n${JSON.stringify(clusters)}`;
  let ideas: DailyIdeaInsert[];
  try {
    const response = await callLLM(userPrompt, IDEA_GENERATION_SYSTEM_PROMPT);
    try {
      ideas = validateIdeas(extractJsonArray(response), targetDate);
      requireAvailableSourceCoverage(ideas, clusters);
    } catch (initialError) {
      const repairedResponse = await callLLM(
        `Repair this response into valid JSON without changing its content:\n\n${response}`,
        IDEA_JSON_REPAIR_SYSTEM_PROMPT,
      );
      try {
        ideas = validateIdeas(extractJsonArray(repairedResponse), targetDate);
        requireAvailableSourceCoverage(ideas, clusters);
      } catch (repairError) {
        throw new Error(
          `Idea JSON remained invalid after one repair attempt. Initial error: ${initialError instanceof Error ? initialError.message : String(initialError)}. Repair error: ${repairError instanceof Error ? repairError.message : String(repairError)}`,
        );
      }
    }
  } catch (error) {
    console.error(
      `[ideas] AI generation failed; using deterministic fallback: ${error instanceof Error ? error.message : String(error)}`,
    );
    ideas = buildFallbackIdeas(clusters, targetDate);
  }
  const { error: insertError } = await options.supabase
    .from("daily_ideas")
    .upsert(ideas, { onConflict: "date,rank" });

  if (insertError) {
    throw new Error(`Could not save daily ideas: ${insertError.message}`);
  }

  return ideas;
}
