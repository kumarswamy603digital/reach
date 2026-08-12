import LandingPage from "./components/LandingPage";
import { getServerUser } from "../lib/auth/session";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const user = await getServerUser();

  return <LandingPage initialUser={user ? { email: user.email } : null} />;
}
