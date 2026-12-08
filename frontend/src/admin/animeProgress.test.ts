import { describe, expect, it } from "vitest";
import { canStepBack, stepAnimeProgress } from "./animeProgress";

describe("stepAnimeProgress 加一集", () => {
  it("想看加到第一集后变成在追", () => {
    expect(stepAnimeProgress({ status: "planned", watched: null, total: 12 }, 1)).toEqual({
      watched: 1,
      status: "watching",
    });
  });

  it("加到总集数就自动标记已看完", () => {
    expect(stepAnimeProgress({ status: "watching", watched: 11, total: 12 }, 1)).toEqual({
      watched: 12,
      status: "completed",
    });
  });

  it("超过总集数不会越界", () => {
    expect(stepAnimeProgress({ status: "watching", watched: 12, total: 12 }, 1)).toEqual({
      watched: 12,
      status: "completed",
    });
  });

  it("总集数未知时按实际集数往上加", () => {
    expect(stepAnimeProgress({ status: "watching", watched: 3, total: null }, 1)).toEqual({
      watched: 4,
      status: "watching",
    });
  });

  it("已看完不再继续加", () => {
    expect(stepAnimeProgress({ status: "completed", watched: 12, total: 12 }, 1)).toBeNull();
  });
});

describe("stepAnimeProgress 退一集", () => {
  it("在追退一集仍然是当前状态", () => {
    expect(stepAnimeProgress({ status: "watching", watched: 2, total: 12 }, -1)).toEqual({
      watched: 1,
      status: "watching",
    });
  });

  it("退到 0 集回到想看，并把集数清空", () => {
    expect(stepAnimeProgress({ status: "watching", watched: 1, total: 12 }, -1)).toEqual({
      watched: null,
      status: "planned",
    });
  });

  it("已看完退一集先降级成在追，避免前台仍显示满格", () => {
    expect(stepAnimeProgress({ status: "completed", watched: 12, total: 12 }, -1)).toEqual({
      watched: 11,
      status: "watching",
    });
  });

  it("已看完但没有记录集数时按总集数退", () => {
    expect(stepAnimeProgress({ status: "completed", watched: null, total: 12 }, -1)).toEqual({
      watched: 11,
      status: "watching",
    });
  });

  it("单集番看完后退一集回到想看", () => {
    expect(stepAnimeProgress({ status: "completed", watched: null, total: 1 }, -1)).toEqual({
      watched: null,
      status: "planned",
    });
  });

  it("想看的没有进度可退", () => {
    expect(stepAnimeProgress({ status: "planned", watched: null, total: 12 }, -1)).toBeNull();
  });

  it("搁置退到 0 集保留搁置状态", () => {
    expect(stepAnimeProgress({ status: "paused", watched: 1, total: 12 }, -1)).toEqual({
      watched: null,
      status: "paused",
    });
  });
});

describe("canStepBack", () => {
  it("已看完的可以退，即使集数没记", () => {
    expect(canStepBack({ status: "completed", watched: null, total: 12 })).toBe(true);
  });

  it("看过几集可以退", () => {
    expect(canStepBack({ status: "watching", watched: 2, total: 12 })).toBe(true);
  });

  it("想看的不给退", () => {
    expect(canStepBack({ status: "planned", watched: null, total: 12 })).toBe(false);
    expect(canStepBack({ status: "planned", watched: 0, total: 12 })).toBe(false);
  });
});
