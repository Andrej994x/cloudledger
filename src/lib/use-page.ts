"use client";

import { useCallback, useState } from "react";
import { useScope } from "@/lib/data/scope-context";

/** Rows per page a person can choose; compact lists start with 25, detailed ones with 10. */
export const PAGE_SIZES = [10, 25, 50, 100] as const;
export const COMPACT_PAGE_SIZE = 25;
export const DETAILED_PAGE_SIZE = 10;

export interface Pager {
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
}

/**
 * The page of one result list. `listKey` names the list: its search, filters, sorting and scope.
 * With another key the list is another one and starts on its first page, so that a page number
 * never survives a change of filter or client.
 */
export function usePage(listKey: string, initialSize: number = COMPACT_PAGE_SIZE): Pager {
  const [at, setAt] = useState({ key: listKey, page: 1 });
  const [pageSize, setPageSize] = useState(initialSize);
  // Forgotten at once, so that going back to the earlier filter also starts on page 1.
  if (at.key !== listKey) setAt({ key: listKey, page: 1 });
  const page = at.key === listKey ? at.page : 1;
  const onPageChange = useCallback(
    (next: number) => setAt({ key: listKey, page: Math.max(1, next) }),
    [listKey],
  );
  const onPageSizeChange = useCallback(
    (size: number) => {
      // The first record on screen stays on screen.
      setAt({ key: listKey, page: Math.floor(((page - 1) * pageSize) / size) + 1 });
      setPageSize(size);
    },
    [listKey, page, pageSize],
  );
  return { page, pageSize, onPageChange, onPageSizeChange };
}

/** `listKey` of a list in the selected scope with these filters. */
export function useListKey(...filters: readonly unknown[]): string {
  const { clientId, subscriptionId, projectId, environmentId } = useScope();
  return JSON.stringify([clientId, subscriptionId, projectId, environmentId, ...filters]);
}

export const pageCount = (total: number, pageSize: number): number =>
  Math.max(1, Math.ceil(total / pageSize));

/** The part of a loaded list that is on the page; a page past the end is the last one. */
export function usePagedItems<T>(
  items: readonly T[],
  listKey: string,
  initialSize?: number,
): { visible: T[]; pagination: Pager & { total: number } } {
  const pager = usePage(listKey, initialSize);
  const page = Math.min(pager.page, pageCount(items.length, pager.pageSize));
  return {
    visible: items.slice((page - 1) * pager.pageSize, page * pager.pageSize),
    pagination: { ...pager, page, total: items.length },
  };
}
