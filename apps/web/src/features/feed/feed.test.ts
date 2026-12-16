import { describe, expect, it } from "vitest";
import { chunks, placeCards } from "./feed";

describe("раскладка по колонкам", () => {
  it("каждая карточка — в самую короткую колонку, при равенстве — левее", () => {
    const { cards, height } = placeCards(
      [
        { width: 100, height: 200 },
        { width: 100, height: 100 },
        { width: 100, height: 100 },
        { width: 100, height: 100 },
      ],
      2,
      210,
      10,
      0,
    );
    expect(cards.map((c) => [c.left, c.top])).toEqual([
      [0, 0],
      [110, 0],
      [110, 110],
      [0, 210],
    ]);
    expect(height).toBe(310);
  });

  it("новые карточки не сдвигают уже размещённые", () => {
    const images = [
      { width: 720, height: 960 },
      { width: 800, height: 600 },
      { width: 600, height: 1400 },
    ];
    const before = placeCards(images, 2, 300, 6, 36).cards;
    const after = placeCards(
      [...images, { width: 500, height: 500 }],
      2,
      300,
      6,
      36,
    ).cards;
    expect(after.slice(0, 3)).toEqual(before);
  });

  it("пакеты по 100", () => {
    expect(
      chunks(Array.from({ length: 201 }, (_, i) => i)).map((c) => c.length),
    ).toEqual([100, 100, 1]);
  });
});
