import type { SelectOption } from "@tau/ui";
import type { OpenListSortBy, OpenListStreamMode } from "../types";

export const STREAM_MODE_OPTIONS: SelectOption<OpenListStreamMode>[] = [
  { value: "direct", label: "直链优先（推荐）" },
  { value: "proxy", label: "经 OpenList 服务中转" },
];

export const SORT_OPTIONS: SelectOption<OpenListSortBy>[] = [
  { value: "updated", label: "按修改时间" },
  { value: "name", label: "按名称排序" },
  { value: "size", label: "按文件大小" },
];

export function buildRootPathOptions(mounts: readonly string[], current: string): SelectOption<string>[] {
  const seen = new Set<string>(["/"]);
  const options: SelectOption<string>[] = [{ value: "/", label: "/（全部挂载目录）" }];
  for (const name of mounts) {
    const path = `/${name}`;
    if (seen.has(path)) continue;
    seen.add(path);
    options.push({ value: path, label: path });
  }
  if (current && !seen.has(current)) {
    options.push({ value: current, label: current });
  }
  return options;
}
