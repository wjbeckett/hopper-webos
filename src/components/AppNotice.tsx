import { useEffect, useState } from "react";
import { currentAppNotice, subscribeAppNotice } from "../core/appNotice";

/** The notice from core/appNotice, over every screen. Not focusable: it never takes a key. */
export function AppNoticeHost() {
  const [notice, setNotice] = useState(currentAppNotice);
  useEffect(() => subscribeAppNotice(setNotice), []);
  return notice ? <div key={notice.id} className="app-notice" role="status" aria-live="polite">{notice.text}</div> : null;
}
