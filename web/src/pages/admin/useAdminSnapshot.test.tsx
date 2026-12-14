// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { beginServerStateSession, endServerStateSession, invalidateServerState, peekServerState, queryServerState } from "../../lib/serverStateCache";
import { useAdminSnapshot, type AdminSnapshotRequest } from "./useAdminSnapshot";

const scope = { resource: "/admin/overview", businessProfileId: null };
const fetchOverview = vi.fn<() => Promise<number>>();
const read = ({ signal, force }: AdminSnapshotRequest) => queryServerState(scope, fetchOverview, { signal, force });

beforeEach(() => {
  beginServerStateSession(1);
  fetchOverview.mockReset().mockResolvedValue(12);
});

afterEach(() => { endServerStateSession(); });

describe("admin overview snapshots", () => {
  it("reuses a fresh overview on return and refreshes after invalidation", async () => {
    const first = renderHook(() => useAdminSnapshot(scope.resource, read));
    await waitFor(() => expect(first.result.current.data).toBe(12));
    first.unmount();

    const second = renderHook(() => useAdminSnapshot(scope.resource, read));
    expect(second.result.current.data).toBe(12);
    expect(fetchOverview).toHaveBeenCalledTimes(1);

    fetchOverview.mockResolvedValue(11);
    act(() => invalidateServerState({ resourcePrefix: scope.resource }));
    await waitFor(() => expect(second.result.current.data).toBe(11));
    expect(fetchOverview).toHaveBeenCalledTimes(2);
  });

  it("keeps the previous data on network failure and clears it after access is denied", async () => {
    const { result } = renderHook(() => useAdminSnapshot(scope.resource, read));
    await waitFor(() => expect(result.current.data).toBe(12));

    fetchOverview.mockRejectedValueOnce(new Error("Connection lost"));
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.error).toBe("Connection lost"));
    expect(result.current.data).toBe(12);

    fetchOverview.mockRejectedValueOnce({ isAxiosError: true, response: { status: 403, data: { error: "Access denied" } } });
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.error).toBe("Access denied"));
    expect(result.current.data).toBeNull();
    expect(peekServerState(scope)).toBeNull();
  });
});
