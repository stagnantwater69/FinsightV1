// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useImportHistoryPage } from "./useImportHistoryPage";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("./api", () => ({ api: { get } }));

type Row = { id: number };

function page(totalCount: number, ids: number[]) {
  return { data: { totalCount, items: ids.map((id) => ({ id })) } };
}

describe("Import history pages", () => {
  beforeEach(() => {
    get.mockReset();
    localStorage.clear();
  });

  it("ignores a slower page after the owner moves to another page", async () => {
    let resolveEarlier!: (value: ReturnType<typeof page>) => void;
    get.mockResolvedValueOnce(page(31, [1]))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveEarlier = resolve; }))
      .mockResolvedValueOnce(page(31, [31]));
    const { result } = renderHook(() => useImportHistoryPage<Row>(3, "receipts"));

    await waitFor(() => expect(result.current.items).toEqual([{ id: 1 }]));
    expect(get).toHaveBeenNthCalledWith(1, "/records/receipts", expect.objectContaining({
      params: { businessProfileId: 3, status: "all", offset: 0, take: 10 },
    }));
    act(() => result.current.setPage(2));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    act(() => result.current.setPage(4));
    await waitFor(() => expect(result.current.items).toEqual([{ id: 31 }]));
    const earlierSignal = get.mock.calls[1]?.[1].signal;
    expect(earlierSignal.aborted).toBe(true);

    await act(async () => { resolveEarlier(page(1, [])); });

    expect(result.current.page).toBe(4);
    expect(result.current.totalCount).toBe(31);
    expect(result.current.items).toEqual([{ id: 31 }]);
  });

  it("loads the last available page when the total shrinks", async () => {
    get.mockResolvedValueOnce(page(31, [1])).mockResolvedValueOnce(page(14, [])).mockResolvedValueOnce(page(14, [11]));
    const { result } = renderHook(() => useImportHistoryPage<Row>(3, "csv"));

    await waitFor(() => expect(result.current.items).toEqual([{ id: 1 }]));
    act(() => result.current.setPage(4));
    await waitFor(() => expect(result.current.items).toEqual([{ id: 11 }]));

    expect(result.current.page).toBe(2);
    expect(result.current.totalCount).toBe(14);
    expect(get).toHaveBeenNthCalledWith(3, "/records/csv-imports/batches", expect.objectContaining({
      params: { businessProfileId: 3, offset: 10, pageSize: 10 },
    }));
  });
});
