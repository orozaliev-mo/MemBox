// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { Chip } from "../Chip/Chip";
import { Icon } from "../Icon/Icon";
import { Button } from "./Button";

afterEach(cleanup);

it("кнопка по умолчанию не отправляет форму", () => {
  render(<Button>Создать</Button>);
  expect(
    screen.getByRole("button", { name: "Создать" }).getAttribute("type"),
  ).toBe("button");
});

it("кнопка-иконка доступна по подписи, иконка скрыта от скринридера", () => {
  render(
    <Button variant="icon" aria-label="Закрыть">
      <Icon name="close" />
    </Button>,
  );
  const button = screen.getByRole("button", { name: "Закрыть" });
  expect(button.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
});

it("фильтр передаёт выбранное состояние через aria-pressed", () => {
  render(
    <>
      <Chip pressed>Все</Chip>
      <Chip pressed={false}>Коты</Chip>
    </>,
  );
  expect(
    screen.getByRole("button", { name: "Все", pressed: true }),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Коты", pressed: false }),
  ).toBeTruthy();
});
