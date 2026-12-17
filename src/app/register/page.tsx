import Link from "next/link";
import { redirect } from "next/navigation";
import { BrandMark, LoginHero } from "@/components/brand";
import { startSession } from "@/lib/auth";
import { createTeam, PASSWORD_MIN, TEAM_NAME_MAX } from "@/lib/teams";

export const metadata = { title: "註冊隊伍・飛鏢聯賽排賽系統" };

async function submit(formData: FormData) {
  "use server";
  const name = String(formData.get("name") ?? "").trim();
  const login = String(formData.get("login") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  function back(error: string): never {
    redirect(`/register?error=${encodeURIComponent(error)}&name=${encodeURIComponent(name.slice(0, TEAM_NAME_MAX))}&login=${encodeURIComponent(login.slice(0, 32))}`);
  }

  if (password !== String(formData.get("confirm") ?? "")) back("兩次輸入的密碼不一致");
  const result = await createTeam(name, login, password);
  if ("error" in result) back(result.error);
  await startSession(result.team.id);
  redirect(`/admin/settings?ok=${encodeURIComponent(`隊伍「${result.team.name}」已建立。下一步：輸入你的 LINE Channel Secret 與 Access Token。`)}`);
}

export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; name?: string; login?: string }>;
}) {
  const { error, name, login } = await searchParams;
  return (
    <main className="login">
      <LoginHero kicker="New Team" title={<>建立你的<br /><em>飛鏢隊伍</em></>} lead="註冊後設定本隊的 LINE 官方帳號，隊員就能在 LINE 申請入隊、回覆比賽。" points={[
          { icon: "bell", text: "比賽當天 LINE 自動通知，隊員一鍵回覆參加" },
          { icon: "users", text: "從回覆名單排出賽，雙方送出後自動交換" },
          { icon: "target", text: "當日勝敗、Award 與戰績確認一次完成" },
        ]} />
      <form action={submit} className="login-card">
        <div className="brand">
          <BrandMark size={48} />
          <span>
            註冊新隊伍
            <small>飛鏢聯賽排賽系統</small>
          </span>
        </div>
        {error && <div className="alert error">{error}</div>}
        <label className="field">
          <span>隊伍名稱（顯示在主控台與 LINE Bot）</span>
          <input type="text" name="name" required maxLength={TEAM_NAME_MAX} defaultValue={name} autoFocus />
        </label>
        <label className="field">
          <span>登入帳號（3～32 個英數字，可含 _ . -）</span>
          <input
            type="text"
            name="login"
            required
            minLength={3}
            maxLength={32}
            pattern="[A-Za-z0-9][A-Za-z0-9_.\-]{2,31}"
            defaultValue={login}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
          />
        </label>
        <label className="field">
          <span>密碼（至少 {PASSWORD_MIN} 個字元）</span>
          <input type="password" name="password" required minLength={PASSWORD_MIN} autoComplete="new-password" />
        </label>
        <label className="field">
          <span>再輸入一次密碼</span>
          <input type="password" name="confirm" required minLength={PASSWORD_MIN} autoComplete="new-password" />
        </label>
        <button className="primary" type="submit" style={{ width: "100%", minHeight: 44 }}>建立隊伍</button>
        <p className="muted" style={{ textAlign: "center", margin: "16px 0 0" }}>
          已經有隊伍？<Link href="/">登入</Link>
        </p>
      </form>
    </main>
  );
}
