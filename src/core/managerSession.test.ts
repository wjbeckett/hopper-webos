import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/errors";
import type { HouseholdManager } from "../api/silo";
import { ManagerPinCancelled, managerRunner } from "./managerSession";

const stale = () => new ApiError({ status: 403, path: "/profiles", code: "profile_verification_required" });

function household() {
  let manager: HouseholdManager | null = { profileId: "1", profileToken: "old" };
  const reverify = vi.fn(async (): Promise<HouseholdManager | null> => (manager = { profileId: "1", profileToken: "new" }));
  const run = managerRunner(() => manager, reverify);
  const call = vi.fn(async (used: HouseholdManager) => {
    if (used.profileToken === "old") throw stale();
    return used.profileToken;
  });
  return { run, reverify, call };
}

describe("a stale manager token (#597)", () => {
  it("asks for the PIN and sends the call once more", async () => {
    const { run, reverify, call } = household();
    await expect(run(call)).resolves.toBe("new");
    expect(call).toHaveBeenCalledTimes(2);
    await expect(run(call)).resolves.toBe("new");
    expect(reverify).toHaveBeenCalledTimes(1);
  });

  it("asks once for calls that fail together", async () => {
    const { run, reverify, call } = household();
    await expect(Promise.all([run(call), run(call)])).resolves.toEqual(["new", "new"]);
    expect(reverify).toHaveBeenCalledTimes(1);
  });

  it("sends nothing more when the question is cancelled", async () => {
    const manager = { profileId: "1" };
    const run = managerRunner(() => manager, async () => null);
    const call = vi.fn(async () => { throw stale(); });
    await expect(run(call)).rejects.toBeInstanceOf(ManagerPinCancelled);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("drops a call left over from a Manage session that has ended", async () => {
    let manager: HouseholdManager = { profileId: "1", session: 1 };
    const reverify = vi.fn(async () => null);
    const run = managerRunner(() => manager, reverify);
    const call = vi.fn(async () => { manager = { profileId: "1", session: 2 }; throw stale(); });
    await expect(run(call)).rejects.toBeInstanceOf(ManagerPinCancelled);
    expect(call).toHaveBeenCalledTimes(1);
    expect(reverify).not.toHaveBeenCalled();
  });

  it("passes other refusals through", async () => {
    const reverify = vi.fn(async () => null);
    const refused = new ApiError({ status: 403, path: "/profiles", code: "forbidden" });
    const run = managerRunner(() => ({ profileId: "1" }), reverify);
    await expect(run(async () => { throw refused; })).rejects.toBe(refused);
    expect(reverify).not.toHaveBeenCalled();
  });
});
