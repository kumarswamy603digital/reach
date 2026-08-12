import { describe, expect, it } from "vitest";
import {
  buildFallbackIdeas,
  extractJsonArray,
  type PromptCluster,
  validateIdeas,
} from "./generateIdeas";

const targetDate = "2026-08-12";

function idea(
  rank: number,
  buildDifficulty: "easy" | "moderate" | "advanced",
) {
  return {
    date: targetDate,
    idea_text:
      `Idea: Build a focused workflow for problem ${rank}\n` +
      "Why it's quick: Start with one essential workflow",
    pain_point_summary: `A repeated customer problem ${rank}`,
    target_user: "Small software teams",
    build_difficulty: buildDifficulty,
    build_summary: "A useful first version needs one workflow and one integration.",
    market_demand: "validated",
    market_demand_summary:
      "Repeated reports across independent sources show active demand.",
    sources_used: ["github", "hn"],
    rank,
    sent_at: null,
  };
}

describe("extractJsonArray", () => {
  it("extracts a fenced JSON array", () => {
    expect(extractJsonArray("```json\n[{\"rank\":1}]\n```"))
      .toEqual([{ rank: 1 }]);
  });

  it("extracts an array surrounded by model commentary", () => {
    expect(extractJsonArray("Result follows: [{\"rank\":1}] Done."))
      .toEqual([{ rank: 1 }]);
  });
});

describe("buildFallbackIdeas", () => {
  it("always creates five valid ideas ordered by difficulty", () => {
    const sourceSets: PromptCluster["sources"][] = [
      ["reddit"],
      ["hn"],
      ["stackoverflow"],
      ["github"],
      ["producthunt"],
    ];
    const clusters: PromptCluster[] = Array.from({ length: 5 }, (_, index) => ({
      cluster_id: `cluster_${index + 1}`,
      combined_signal_score: 20 - index,
      report_count: index + 1,
      source_diversity: sourceSets[index].length,
      sources: sourceSets[index],
      average_signal_score: 7,
      examples: [`Repeated workflow problem ${index + 1}`],
    }));

    const ideas = buildFallbackIdeas(clusters, targetDate);
    expect(validateIdeas(ideas, targetDate)).toHaveLength(5);
    expect(ideas.map((item) => item.build_difficulty)).toEqual([
      "easy",
      "easy",
      "moderate",
      "moderate",
      "advanced",
    ]);
    expect(new Set(ideas.flatMap((item) => item.sources_used))).toEqual(
      new Set(["reddit", "hn", "stackoverflow", "github", "producthunt"]),
    );
  });
});

describe("validateIdeas", () => {
  it("accepts five complete ideas ordered from easiest to hardest", () => {
    const output = validateIdeas(
      [
        idea(1, "easy"),
        idea(2, "easy"),
        idea(3, "moderate"),
        idea(4, "moderate"),
        idea(5, "advanced"),
      ],
      targetDate,
    );

    expect(output).toHaveLength(5);
    expect(output.map((item) => item.build_difficulty)).toEqual([
      "easy",
      "easy",
      "moderate",
      "moderate",
      "advanced",
    ]);
    expect(output[0].market_demand_summary).toContain("active demand");
  });

  it("rejects difficulty ordering that becomes easier at a later rank", () => {
    expect(() =>
      validateIdeas(
        [
          idea(1, "easy"),
          idea(2, "advanced"),
          idea(3, "moderate"),
          idea(4, "advanced"),
          idea(5, "advanced"),
        ],
        targetDate,
      ),
    ).toThrow("easiest to hardest");
  });
});
