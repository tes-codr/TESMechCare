import { Skeleton } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { type ReactNode, useMemo, useState } from 'react';
import { Button } from './Button';

// Lists of records (D-087). On a computer: a table with a sticky header, sortable columns, row
// actions at the right, filter chips above and paging below. On a phone (390 pixels): the same
// rows as cards, the first column as the card's title and the actions at the bottom of each
// card. Only one of the two is in the page at a time, so every row exists once.
//
// Sorting is on the rows given (the current page); the server decides what each page holds.

export interface DataColumn<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  /** Makes the column sortable by this value. */
  sortValue?: (row: T) => string | number;
  /** Right-aligned, for numbers. */
  numeric?: boolean;
  /** Left out of the phone card (for example when the title already shows it). */
  hideOnPhone?: boolean;
}

export interface FilterChip {
  label: string;
  onRemove: () => void;
}

export interface Paging {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
}

export interface DataTableProps<T> {
  /** What the list holds, for screen readers ("Machines"). */
  caption: string;
  columns: readonly DataColumn<T>[];
  /** undefined while loading. */
  rows: readonly T[] | undefined;
  rowKey: (row: T) => string;
  /** Extra attributes on each row, such as data-machine. */
  rowAttributes?: (row: T) => Record<`data-${string}`, string>;
  rowActions?: (row: T) => ReactNode;
  filters?: readonly FilterChip[];
  paging?: Paging;
  /** Shown when there are no rows: what that means and what to do next. */
  empty: ReactNode;
}

type Sort = { key: string; direction: 'ascending' | 'descending' } | undefined;

export function DataTable<T>({
  caption,
  columns,
  rows,
  rowKey,
  rowAttributes,
  rowActions,
  filters,
  paging,
  empty,
}: DataTableProps<T>) {
  const phone = useMediaQuery('(max-width: 48em)', false, { getInitialValueInEffect: false });
  const [sort, setSort] = useState<Sort>();
  const sorted = useMemo(() => {
    const column = columns.find((c) => c.key === sort?.key);
    if (rows === undefined || column?.sortValue === undefined || sort === undefined) return rows;
    const value = column.sortValue;
    const factor = sort.direction === 'ascending' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const x = value(a);
      const y = value(b);
      return (
        (typeof x === 'number' && typeof y === 'number'
          ? x - y
          : String(x).localeCompare(String(y), undefined, { numeric: true })) * factor
      );
    });
  }, [rows, columns, sort]);

  function toggleSort(key: string) {
    setSort((was) =>
      was?.key !== key
        ? { key, direction: 'ascending' }
        : was.direction === 'ascending'
          ? { key, direction: 'descending' }
          : undefined,
    );
  }

  const [titleColumn, ...otherColumns] = columns;
  return (
    <div className="mc-datatable">
      {filters !== undefined && filters.length > 0 && (
        <ul className="mc-chips" aria-label="Filters">
          {filters.map((chip) => (
            <li key={chip.label} className="mc-chip">
              <span>{chip.label}</span>
              <button
                type="button"
                className="mc-chip-remove"
                onClick={chip.onRemove}
                aria-label={`Remove filter: ${chip.label}`}
              >
                <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {sorted === undefined ? (
        <div className="mc-card mc-table-loading" aria-busy="true">
          <span className="mc-visually-hidden">{`Loading ${caption.toLowerCase()}…`}</span>
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="mc-skeleton-row" aria-hidden="true">
              <Skeleton height={14} width="22%" radius="sm" />
              <Skeleton height={14} width="38%" radius="sm" />
              <Skeleton height={14} width="18%" radius="sm" />
            </div>
          ))}
        </div>
      ) : sorted.length === 0 ? (
        <div className="mc-card mc-empty">{empty}</div>
      ) : phone ? (
        <ul className="mc-row-cards" aria-label={caption}>
          {sorted.map((row) => (
            <li key={rowKey(row)} className="mc-card mc-row-card" {...rowAttributes?.(row)}>
              {titleColumn !== undefined && (
                <div className="mc-row-card-title">{titleColumn.render(row)}</div>
              )}
              <dl className="mc-row-card-fields">
                {otherColumns
                  .filter((c) => c.hideOnPhone !== true)
                  .map((c) => (
                    <div key={c.key}>
                      <dt>{c.header}</dt>
                      <dd>{c.render(row)}</dd>
                    </div>
                  ))}
              </dl>
              {rowActions !== undefined && (
                <div className="mc-row-card-actions">{rowActions(row)}</div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <div className="mc-card mc-table-wrap">
          <table className="mc-table">
            <caption className="mc-visually-hidden">{caption}</caption>
            <thead>
              <tr>
                {columns.map((c) => {
                  const direction = sort?.key === c.key ? sort.direction : undefined;
                  return (
                    <th
                      key={c.key}
                      scope="col"
                      data-numeric={c.numeric || undefined}
                      {...(c.sortValue !== undefined && { 'aria-sort': direction ?? 'none' })}
                    >
                      {c.sortValue !== undefined ? (
                        <button
                          type="button"
                          className="mc-sort"
                          onClick={() => toggleSort(c.key)}
                          data-direction={direction}
                        >
                          {c.header}
                          <span className="mc-sort-icon" aria-hidden="true" />
                        </button>
                      ) : (
                        c.header
                      )}
                    </th>
                  );
                })}
                {rowActions !== undefined && (
                  <th scope="col" className="mc-actions-col">
                    <span className="mc-visually-hidden">Actions</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {sorted.map((row) => (
                <tr key={rowKey(row)} {...rowAttributes?.(row)}>
                  {columns.map((c) => (
                    <td key={c.key} data-numeric={c.numeric || undefined}>
                      {c.render(row)}
                    </td>
                  ))}
                  {rowActions !== undefined && (
                    <td className="mc-actions-col">
                      <div className="mc-row-actions">{rowActions(row)}</div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {paging !== undefined && paging.total > 0 && <PagingBar paging={paging} />}
    </div>
  );
}

function PagingBar({ paging }: { paging: Paging }) {
  const first = (paging.page - 1) * paging.pageSize + 1;
  const last = Math.min(paging.total, paging.page * paging.pageSize);
  return (
    <nav className="mc-paging" aria-label="Pages">
      <span className="mc-paging-text">{`Showing ${first}–${last} of ${paging.total}`}</span>
      <div className="mc-paging-buttons">
        <Button
          variant="secondary"
          disabled={paging.page <= 1}
          onClick={() => paging.onPage(paging.page - 1)}
        >
          Previous
        </Button>
        <Button
          variant="secondary"
          disabled={last >= paging.total}
          onClick={() => paging.onPage(paging.page + 1)}
        >
          Next
        </Button>
      </div>
    </nav>
  );
}
