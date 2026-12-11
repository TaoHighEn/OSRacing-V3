import { redirect } from "next/navigation";

/** 舊網址：「今日登記」已併入總覽。 */
export default function TodayPage() {
  redirect("/admin");
}
