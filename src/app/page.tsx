import Link from "next/link";
import { redirect } from "next/navigation";
import { BrandMark, LoginHero } from "@/components/brand";
import { currentTeam, logIn } from "@/lib/auth";

export const metadata = { title: "登入・飛鏢聯賽排賽系統" };
export const dynamic = "force-dynamic";

async function submit(formData: FormData) {
  "use server";
  const login = String(formData.get("login") ?? "");
  const result = await logIn(login, String(formData.get("password") ?? ""));
  redirect(result === "ok" ? "/admin" : `/?error=${result}&login=${encodeURIComponent(login.trim().slice(0, 32))}`);
}

export default async function TeamLoginPage({ searchParams }: { searchParams: Promise<{ error?: string; login?: string }> }) {
  if (await currentTeam()) redirect("/admin");
  const { error, login } = await searchParams;
  return (
    <main className="login">
      <LoginHero kicker="Darts League" title={<>飛鏢聯賽<br /><em>排賽系統</em></>} lead="給隊長與隊伍管理員的主控台：管理成員、參加聯賽、排出賽，比賽夜的事情都在這裡。" points={[
          { icon: "bell", text: "比賽當天 LINE 自動通知，隊員一鍵回覆參加" },
          { icon: "users", text: "從回覆名單排出賽，雙方送出後自動交換" },
          { icon: "target", text: "當日勝敗、Award 與戰績確認一次完成" },
        ]} />
      <form action={submit} className="login-card">
        <div className="brand">
          <BrandMark size={48} />
          <span>
            飛鏢聯賽排賽系統
            <small>隊伍主控台登入</small>
          </span>
        </div>
        {error && <div className="alert error">{error === "disabled" ? "這個隊伍已停用，請洽系統管理員。" : "帳號或密碼錯誤，請再試一次。"}</div>}
        <label className="field">
          <span>隊伍帳號</span>
          <input type="text" name="login" required autoFocus={!login} defaultValue={login} autoComplete="username" autoCapitalize="none" spellCheck={false} />
        </label>
        <label className="field">
          <span>密碼</span>
          <input type="password" name="password" required autoFocus={Boolean(login)} autoComplete="current-password" />
        </label>
        <button className="primary" type="submit" style={{ width: "100%", minHeight: 44 }}>登入</button>
        <p className="muted" style={{ textAlign: "center", margin: "16px 0 0" }}>
          還沒有隊伍？<Link href="/register">註冊新隊伍</Link>
        </p>
      </form>
    </main>
  );
}
