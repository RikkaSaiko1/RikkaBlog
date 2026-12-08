import { describe, expect, it } from "vitest";
import { getStatTrendDisplay } from "./statTrend";

describe("getStatTrendDisplay", () => {
  it("shows positive changes", () => {
    expect(getStatTrendDisplay({ recent: 5, previous: 2 })).toMatchObject({
      label: "+3",
      className: "",
    });
  });

  it("marks negative changes", () => {
    expect(getStatTrendDisplay({ recent: 1, previous: 4 })).toMatchObject({
      label: "-3",
      className: "is-down",
    });
  });

  it("marks unchanged activity as neutral", () => {
    expect(getStatTrendDisplay({ recent: 2, previous: 2 })).toMatchObject({
      label: "0",
      className: "is-neutral",
    });
  });

  it("clearly reports unavailable trend data", () => {
    expect(getStatTrendDisplay(undefined)).toMatchObject({
      label: "—",
      className: "is-neutral",
      description: "趋势数据暂不可用",
    });
  });
});
