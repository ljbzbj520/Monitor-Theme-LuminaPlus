import { describe, expect, it } from "vitest";
import type { HomeNodeSummary } from "@/services/wsStore";
import {
  getHomeGroupOptions,
  getHomeRegionOptions,
  normalizeHomeGroupOrder,
  normalizeHomeRegionOrder,
  sortHomeGroupOptions,
} from "@/utils/homeNodes";

function node(partial: Partial<HomeNodeSummary> & Pick<HomeNodeSummary, "uuid">): HomeNodeSummary {
  return {
    group: "",
    hidden: false,
    region: "",
    online: true,
    trafficDown: 0,
    trafficUp: 0,
    netDown: 0,
    netUp: 0,
    weight: 0,
    ...partial,
  };
}

describe("home node helpers", () => {
  it("builds group tabs from non-empty backend groups and keeps first-seen order", () => {
    expect(
      getHomeGroupOptions([
        node({ uuid: "a", group: "US 美国" }),
        node({ uuid: "b", group: "HK 香港" }),
        node({ uuid: "c", group: "US 美国" }),
        node({ uuid: "d", group: "" }),
      ]),
    ).toEqual(["US 美国", "HK 香港"]);
  });

});

describe("home group ordering", () => {
  it("normalizeHomeGroupOrder trims, drops empties, dedupes, and rejects non-arrays", () => {
    expect(normalizeHomeGroupOrder([" A ", "B", "A", "", null, "B"])).toEqual(["A", "B"]);
    expect(normalizeHomeGroupOrder("nope")).toEqual([]);
    expect(normalizeHomeGroupOrder(undefined)).toEqual([]);
  });

  it("returns the original order when no custom order is set", () => {
    const groups = ["US", "HK", "JP"];
    expect(sortHomeGroupOptions(groups, [])).toBe(groups);
  });

  it("places configured groups first, then appends the rest in original order", () => {
    expect(sortHomeGroupOptions(["US", "HK", "JP", "SG"], ["JP", "US"])).toEqual([
      "JP",
      "US",
      "HK",
      "SG",
    ]);
  });

  it("ignores configured groups that no longer exist and never duplicates", () => {
    expect(sortHomeGroupOptions(["US", "HK"], ["GONE", "HK", "HK"])).toEqual(["HK", "US"]);
  });
});

describe("home region ordering", () => {
  it("normalizeHomeRegionOrder accepts region codes, uppercases, and dedupes", () => {
    expect(normalizeHomeRegionOrder([" us ", "jp", "US", "", 3, null, "香港", "TW"])).toEqual([
      "US",
      "JP",
      "TW",
    ]);
    expect(normalizeHomeRegionOrder("US,JP")).toEqual([]);
  });

  it("sorts home region options by custom order first, then default geographic priority", () => {
    const nodes = [
      node({ uuid: "1", region: "CN" }),
      node({ uuid: "2", region: "HK" }),
      node({ uuid: "3", region: "TW" }),
      node({ uuid: "4", region: "JP" }),
      node({ uuid: "5", region: "US" }),
      node({ uuid: "6", region: "AU" }),
    ];
    expect(
      getHomeRegionOptions(nodes, ["US", "JP", "CN", "AU", "HK", "TW"]).map((r) => r.code),
    ).toEqual(["US", "JP", "CN", "AU", "HK", "TW"]);
  });
});
