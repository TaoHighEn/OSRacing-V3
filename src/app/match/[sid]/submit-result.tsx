"use client";

import { useRef, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { Icon } from "@/components/icons";

function ConfirmSubmit() {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className="primary" disabled={pending}>
      <Icon name="check" size={16} /> {pending ? "送出中…" : "確認送出"}
    </button>
  );
}

/** 送出戰績：先用浮動視窗列出簡易結果（children），核對後才真的送出。 */
export function SubmitResult({ action, children }: { action: () => Promise<void>; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button type="button" className="primary" onClick={() => dialog.current?.showModal()}>
        <Icon name="send" size={16} /> 送出戰績
      </button>
      <dialog ref={dialog} className="modal" aria-labelledby="submit-result-title">
        <h2 id="submit-result-title">送出前請確認</h2>
        <div className="alert warn"><span>請確認<b>勝敗場</b>與<b>雙方 Award</b> 都填寫正確。送出後會上傳系統管理員，並通知雙方隊長確認。</span></div>
        <div className="modal-body">{children}</div>
        <form action={action} className="modal-foot">
          <button type="button" onClick={() => dialog.current?.close()}>返回修改</button>
          <ConfirmSubmit />
        </form>
      </dialog>
    </>
  );
}
