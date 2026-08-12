import {
  accessTokenFromRequest,
  getSessionUser,
} from "../../../../lib/auth/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface IdeaRow {
  id: string;
  date: string;
  idea_text: string;
  pain_point_summary: string;
  target_user: string;
  build_difficulty: "easy" | "moderate" | "advanced";
  build_summary: string;
  market_demand: "emerging" | "validated" | "strong";
  market_demand_summary: string;
  sources_used: string[] | null;
  rank: number;
}

function authenticatedHeaders(accessToken: string, anonKey: string): Headers {
  const headers = new Headers();
  headers.set("apikey", anonKey);
  headers.set("Authorization", `Bearer ${accessToken}`);
  return headers;
}

/**
 * Returns the most recent briefing for the signed-in user.
 *
 * The daily pipeline runs at 23:30 UTC, so "today's" ideas often do not exist
 * yet — this returns the newest available date instead and includes the date
 * so the UI can label it. Signed-in users can read daily_ideas via RLS.
 */
export async function GET(request: Request): Promise<Response> {
  const user = await getSessionUser(request);
  if (!user) {
    return Response.json({ error: "Not signed in" }, { status: 401 });
  }

  const supabaseUrl =
    process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey =
    process.env.SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !anonKey) {
    console.error("[ideas/today] Supabase is not configured");
    return Response.json({ error: "Briefings are unavailable" }, { status: 500 });
  }

  const params = new URLSearchParams({
    select:
      "id,date,idea_text,pain_point_summary,target_user,build_difficulty," +
      "build_summary,market_demand,market_demand_summary,sources_used,rank",
    order: "date.desc,rank.asc",
    limit: "5",
  });

  try {
    const accessToken = accessTokenFromRequest(request);
    if (!accessToken) {
      return Response.json({ error: "Not signed in" }, { status: 401 });
    }

    const response = await fetch(
      `${supabaseUrl.replace(/\/$/, "")}/rest/v1/daily_ideas?${params.toString()}`,
      {
        headers: authenticatedHeaders(accessToken, anonKey),
        cache: "no-store",
      },
    );

    if (!response.ok) {
      console.error(
        `[ideas/today] daily_ideas fetch failed (${response.status})`,
      );
      return Response.json(
        { error: "Could not load the briefing" },
        { status: 502 },
      );
    }

    const ideas = (await response.json()) as IdeaRow[];
    if (ideas.length === 0) {
      return Response.json(
        { error: "No briefing has been generated yet" },
        { status: 404 },
      );
    }

    return Response.json({
      date: ideas[0].date,
      ideas,
    });
  } catch (error) {
    console.error(
      `[ideas/today] Fetch failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return Response.json(
      { error: "Could not load the briefing" },
      { status: 502 },
    );
  }
}
