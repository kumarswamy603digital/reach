export const runtime = "nodejs";

/** Clears the session cookie. */
export async function POST(_request: Request): Promise<Response> {
  return Response.json(
    { success: true },
    {
      headers: {
        "Set-Cookie":
          "painline-access-token=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax",
      },
    },
  );
}
