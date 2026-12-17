/** Postback 資料格式：a=動作&r=聯賽&e=場次&s=狀態&p=成員&t=隊伍&i=入隊申請。LINE 限制 300 字元。 */
export type Postback =
  | { a: "register" }
  | { a: "races" }
  | { a: "events" }
  | { a: "profile" }
  | { a: "members" }
  | { a: "member"; p: string }
  | { a: "team"; t: string }
  | { a: "join"; r: string }
  | { a: "leave"; r: string }
  | { a: "leave_yes"; r: string }
  | { a: "rsvp"; e: string; s: "yes" | "no" }
  // 隊長／副隊長審核入隊申請（i=申請 ID）
  | { a: "app_decide"; i: string; s: "yes" | "no" }
  // 隊長／副隊長／機器人擁有人審核聯賽申請（r=本隊的聯賽、p=申請的成員）
  | { a: "join_decide"; r: string; p: string; s: "yes" | "no" }
  // 註冊官方帳號
  | { a: "teams" }
  | { a: "apply"; t: string }
  | { a: "status" }
  | { a: "cancel_apply" }
  | { a: "cancel_yes" };

export function encodePostback(data: Postback): string {
  return new URLSearchParams(data as Record<string, string>).toString();
}

const ID = /^\d+$/;

export function decodePostback(raw: string): Postback | null {
  const p = new URLSearchParams(raw);
  const a = p.get("a");
  const r = p.get("r") ?? "";
  const e = p.get("e") ?? "";
  const s = p.get("s");
  const member = p.get("p") ?? "";
  switch (a) {
    case "register":
    case "races":
    case "events":
    case "profile":
    case "members":
    case "teams":
    case "status":
    case "cancel_apply":
    case "cancel_yes":
      return { a };
    case "apply": {
      const team = p.get("t") ?? "";
      return ID.test(team) ? { a, t: team } : null;
    }
    case "member":
      return ID.test(member) ? { a, p: member } : null;
    case "team": {
      const team = p.get("t") ?? "";
      return ID.test(team) ? { a, t: team } : null;
    }
    case "join":
    case "leave":
    case "leave_yes":
      return ID.test(r) ? { a, r } : null;
    case "rsvp":
      return ID.test(e) && (s === "yes" || s === "no") ? { a, e, s } : null;
    case "join_decide":
      return ID.test(r) && ID.test(member) && (s === "yes" || s === "no") ? { a, r, p: member, s } : null;
    case "app_decide": {
      const id = p.get("i") ?? "";
      return ID.test(id) && (s === "yes" || s === "no") ? { a, i: id, s } : null;
    }
    default:
      return null;
  }
}
