import { QueryClientProvider } from "@tanstack/react-query";
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { Outlet } from "react-router";
import { useSession } from "./ApiContext";
import { createQueryClient } from "./queryClient";

/** id элемента <main> оболочки (AppShell): туда переходит фокус после смены сессии. */
const MAIN_ID = "main";

/**
 * Граница приватных данных. Всё, что читает или меняет данные API
 * (useQuery, useMutation, формы), рендерится внутри неё.
 *
 * На каждую эпоху сессии (SessionState.epoch) создаётся свой QueryClient,
 * а потомки перемонтируются по key={epoch} в одном коммите. Поэтому после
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
 * Если фокус был внутри <main> и его элемент перемонтирован, фокус
 * переходит на <main> (без прокрутки). Фокус вне <main> не трогается.
 *
 * В маршрутах — layout-маршрут без children (рендерит <Outlet />),
 * в тестах — обёртка с children.
 */
export function SessionScope({ children }: { children?: ReactNode }) {
  const { epoch } = useSession();
  const client = useMemo(() => {
    void epoch;
    return createQueryClient();
  }, [epoch]);
  const lastFocus = useRef<{ element: Element; inMain: boolean } | null>(null);

  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      if (!(event.target instanceof Element)) return;
      const main = document.getElementById(MAIN_ID);
      lastFocus.current = {
        element: event.target,
        inMain: !!main && main.contains(event.target),
      };
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, []);

  // Клиент прошлой эпохи: остановить запросы и очистить кеш запросов и изменений.
  useEffect(
    () => () => {
      void client.cancelQueries();
      client.clear();
    },
    [client],
  );

  const firstEpoch = useRef(epoch);
  useLayoutEffect(() => {
    if (epoch === firstEpoch.current) return;
    const focus = lastFocus.current;
    const active = document.activeElement;
    if (
      focus?.inMain &&
      !focus.element.isConnected &&
      (!active || active === document.body)
    )
      document.getElementById(MAIN_ID)?.focus({ preventScroll: true });
  }, [epoch]);

  return (
    <QueryClientProvider client={client}>
      <Fragment key={epoch}>{children ?? <Outlet />}</Fragment>
    </QueryClientProvider>
  );
}
