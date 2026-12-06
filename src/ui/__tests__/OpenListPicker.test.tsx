// @vitest-environment jsdom
import { act, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginContext, VideoPickerProps, VideoPickerSelection } from "@tau/plugins";
import { OpenListStore } from "../../store";
import { createFakeContext, deferred, jsonResponse, serverFetch } from "../../__tests__/helpers";
import { createOpenListVideoPicker } from "../OpenListPicker";

vi.mock("@tau/ui", () => {
  const Segmented = ({ children }: { children: ReactNode }) => <div>{children}</div>;
  Segmented.Item = ({ label }: { label: string }) => <span>{label}</span>;
  return {
    Button: ({
      loading,
      disabled,
      onClick,
      children,
    }: ButtonHTMLAttributes<HTMLButtonElement> & {
      loading?: boolean;
      loadingText?: string;
      block?: boolean;
      variant?: string;
      size?: string;
    }) => (
      <button onClick={onClick} disabled={disabled || loading}>
        {children}
      </button>
    ),
    Input: ({
      value,
      type,
      onChange,
      onKeyDown,
      disabled,
    }: Omit<InputHTMLAttributes<HTMLInputElement>, "size"> & { size?: string }) => (
      <input
        value={value}
        type={type}
        onChange={onChange}
        onKeyDown={onKeyDown}
        disabled={disabled}
      />
    ),
    Select: () => <span />,
    Spinner: () => <span role="progressbar" />,
    Segmented,
  };
});

const roots: Root[] = [];

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function mountPicker(
  store: OpenListStore,
  context: PluginContext,
  props: Partial<VideoPickerProps> = {}
) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  const Picker = createOpenListVideoPicker(store);
  await act(async () =>
    root.render(
      <Picker
        context={context}
        config={{}}
        multiple
        openSettings={() => undefined}
        onCancel={() => undefined}
        onConfirm={() => undefined}
        {...props}
      />
    )
  );
  return { container, root };
}

function button(container: HTMLElement, label: string) {
  const target = [...container.querySelectorAll("button")].find(item => item.textContent === label);
  if (!target) throw new Error(`Missing action: ${label}`);
  return target;
}

async function click(target: HTMLElement) {
  await act(async () => target.click());
}

async function change(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (!setter) throw new Error("Input value setter is unavailable");
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("OpenList 选片器状态契约", () => {
  it("冷启动恢复配置后直接请求记忆目录", async () => {
    const paths: string[] = [];
    const { ctx } = createFakeContext(async (input, init) => {
      if (String(input).endsWith("/api/fs/list")) paths.push(JSON.parse(String(init?.body)).path);
      return serverFetch(input, init);
    });
    const seed = new OpenListStore(ctx);
    await seed.connect({ serverUrl: "https://pan.test", authMode: "token", token: "token" });
    await seed.updatePrefs({ lastPath: "/saved", streamMode: "proxy" });
    paths.length = 0;
    await mountPicker(new OpenListStore(ctx), ctx);
    expect(paths).toEqual(["/saved"]);
  });

  it("第一页无媒体时仍可翻页，文件校验失败和宿主写入失败均保留选择并解除锁定", async () => {
    const { ctx } = createFakeContext(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/fs/list")) {
        const body = JSON.parse(String(init?.body));
        return jsonResponse({
          code: 200,
          data: {
            total: 52,
            content:
              body.page === 1
                ? Array.from({ length: 50 }, (_, i) => ({ name: `${i}.pdf`, type: 4 }))
                : [
                    { name: "A.mp4", type: 2 },
                    { name: "B.mp4", type: 2 },
                  ],
          },
        });
      }
      if (url.endsWith("/api/fs/get")) {
        const { path } = JSON.parse(String(init?.body));
        return path === "/B.mp4"
          ? jsonResponse({ code: 404, message: "object not found" })
          : jsonResponse({ code: 200, data: { name: "A.mp4" } });
      }
      return serverFetch(input, init);
    });
    const store = new OpenListStore(ctx);
    await store.connect({ serverUrl: "https://pan.test", authMode: "token", token: "token" });
    const selections: VideoPickerSelection[] = [];
    const locked: boolean[] = [];
    let hostFails = true;
    const { container } = await mountPicker(store, ctx, {
      setLocked: value => locked.push(value),
      onConfirm: selection => {
        if (hostFails) throw new Error("Host write failed");
        selections.push(selection);
      },
    });
    await click(button(container, "加载更多"));
    const rows = [...container.querySelectorAll<HTMLElement>('[role="checkbox"]')];
    await click(rows[0]);
    await click(rows[1]);
    await click(button(container, "添加视频 (2)"));
    expect(rows.map(row => row.getAttribute("aria-checked"))).toEqual(["true", "true"]);
    expect(selections).toEqual([]);
    expect(locked.at(-1)).toBe(false);
    await click(rows[1]);
    await click(button(container, "添加视频 (1)"));
    expect(rows[0].getAttribute("aria-checked")).toBe("true");
    expect(locked.at(-1)).toBe(false);
    hostFails = false;
    await click(button(container, "添加视频 (1)"));
    expect(selections.flatMap(selection => selection.items.map(item => item.ref.path))).toEqual([
      "/A.mp4",
    ]);
  });

  it("新链接定位完成前不能提交旧结果，卸载时解除宿主锁定", async () => {
    const pending = deferred<Response>();
    const { ctx } = createFakeContext(async (input, init) => {
      if (String(input).endsWith("/api/fs/get")) {
        const { path } = JSON.parse(String(init?.body));
        return path === "/B.mp4"
          ? pending.promise
          : jsonResponse({ code: 200, data: { name: "A.mp4" } });
      }
      return serverFetch(input, init);
    });
    const store = new OpenListStore(ctx);
    await store.connect({ serverUrl: "https://pan.test", authMode: "token", token: "token" });
    const selections: VideoPickerSelection[] = [];
    const locks: boolean[] = [];
    const writing = deferred<void>();
    const { container, root } = await mountPicker(store, ctx, {
      initialUrl: "https://pan.test/A.mp4",
      multiple: false,
      embedded: true,
      setLocked: value => locks.push(value),
      onConfirm: async selection => {
        selections.push(selection);
        await writing.promise;
      },
    });
    const input = container.querySelector("input");
    if (!input) throw new Error("Link input is unavailable");
    await change(input, "https://pan.test/B.mp4");
    expect(button(container, "添加视频").disabled).toBe(true);
    await click(button(container, "定位文件"));
    await click(button(container, "添加视频"));
    expect(selections).toEqual([]);
    await act(async () => pending.resolve(jsonResponse({ code: 200, data: { name: "B.mp4" } })));
    await click(button(container, "添加视频"));
    expect(selections[0].items.map(item => item.ref.path)).toEqual(["/B.mp4"]);
    expect(locks.at(-1)).toBe(true);
    await act(async () => root.unmount());
    roots.splice(roots.indexOf(root), 1);
    expect(locks.at(-1)).toBe(false);
    await act(async () => writing.resolve());
  });

  it("单选入口始终只提交最后选中的文件", async () => {
    const { ctx } = createFakeContext(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/fs/list"))
        return jsonResponse({
          code: 200,
          data: {
            total: 2,
            content: [
              { name: "A.mp4", type: 2 },
              { name: "B.mp4", type: 2 },
            ],
          },
        });
      if (url.endsWith("/api/fs/get")) {
        const { path } = JSON.parse(String(init?.body));
        return jsonResponse({ code: 200, data: { name: path.slice(1) } });
      }
      return serverFetch(input, init);
    });
    const store = new OpenListStore(ctx);
    await store.connect({ serverUrl: "https://pan.test", authMode: "token", token: "token" });
    const selections: VideoPickerSelection[] = [];
    const { container } = await mountPicker(store, ctx, {
      multiple: false,
      onConfirm: selection => {
        selections.push(selection);
      },
    });
    const rows = [...container.querySelectorAll<HTMLElement>('[role="radio"]')];
    await click(rows[0]);
    await click(rows[1]);
    expect(rows.map(row => row.getAttribute("aria-checked"))).toEqual(["false", "true"]);
    await click(button(container, "选择视频"));
    expect(selections[0].items.map(item => item.ref.path)).toEqual(["/B.mp4"]);
  });

  it("链接密码输入错误后可重试，成功后同目录的其他文件复用密码", async () => {
    const { ctx } = createFakeContext(async (input, init) => {
      if (String(input).endsWith("/api/fs/get")) {
        const { password } = JSON.parse(String(init?.body));
        return password === " folder-password "
          ? jsonResponse({ code: 200, data: { name: "A.mp4" } })
          : jsonResponse({ code: 403, message: "password is incorrect" });
      }
      return serverFetch(input, init);
    });
    const store = new OpenListStore(ctx);
    await store.connect({ serverUrl: "https://pan.test", authMode: "token", token: "token" });
    const { container } = await mountPicker(store, ctx, {
      initialUrl: "https://pan.test/private/A.mp4",
    });
    const input = container.querySelector<HTMLInputElement>('input[type="password"]');
    if (!input) throw new Error("Folder password input is unavailable");
    await change(input, "incorrect-password");
    await click(button(container, "解锁并定位"));
    expect(button(container, "添加视频").disabled).toBe(true);
    await change(input, " folder-password ");
    await click(button(container, "解锁并定位"));
    expect(button(container, "添加视频").disabled).toBe(false);
    expect(store.getFolderPassword("/private/B.mp4")).toBe(" folder-password ");
    expect(store.getFolderPassword("/private-other/B.mp4")).toBe("");
  });

  it("索引关闭后自动载入本地筛选，清空搜索会恢复未匹配文件", async () => {
    const { ctx } = createFakeContext(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/fs/search"))
        return jsonResponse({ code: 404, message: "search not available" });
      if (url.endsWith("/api/fs/list"))
        return jsonResponse({
          code: 200,
          data: {
            total: 2,
            content: [
              { name: "A.mp4", type: 2 },
              { name: "B.mp4", type: 2 },
            ],
          },
        });
      if (url.endsWith("/api/fs/get")) {
        const { path } = JSON.parse(String(init?.body));
        return jsonResponse({ code: 200, data: { name: path.slice(1) } });
      }
      return serverFetch(input, init);
    });
    const store = new OpenListStore(ctx);
    await store.connect({ serverUrl: "https://pan.test", authMode: "token", token: "token" });
    const selections: VideoPickerSelection[] = [];
    const { container } = await mountPicker(store, ctx, {
      onConfirm: selection => {
        selections.push(selection);
      },
    });
    const input = container.querySelector("input");
    if (!input) throw new Error("Search input is unavailable");
    await change(input, "A");
    await act(async () =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    );
    const matched = container.querySelector<HTMLElement>('[role="checkbox"]');
    if (!matched) throw new Error("Matching media is unavailable");
    await click(matched);
    await click(button(container, "添加视频 (1)"));
    expect(selections[0].items.map(item => item.ref.path)).toEqual(["/A.mp4"]);
    await click(button(container, "清空搜索"));
    const restoredRows = container.querySelectorAll<HTMLElement>('[role="checkbox"]');
    await click(restoredRows[1]);
    await click(button(container, "添加视频 (2)"));
    expect(selections[1].items.map(item => item.ref.path)).toEqual(["/A.mp4", "/B.mp4"]);
  });
});
