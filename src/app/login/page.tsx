import { redirect } from "next/navigation";

/** 舊網址：隊伍登入頁已移到首頁。 */
export default async function LoginRedirect({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const query = new URLSearchParams(await searchParams).toString();
  redirect(query ? `/?${query}` : "/");
}
