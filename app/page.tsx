import { readBooks } from "@/lib/books";
import { readProfile } from "@/lib/profile";
import Library from "@/components/Library";

export const dynamic = "force-dynamic";

export default async function Home() {
  const [books, profile] = await Promise.all([readBooks(), readProfile()]);
  return <Library books={books} profile={profile} />;
}
