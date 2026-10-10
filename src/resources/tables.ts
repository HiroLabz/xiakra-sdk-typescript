/**
 * The agent's own tables, and the rows inside them.
 *
 * `alter` replaces a table's whole column list, while `alterColumn` edits one column
 * in place — the API models them as different routes because replacing the list is
 * how you drop a column, and that is not something to do by accident.
 */

import type { JsonObject } from "../types";
import { page, patch, post, remove, segment, type Call, type PageOptions } from "./base";

export function createTables(call: Call, base: string) {
  const tables = `${base}/tables`;
  const one = (tableId: string) => `${tables}/${segment(tableId)}`;
  return {
    list: <T = JsonObject[]>() => call<T>(tables),
    get: <T = JsonObject>(tableId: string) => call<T>(one(tableId)),
    create: <T = JsonObject>(spec: JsonObject) => call<T>(tables, post(spec)),
    alter: <T = JsonObject>(tableId: string, changes: JsonObject) =>
      call<T>(one(tableId), patch(changes)),
    alterColumn: <T = JsonObject>(tableId: string, columnName: string, changes: JsonObject) =>
      call<T>(`${one(tableId)}/columns/${segment(columnName)}`, patch(changes)),
    delete: (tableId: string) => call<void>(one(tableId), remove()),
    rows: <Row = JsonObject>(tableId: string) => {
      const rows = `${one(tableId)}/rows`;
      return {
        list: <T = JsonObject>(options: PageOptions = {}) => call<T>(`${rows}${page(options)}`),
        insert: <T = JsonObject>(row: Row) => call<T>(rows, post({ data: row })),
        query: <T = JsonObject>(spec: JsonObject = {}) => call<T>(`${rows}/query`, post(spec)),
        update: <T = JsonObject>(rowId: string, changes: Partial<Row>) =>
          call<T>(`${rows}/${segment(rowId)}`, patch({ data: changes })),
        delete: (rowId: string) => call<void>(`${rows}/${segment(rowId)}`, remove()),
      };
    },
  };
}
