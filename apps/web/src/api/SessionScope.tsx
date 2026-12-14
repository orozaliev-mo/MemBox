import { QueryClientProvider } from "@tanstack/react-query";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Outlet } from "react-router";
import { useSession } from "./ApiContext";
import { createQueryClient } from "./queryClient";

/**
 * Граница приватных данных. Всё, что читает или меняет данные API
 * (useQuery, useMutation, формы), рендерится внутри неё.
 *
 * Подтверждение сессии из loading или unavailable эпоху не меняет:
 * EpochScope перезапрашивает данные (invalidateQueries), ввод сохраняется.
 *
 * На каждую эпоху сессии (SessionState.epoch) монтируется EpochScope с
 * key={epoch}: он создаёт свой QueryClient (useState) и перемонтирует
 * потомков в одном коммите. Поэтому после
 * входа, выхода или смены пользователя не остаётся ни данных useQuery
 * (в том числе enabled: false), ни результата, переменных и состояния
 * useMutation, ни введённых значений. Клиент прошлой эпохи очищается;
 * поздние колбэки мутаций и setQueryData прошлой эпохи пишут в него,
 * а не в новый. Неизвестный исход изменения эпоху не меняет: ввод формы
 * сохраняется.
 *
 * Правило границы: оболочка, навигация и тема находятся вне SessionScope
 * и могут использовать useSession, но не useQuery и useMutation —
 * вне границы QueryClient нет.
 *
 * focusTargetId — id области содержимого (в приложении <main> оболочки,
 * его передаёт App.tsx). Если фокус был внутри неё и его элемент
 * перемонтирован, фокус переходит на неё (без прокрутки). Фокус вне
 * области не трогается. Без focusTargetId фокус не переносится.
 *
 * В маршрутах — layout-маршрут без children (рендерит <Outlet />),
 * в тестах — обёртка с children.
 */
export function SessionScope({
  children,
  focusTargetId,
}: {
  children?: ReactNode;
  focusTargetId?: string;
}) {
  const { epoch } = useSession();
  const lastFocus = useRef<{ element: Element; inTarget: boolean } | null>(
    null,
  );

  useEffect(() => {
    if (!focusTargetId) return;
    const onFocusIn = (event: FocusEvent) => {
      if (!(event.target instanceof Element)) return;
      const target = document.getElementById(focusTargetId);
      lastFocus.current = {
        element: event.target,
        inTarget: !!target && target.contains(event.target),
      };
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, [focusTargetId]);

  const firstEpoch = useRef(epoch);
  useLayoutEffect(() => {
    if (!focusTargetId || epoch === firstEpoch.current) return;
    const focus = lastFocus.current;
    const active = document.activeElement;
    if (
      focus?.inTarget &&
      !focus.element.isConnected &&
      (!active || active === document.body)
    )
      document.getElementById(focusTargetId)?.focus({ preventScroll: true });
  }, [epoch, focusTargetId]);

  return <EpochScope key={epoch}>{children ?? <Outlet />}</EpochScope>;
}

/** Одна эпоха: свой QueryClient на всё время монтирования. */
function EpochScope({ children }: { children: ReactNode }) {
  const [client] = useState(createQueryClient);
  const { status } = useSession();

  // И9: до подтверждения сессии чтения шли без cookie. Подтверждение в той
  // же эпохе — перезапросить данные с cookie, без перемонтирования.
  // Сначала отменить чтения в полёте: invalidateQueries в TanStack Query v5
  // отменяет запрос, только если у него уже есть данные, а при первой
  // загрузке присоединяется к летящему гостевому запросу.
  const confirmed = useRef(status === "ready");
  useEffect(() => {
    if (status !== "ready") confirmed.current = false;
    else if (!confirmed.current) {
      confirmed.current = true;
      void client.cancelQueries().then(() => client.invalidateQueries());
    }
  }, [status, client]);

  // Эпоха закончилась: остановить запросы и очистить кеш запросов и изменений.
  useEffect(
    () => () => {
      void client.cancelQueries();
      client.clear();
    },
    [client],
  );

  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
