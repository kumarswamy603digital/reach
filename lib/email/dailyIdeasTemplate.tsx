import type { RawPostSource } from "../fetchers/types";

export interface DailyIdeaEmailRow {
  id?: string;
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
  sent_at: string | null;
}

const SOURCE_ORDER: RawPostSource[] = [
  "reddit",
  "hn",
  "github",
  "producthunt",
  "stackoverflow",
];

const SOURCE_LABELS: Record<RawPostSource, string> = {
  reddit: "Reddit",
  hn: "Hacker News",
  github: "GitHub",
  producthunt: "Product Hunt",
  stackoverflow: "Stack Overflow",
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderMultilineText(value: string): string {
  return escapeHtml(value).replace(/\r?\n/g, "<br>");
}

function formatDate(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) {
    return date;
  }

  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(parsed);
}

function sourceCounts(ideas: DailyIdeaEmailRow[]): Map<RawPostSource, number> {
  const counts = new Map<RawPostSource, number>();

  for (const idea of ideas) {
    for (const source of new Set(idea.sources_used)) {
      counts.set(source, (counts.get(source) ?? 0) + 1);
    }
  }

  return counts;
}

function titleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function renderIdea(idea: DailyIdeaEmailRow): string {
  const sourceNames = [...new Set(idea.sources_used)]
    .filter((source) => SOURCE_ORDER.includes(source))
    .map((source) => SOURCE_LABELS[source])
    .join(" · ");

  return `
    <tr>
      <td style="padding:0 24px 28px 24px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
          <tr>
            <td width="36" valign="top" style="width:36px;padding-top:1px;">
              <div style="width:28px;height:28px;line-height:28px;text-align:center;background:#211e19;color:#f3ecdc;border-radius:50%;font-family:Arial,sans-serif;font-size:13px;font-weight:bold;">
                ${idea.rank}
              </div>
            </td>
            <td valign="top" style="padding-left:8px;">
              <div style="font-family:Arial,sans-serif;font-size:11px;line-height:16px;letter-spacing:1.4px;text-transform:uppercase;color:#9a4933;margin:0 0 5px 0;">Pain point</div>
              <div style="font-family:Georgia,serif;font-size:20px;line-height:27px;color:#211e19;margin:0 0 16px 0;">${renderMultilineText(idea.pain_point_summary)}</div>

              <div style="border-left:2px solid #d8cfbd;padding-left:13px;margin-bottom:15px;">
                <div style="font-family:Arial,sans-serif;font-size:11px;line-height:16px;letter-spacing:1.4px;text-transform:uppercase;color:#70695e;margin:0 0 4px 0;">The idea</div>
                <div style="font-family:Arial,sans-serif;font-size:15px;line-height:23px;color:#2e2a24;">${renderMultilineText(idea.idea_text)}</div>
              </div>

              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 15px 0;background:#f1e9da;border:1px solid #d8cfbd;">
                <tr>
                  <td width="50%" valign="top" style="padding:11px 12px;border-right:1px solid #d8cfbd;">
                    <div style="font-family:Arial,sans-serif;font-size:10px;line-height:15px;letter-spacing:1.2px;text-transform:uppercase;color:#70695e;margin-bottom:3px;">Build difficulty</div>
                    <div style="font-family:Arial,sans-serif;font-size:14px;line-height:20px;font-weight:bold;color:#211e19;">${escapeHtml(titleCase(idea.build_difficulty))}</div>
                  </td>
                  <td width="50%" valign="top" style="padding:11px 12px;">
                    <div style="font-family:Arial,sans-serif;font-size:10px;line-height:15px;letter-spacing:1.2px;text-transform:uppercase;color:#70695e;margin-bottom:3px;">Market demand</div>
                    <div style="font-family:Arial,sans-serif;font-size:14px;line-height:20px;font-weight:bold;color:#211e19;">${escapeHtml(titleCase(idea.market_demand))}</div>
                  </td>
                </tr>
                <tr>
                  <td colspan="2" style="padding:0 12px 11px 12px;">
                    <div style="font-family:Arial,sans-serif;font-size:12px;line-height:18px;color:#5c554b;margin-bottom:5px;"><strong>Build:</strong> ${renderMultilineText(idea.build_summary)}</div>
                    <div style="font-family:Arial,sans-serif;font-size:12px;line-height:18px;color:#5c554b;"><strong>Demand:</strong> ${renderMultilineText(idea.market_demand_summary)}</div>
                  </td>
                </tr>
              </table>

              <div style="font-family:Arial,sans-serif;font-size:11px;line-height:16px;letter-spacing:1.4px;text-transform:uppercase;color:#70695e;margin:0 0 4px 0;">Target audience</div>
              <div style="font-family:Arial,sans-serif;font-size:14px;line-height:21px;color:#4d473e;margin:0;">${renderMultilineText(idea.target_user)}</div>
              ${
                sourceNames
                  ? `<div style="font-family:Arial,sans-serif;font-size:11px;line-height:17px;color:#8b8376;margin-top:10px;">Signals from ${escapeHtml(sourceNames)}</div>`
                  : ""
              }
            </td>
          </tr>
        </table>
      </td>
    </tr>`;
}

export function dailyIdeasEmailSubject(date: string): string {
  return `Five startup ideas — ${formatDate(date)}`;
}

/**
 * Renders a complete, dependency-free HTML email using conservative table
 * layout and inline styles for reliable Gmail and mobile-client support.
 */
export function renderDailyIdeasEmail(ideas: DailyIdeaEmailRow[]): string {
  if (ideas.length !== 5) {
    throw new Error(`Daily ideas email requires exactly 5 rows; received ${ideas.length}`);
  }

  const sortedIdeas = [...ideas].sort((left, right) => left.rank - right.rank);
  const ranks = new Set(sortedIdeas.map((idea) => idea.rank));
  const difficultyOrder = { easy: 1, moderate: 2, advanced: 3 } as const;
  const date = sortedIdeas[0].date;

  if (
    ranks.size !== 5 ||
    ![1, 2, 3, 4, 5].every((rank) => ranks.has(rank))
  ) {
    throw new Error("Daily ideas email requires unique ranks 1 through 5");
  }
  if (sortedIdeas.some((idea) => idea.date !== date)) {
    throw new Error("Daily ideas email cannot mix rows from different dates");
  }
  if (
    sortedIdeas.some((idea, index) =>
      index > 0 &&
      difficultyOrder[idea.build_difficulty] <
        difficultyOrder[sortedIdeas[index - 1].build_difficulty]
    )
  ) {
    throw new Error("Daily ideas email must be ordered from easiest to hardest");
  }

  const counts = sourceCounts(sortedIdeas);
  const sourceSummary = SOURCE_ORDER
    .filter((source) => counts.has(source))
    .map((source) => `${SOURCE_LABELS[source]} ${counts.get(source)}`)
    .join(" · ");
  const readableDate = formatDate(date);

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="x-apple-disable-message-reformatting">
    <title>${escapeHtml(dailyIdeasEmailSubject(date))}</title>
    <style>
      @media only screen and (max-width: 620px) {
        .email-shell { width: 100% !important; }
        .mobile-padding { padding-left: 18px !important; padding-right: 18px !important; }
      }
    </style>
  </head>
  <body style="margin:0;padding:0;background:#eee7d8;">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">
      Five startup ideas mined from today’s real user pain points.
    </div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#eee7d8;">
      <tr>
        <td align="center" style="padding:24px 10px;">
          <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" class="email-shell" style="width:600px;max-width:600px;background:#f7f1e5;border:1px solid #cfc5b3;">
            <tr>
              <td class="mobile-padding" style="padding:28px 24px 12px 24px;border-bottom:1px solid #d8cfbd;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td style="font-family:Georgia,serif;font-size:24px;line-height:28px;color:#211e19;font-weight:bold;">Painline</td>
                    <td align="right" style="font-family:Arial,sans-serif;font-size:11px;line-height:17px;color:#70695e;">${escapeHtml(readableDate)}</td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td class="mobile-padding" style="padding:32px 24px 28px 24px;">
                <div style="font-family:Arial,sans-serif;font-size:11px;line-height:16px;letter-spacing:1.6px;text-transform:uppercase;color:#d05032;margin-bottom:9px;">Today’s briefing</div>
                <div style="font-family:Georgia,serif;font-size:32px;line-height:38px;color:#211e19;margin-bottom:10px;">Five problems worth building for.</div>
                <div style="font-family:Arial,sans-serif;font-size:14px;line-height:22px;color:#5c554b;">Real pain points, ordered from the easiest useful product to build to the most ambitious.</div>
              </td>
            </tr>
            ${sortedIdeas.map(renderIdea).join("")}
            <tr>
              <td class="mobile-padding" style="padding:22px 24px 26px 24px;border-top:1px solid #d8cfbd;background:#f1e9da;">
                <div style="font-family:Arial,sans-serif;font-size:12px;line-height:19px;color:#5c554b;margin-bottom:5px;">${escapeHtml(readableDate)}</div>
                <div style="font-family:Arial,sans-serif;font-size:11px;line-height:18px;color:#81796d;">Source mentions across today’s five ideas: ${escapeHtml(sourceSummary || "No source data")}</div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}
