// Очистка ресурсов, созданных тестовым запуском. Каждый шаг проверяется,
// отказ одного шага не останавливает остальные, а итог сообщает обо всех
// ошибках и роняет прогон.
import type { PrismaSqlResult } from "./prisma-sql.ts";

type Step = () => PrismaSqlResult | void;

export interface Cleanup {
  /** Регистрирует шаг только для ресурса, созданного текущим запуском. */
  add(label: string, step: Step): void;
  /** Выполняет шаги в обратном порядке и бросает ошибку при любом отказе. */
  run(): void;
}

export function createCleanup(): Cleanup {
  const steps: { label: string; step: Step }[] = [];
  return {
    add(label, step) {
      steps.push({ label, step });
    },
    run() {
      const failures: string[] = [];
      for (const { label, step } of steps.splice(0).reverse()) {
        try {
          const result = step();
          if (result && !result.ok) {
            failures.push(`${label}: ${result.output.trim()}`);
          }
        } catch (error) {
          failures.push(
            `${label}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      if (failures.length > 0) {
        throw new Error(
          `Очистка завершилась с ${failures.length} ошибк(ами):\n${failures.join("\n")}`,
        );
      }
    },
  };
}
