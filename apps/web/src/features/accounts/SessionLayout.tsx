import { Outlet } from "react-router";
import { SessionScope } from "../../api/SessionScope";
import { ResumeIntent } from "./ResumeIntent";
import { SessionBanner } from "./SessionBanner";

/** Layout-маршрут приватной части: баннер сессии и повтор намерения внутри SessionScope. */
export function SessionLayout({ focusTargetId }: { focusTargetId?: string }) {
  return (
    <SessionScope focusTargetId={focusTargetId}>
      <SessionBanner />
      <ResumeIntent />
      <Outlet />
    </SessionScope>
  );
}
