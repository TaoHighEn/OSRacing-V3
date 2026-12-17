import { BrandMark } from "@/components/brand";
/** 舊版報名連結：已改用 LINE Bot 回覆。 */
export default function RetiredSignupPage() {
  return (
    <main className="public">
      <div className="public-card center">
        <div className="public-icon"><BrandMark size={56} /></div>
        <h1>報名已改用 LINE Bot</h1>
        <p className="muted">請在隊伍的 LINE 官方帳號中回覆是否參加，比賽當天會收到通知。</p>
      </div>
    </main>
  );
}
