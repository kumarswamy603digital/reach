import { describe, expect, it } from "vitest";
import { validateIdeas } from "./generateIdeas";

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
