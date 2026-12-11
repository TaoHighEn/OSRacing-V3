import Link from "next/link";
import { redirect } from "next/navigation";
import { BrandMark } from "@/components/brand";
import { isSystemAdmin, systemConsoleEnabled } from "@/lib/system";
import { systemLoginAction } from "../system/actions";

export const metadata = { title: "系統管理登入・飛鏢聯賽排賽系統" };
export const dynamic = "force-dynamic";

export default async function SystemLoginPage({ searchParams }: { searchParams: Promise<{ error?: string; login?: string }> }) {
  if (await isSystemAdmin()) redirect("/system");
  const { error, login } = await searchParams;
  return (
    <main className="login">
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
