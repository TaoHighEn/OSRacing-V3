import Link from "next/link";
import { redirect } from "next/navigation";
import { BrandMark, LoginHero } from "@/components/brand";
import { isSystemAdmin, systemConsoleEnabled } from "@/lib/system";
import { systemLoginAction } from "../system/actions";

export const metadata = { title: "系統管理登入・飛鏢聯賽排賽系統" };
export const dynamic = "force-dynamic";

export default async function SystemLoginPage({ searchParams }: { searchParams: Promise<{ error?: string; login?: string }> }) {
  if (await isSystemAdmin()) redirect("/system");
  const { error, login } = await searchParams;
  return (
    <main className="login">
      <LoginHero
        kicker="System Admin"
        title={<>聯賽<br /><em>系統管理</em></>}
        lead="建立聯賽與比賽項目、開賽產生賽程、查看所有賽事與玩家。"
        points={[
          { icon: "target", text: "建立聯賽、比賽項目與讓分規則" },
          { icon: "calendar", text: "開賽自動排出主客場賽程" },
          { icon: "chat", text: "系統官方帳號與圖文選單" },
        ]}
      />
      <form action={systemLoginAction} className="login-card">
        <div className="brand">
          <BrandMark size={48} />
          <span>
            系統管理
            <small>飛鏢聯賽排賽系統</small>
          </span>
        </div>
        {!systemConsoleEnabled() && <div className="alert warn">伺服器尚未設定 SYSTEM_ADMIN_PASSWORD，系統管理頁未啟用。</div>}
        {error && <div className="alert error">帳號或密碼錯誤，請再試一次。</div>}
        <label className="field">
          <span>管理員帳號</span>
          <input type="text" name="login" required autoFocus={!login} defaultValue={login} autoComplete="username" autoCapitalize="none" spellCheck={false} />
        </label>
        <label className="field">
          <span>密碼</span>
          <input type="password" name="password" required autoFocus={Boolean(login)} autoComplete="current-password" />
        </label>
        <button className="primary" type="submit" style={{ width: "100%", minHeight: 44 }}>登入</button>
        <p className="muted" style={{ textAlign: "center", margin: "16px 0 0" }}>
          隊伍管理員請到 <Link href="/">隊伍主控台</Link>
        </p>
      </form>
    </main>
  );
}
