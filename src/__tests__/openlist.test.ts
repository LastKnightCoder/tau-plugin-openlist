import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildOpenListRouteUrl,
  extractUrlExpiresAt,
  fetchSubtitleText,
  getFileDetail,
  listDirectory,
  loginWithPassword,
  parseOpenListLink,
  resolvePlaybackTarget,
  searchDirectory,
} from "../api";
import {
  createOpenListAudioInstance,
  createOpenListMediaRef,
  createOpenListVideoInstance,
} from "../provider";
import { OpenListStore } from "../store";
import { parseSrtOrVtt, pickMatchingSubtitle } from "../subtitles";
import { OpenListApiError, type Fetch } from "../types";
import { createFakeContext, deferred, jsonResponse, serverFetch } from "./helpers";

afterEach(() => vi.restoreAllMocks());

describe("OpenList 链接解析与路由编码", () => {
  it("识别同源页面链接、/d/ 直链与 /p/ 代理链接并正确解码中文路径", () => {
    const server = "https://pan.home-lab.dev";
    expect(parseOpenListLink("https://pan.home-lab.dev/阿里云盘/课%2001.mp4", server)).toBe(
      "/阿里云盘/课 01.mp4"
    );
    expect(parseOpenListLink("https://pan.home-lab.dev/d/NAS/demo.m4a?sign=abc:0", server)).toBe(
      "/NAS/demo.m4a"
    );
    expect(parseOpenListLink("https://pan.home-lab.dev/p/NAS/demo.mp4", server)).toBe(
      "/NAS/demo.mp4"
    );
    expect(parseOpenListLink("https://other.example.com/a.mp4", server)).toBeNull();
  });

  it("支持子路径部署的 OpenList 前缀解析与逐段编码代理 URL", () => {
    const server = "https://home.example.com/list";
    expect(parseOpenListLink("https://home.example.com/list/d/课程/01.mp4", server)).toBe(
      "/课程/01.mp4"
    );
    expect(buildOpenListRouteUrl(server, "p", "/课程/01 #a.mp4", "sig:0")).toBe(
      "https://home.example.com/list/p/%E8%AF%BE%E7%A8%8B/01%20%23a.mp4?sign=sig%3A0"
    );
  });
});

describe("外挂字幕匹配与 SRT/WebVTT 解析", () => {
  it("优先匹配同目录中文字幕与 WebVTT 轨道", () => {
    const picked = pickMatchingSubtitle("Lec01.mp4", [
      "Lec01.en.srt",
      "Lec01.zh-CN.vtt",
      "Lec02.zh-CN.vtt",
    ]);
    expect(picked).toEqual({ name: "Lec01.zh-CN.vtt", language: "zh-cn" });
  });

  it("解析标准 SRT 与 WebVTT 为毫秒时间戳字幕段落并剥离行内标签", () => {
    const srt = [
      "1",
      "00:00:01,500 --> 00:00:04,200",
      "<i>第一句字幕</i>",
      "",
      "2",
      "00:01:02,000 --> 00:01:05,500",
      "第二句",
    ].join("\n");
    expect(parseSrtOrVtt(srt, "zh")).toEqual({
      language: "zh",
      segments: [
        { start: 1500, end: 4200, text: "第一句字幕" },
        { start: 62000, end: 65500, text: "第二句" },
      ],
    });

    const vtt = [
      "WEBVTT",
      "",
      "NOTE comment ignored",
      "",
      "00:05.250 --> 00:08.750 align:center",
      "Hello <b>OpenList</b>",
    ].join("\n");
    expect(parseSrtOrVtt(vtt)).toEqual({
      segments: [{ start: 5250, end: 8750, text: "Hello OpenList" }],
    });
  });
});

describe("OpenList 错误分类、列表过滤与播放地址策略", () => {
  it("准确分类目录密码 403、索引搜索未开启与 401 认证失效", async () => {
    const pwdFetcher: Fetch = async () =>
      jsonResponse({ code: 403, message: "password is incorrect" });
    await expect(
      listDirectory(pwdFetcher, "https://pan.test", "tok", { path: "/priv", mediaType: "video" })
    ).rejects.toMatchObject({ kind: "folder_password" } satisfies Partial<OpenListApiError>);

    const searchOffFetcher: Fetch = async () =>
      jsonResponse({ code: 500, message: "search is not enabled" });
    await expect(
      searchDirectory(searchOffFetcher, "https://pan.test", "tok", {
        parent: "/",
        keywords: "demo",
        mediaType: "video",
      })
    ).rejects.toMatchObject({ kind: "search_disabled" } satisfies Partial<OpenListApiError>);

    const authFetcher: Fetch = async () => jsonResponse({ code: 401, message: "token is expired" });
    await expect(
      listDirectory(authFetcher, "https://pan.test", "tok", { path: "/", mediaType: "video" })
    ).rejects.toMatchObject({ kind: "auth" } satisfies Partial<OpenListApiError>);
  });

  it("列表请求自动识别同目录外挂字幕徽章并统计已过滤的其他文件数", async () => {
    const fetcher: Fetch = async () =>
      jsonResponse({
        code: 200,
        data: {
          total: 4,
          provider: "AliyundriveOpen",
          content: [
            { name: "子目录", is_dir: true, size: 0, modified: "2026-12-06T00:00:00Z" },
            {
              name: "01.mp4",
              is_dir: false,
              size: 1024,
              type: 2,
              modified: "2026-12-06T00:00:00Z",
            },
            { name: "01.srt", is_dir: false, size: 120, type: 4, modified: "2026-12-06T00:00:00Z" },
            {
              name: "slides.pdf",
              is_dir: false,
              size: 800,
              type: 4,
              modified: "2026-12-06T00:00:00Z",
            },
          ],
        },
      });

    const res = await listDirectory(fetcher, "https://pan.test", "tok", {
      path: "/阿里云盘",
      mediaType: "video",
    });
    expect(res.items.map(i => i.name)).toEqual(["子目录", "01.mp4"]);
    expect(res.items[1].hasSubtitle).toBe(true);
    expect(res.otherFileCount).toBe(2);
    expect(res.subtitleNames).toEqual(["01.srt"]);
  });

  it("按直链优先或服务端中转策略解析播放地址", () => {
    const detail = {
      path: "/NAS/film.mp4",
      name: "film.mp4",
      isDir: false,
      size: 2048,
      modified: 0,
      sign: "s1:0",
      rawUrl: "https://cdn.cloud/film.mp4?Expires=1893456000",
      related: [],
    };
    const direct = resolvePlaybackTarget("https://pan.test", detail, "direct");
    expect(direct.kind).toBe("stream");
    expect(direct.url).toBe(detail.rawUrl);

    const proxy = resolvePlaybackTarget("https://pan.test", detail, "proxy");
    expect(proxy.url).toBe("https://pan.test/p/NAS/film.mp4?sign=s1%3A0");
    expect(proxy).not.toHaveProperty("headers");
  });
});

describe("Store 加密目录密码与 Video/Audio 实例契约", () => {
  it("视频播放自动携带加密目录密码、拉取同目录字幕，音频返回流源，401 自动置为失效", async () => {
    const seenPasswords: string[] = [];
    const fetcher: Fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/me")) {
        return jsonResponse({ code: 200, data: { username: "admin", role: 2, base_path: "/" } });
      }
      if (url.endsWith("/api/public/settings")) {
        return jsonResponse({ code: 200, data: { version: "v4.1.0" } });
      }
      if (url.endsWith("/api/fs/list")) {
        return jsonResponse({
          code: 200,
          data: { content: [{ name: "私密课", is_dir: true }], total: 1 },
        });
      }
      if (url.endsWith("/api/fs/get")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { path: string; password?: string };
        seenPasswords.push(body.password ?? "");
        if (body.path.endsWith(".vtt")) {
          return jsonResponse({
            code: 200,
            data: { name: "01.vtt", is_dir: false, raw_url: "https://cdn.test/01.vtt" },
          });
        }
        return jsonResponse({
          code: 200,
          data: {
            name: body.path.split("/").pop(),
            is_dir: false,
            raw_url: `https://cdn.test${body.path}?Expires=1893456000`,
            related: [{ name: "01.vtt", is_dir: false, size: 100 }],
          },
        });
      }
      if (url === "https://cdn.test/01.vtt") {
        return new Response("WEBVTT\n\n00:01.000 --> 00:03.000\nOpenList 字幕测试");
      }
      return jsonResponse({ code: 404 }, 404);
    };

    const { ctx, secrets, storage } = createFakeContext(fetcher);
    const store = new OpenListStore(ctx);
    await store.connect({ serverUrl: "https://pan.test", authMode: "token", token: "perm-tok" });
    await store.saveFolderPassword("/私密课", "secret-2026");

    // 凭据与目录密码只存于 secrets，不泄露到 storage
    expect(secrets.get("openlist.secrets")).toContain("secret-2026");
    expect(JSON.stringify(storage.get("openlist.state"))).not.toContain("perm-tok");
    expect(JSON.stringify(storage.get("openlist.state"))).not.toContain("secret-2026");

    const video = createOpenListVideoInstance(store, fetcher);
    const audio = createOpenListAudioInstance(store, fetcher);

    const videoRef = createOpenListMediaRef(store.getSnapshot(), "/私密课/01.mp4", "01.mp4");
    const audioRef = createOpenListMediaRef(store.getSnapshot(), "/私密课/01.m4a", "01.m4a");
    const play = await video.getPlayback(videoRef, ctx.signal);
    expect(play.kind).toBe("stream");
    expect(seenPasswords[0]).toBe("secret-2026");

    const captions = await video.getCaptions?.(videoRef, ctx.signal);
    expect(captions?.segments).toEqual([{ start: 1000, end: 3000, text: "OpenList 字幕测试" }]);

    const audioPlay = await audio.getPlayback(audioRef, ctx.signal);
    expect(audioPlay.url).toContain("/私密课/01.m4a");

    const expiredAudio = createOpenListAudioInstance(store, async () =>
      jsonResponse({ code: 401, message: "token is expired" })
    );
    await expect(expiredAudio.getPlayback(audioRef, ctx.signal)).rejects.toThrow(/认证已失效/);
    expect(store.getSnapshot().connStatus).toBe("auth-expired");
  });
});

describe("连接凭据与异步提交边界", () => {
  it("配置写入与回滚均失败时，重载拒绝向旧服务发送新服务凭据", async () => {
    const requests: string[] = [];
    const { ctx } = createFakeContext(async (input, init) => {
      requests.push(String(input));
      return serverFetch(input, init);
    });
    const store = new OpenListStore(ctx);
    await store.connect({ serverUrl: "https://a.test", authMode: "token", token: "token-A" });
    const ref = createOpenListMediaRef(store.getSnapshot(), "/movie.mp4", "movie.mp4");
    const writeSecret = ctx.secrets.set;
    vi.spyOn(ctx.storage, "set").mockRejectedValue(new Error("disk full"));
    vi.spyOn(ctx.secrets, "set").mockImplementation(async (key, value) => {
      if (JSON.parse(value).serverUrl === "https://a.test") throw new Error("rollback failed");
      await writeSecret(key, value);
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(
      store.connect({ serverUrl: "https://b.test", authMode: "token", token: "token-B" })
    ).rejects.toThrow("disk full");
    const reloaded = new OpenListStore(ctx);
    expect((await reloaded.ensureHydrated()).token).toBe("");
    await expect(
      createOpenListVideoInstance(reloaded, ctx.fetch).getPlayback(ref, ctx.signal)
    ).rejects.toThrow();
    expect(requests.some(url => url.endsWith("/api/fs/get"))).toBe(false);
  });

  it("断开连接后，已发出的验证和目录密码提交不能恢复旧会话", async () => {
    let verifying = false;
    const started = deferred<void>();
    const response = deferred<Response>();
    const { ctx, secrets } = createFakeContext(async (input, init) => {
      if (verifying && String(input).endsWith("/api/me")) {
        started.resolve();
        return response.promise;
      }
      return serverFetch(input, init);
    });
    const store = new OpenListStore(ctx);
    await store.connect({ serverUrl: "https://a.test", authMode: "token", token: "token-A" });
    const oldId = store.getSnapshot().connectionId;
    await store.saveFolderPassword("/", "root-password");
    expect(store.getFolderPassword("/nested/movie.mp4")).toBe("root-password");
    verifying = true;
    const verify = store.verifyConnection();
    const rejection = expect(verify).rejects.toMatchObject({ name: "AbortError" });
    await started.promise;
    await store.disconnect();
    response.resolve(
      jsonResponse({ code: 200, data: { username: "alice", role: 0, base_path: "/" } })
    );
    await rejection;
    await expect(store.saveFolderPassword("/", "old-password", oldId)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(store.getSnapshot().connStatus).toBe("unconfigured");
    expect(secrets.has("openlist.secrets")).toBe(false);
    expect((await new OpenListStore(ctx).ensureHydrated()).connStatus).toBe("unconfigured");
  });

  it("后完成的旧连接不会覆盖新连接，旧媒体引用也不能访问新服务", async () => {
    const slowResponse = deferred<Response>();
    const started = deferred<void>();
    let slow = false;
    const { ctx } = createFakeContext(async (input, init) => {
      if (slow && String(input) === "https://a.test/api/me") {
        started.resolve();
        return slowResponse.promise;
      }
      return serverFetch(input, init);
    });
    const store = new OpenListStore(ctx);
    await store.connect({ serverUrl: "https://a.test", authMode: "token", token: "token-A" });
    await store.saveFolderPassword("/private", "password-A");
    const refA = createOpenListMediaRef(store.getSnapshot(), "/movie.mp4", "movie.mp4");
    const oldId = store.getSnapshot().connectionId;
    const video = createOpenListVideoInstance(store, ctx.fetch);
    const keyA = video.cacheKey(refA);
    slow = true;
    const oldConnect = store.connect({
      serverUrl: "https://a.test",
      authMode: "token",
      token: "old-token",
    });
    const rejection = expect(oldConnect).rejects.toMatchObject({ name: "AbortError" });
    await started.promise;
    await store.connect({ serverUrl: "https://b.test", authMode: "token", token: "token-B" });
    slowResponse.resolve(
      jsonResponse({ code: 200, data: { username: "alice", role: 0, base_path: "/" } })
    );
    await rejection;
    await store.markAuthExpired(oldId);
    expect(store.getSnapshot().connStatus).toBe("connected");
    expect(store.getFolderPassword("/private/movie.mp4")).toBe("");
    const refB = createOpenListMediaRef(store.getSnapshot(), "/movie.mp4", "movie.mp4");
    expect(keyA).not.toBe(video.cacheKey(refB));
    expect(() => video.cacheKey(refA)).toThrow(/其他 OpenList 服务或账号/);
    await expect(video.getPlayback(refA, ctx.signal)).rejects.toThrow(/其他 OpenList 服务或账号/);
    await expect(
      createOpenListAudioInstance(store, ctx.fetch).getPlayback(refA, ctx.signal)
    ).rejects.toThrow(/其他 OpenList 服务或账号/);
    expect((await new OpenListStore(ctx).ensureHydrated()).serverUrl).toBe("https://b.test");
  });

  it("同账号重登保留媒体身份，用户目录改变后则隔离旧引用和密码", async () => {
    let basePath = "/";
    const { ctx } = createFakeContext(async (input, init) => {
      if (String(input).endsWith("/api/me"))
        return jsonResponse({
          code: 200,
          data: { username: "alice", role: 0, base_path: basePath },
        });
      return serverFetch(input, init);
    });
    const store = new OpenListStore(ctx);
    await store.connect({ serverUrl: "https://pan.test", authMode: "token", token: "token-A" });
    await store.saveFolderPassword("/private", "password");
    const video = createOpenListVideoInstance(store, ctx.fetch);
    const ref = createOpenListMediaRef(store.getSnapshot(), "/movie.mp4", "movie.mp4");
    const key = video.cacheKey(ref);
    await store.connect({ serverUrl: "https://pan.test", authMode: "token", token: "token-B" });
    expect(
      video.cacheKey(createOpenListMediaRef(store.getSnapshot(), "/movie.mp4", "movie.mp4"))
    ).toBe(key);
    expect(store.getFolderPassword("/private/movie.mp4")).toBe("password");
    expect(video.cacheKey(ref)).toBe(key);
    basePath = "/users/alice";
    await store.verifyConnection();
    expect(store.getFolderPassword("/private/movie.mp4")).toBe("");
    expect(() => video.cacheKey(ref)).toThrow(/其他 OpenList 服务或账号/);
    await expect(video.getPlayback(ref, ctx.signal)).rejects.toThrow(/其他 OpenList 服务或账号/);
  });

  it("无法证明归属的旧凭据不会自动绑定普通存储中的服务", async () => {
    const { ctx, secrets, storage } = createFakeContext(serverFetch);
    storage.set("openlist.state", { serverUrl: "https://a.test", authMode: "token" });
    secrets.set(
      "openlist.secrets",
      JSON.stringify({ token: "unbound-token", folderPasswords: { "/": "unbound-password" } })
    );
    const store = new OpenListStore(ctx);
    expect(await store.ensureHydrated()).toMatchObject({ connStatus: "auth-expired", token: "" });
    expect(store.getFolderPassword("/movie.mp4")).toBe("");
  });
});

describe("第三方协议与字幕的实际边界", () => {
  it("非根账号搜索结果、网页链接和签名下载路径都对应同一用户文件", async () => {
    const basePath = "/users/alice";
    const server = "https://pan.test/openlist";
    const result = await searchDirectory(
      async () =>
        jsonResponse({
          code: 200,
          data: {
            total: 2,
            content: [
              { parent: "/users/alice/课程", name: "01 #%.mp4", type: 2 },
              { parent: "/users/alice2", name: "private.mp4", type: 2 },
            ],
          },
        }),
      server,
      "token",
      { parent: "/", keywords: "01", mediaType: "video", basePath }
    );
    expect(result.items.map(item => item.path)).toEqual(["/课程/01 #%.mp4"]);
    const route = buildOpenListRouteUrl(server, "p", result.items[0].path, "signature:0", basePath);
    expect(new URL(route).pathname).toBe(
      "/openlist/p/users/alice/%E8%AF%BE%E7%A8%8B/01%20%23%25.mp4"
    );
    expect(parseOpenListLink(route, server, basePath)).toBe(result.items[0].path);
    expect(parseOpenListLink(`${server}/课程/01%20%23%25.mp4`, server, basePath)).toBe(
      result.items[0].path
    );
    expect(parseOpenListLink(`${server}/p/users/alice2/private.mp4`, server, basePath)).toBeNull();
    expect(parseOpenListLink(`${server}/p/users/alice/a%2fb.mp4`, server, basePath)).toBeNull();
  });

  it("页面 header 不会成为媒体请求头，下载路由只携带签名", async () => {
    const detail = await getFileDetail(
      async () =>
        jsonResponse({
          code: 200,
          data: {
            name: "movie.mp4",
            raw_url: "https://cdn.test/movie.mp4",
            sign: "sig:0",
            header: JSON.stringify({ Authorization: "page-content", Cookie: "page-content" }),
          },
        }),
      "https://pan.test",
      "api-token",
      { path: "/movie.mp4" }
    );
    expect(detail).not.toHaveProperty("headers");
    const target = resolvePlaybackTarget("https://pan.test", detail, "proxy", "/users/alice");
    expect(new URL(target.url).pathname).toBe("/p/users/alice/movie.mp4");
    expect(target).not.toHaveProperty("headers");
  });

  it("链接中的密码、签名与用户信息不会随媒体原链接写入宿主", async () => {
    const { ctx } = createFakeContext(async (input, init) => {
      if (String(input).endsWith("/api/fs/get")) {
        const body = JSON.parse(String(init?.body));
        return jsonResponse({ code: 200, data: { name: body.path.slice(1) } });
      }
      return serverFetch(input, init);
    });
    const store = new OpenListStore(ctx);
    await store.connect({
      serverUrl: "https://pan.test",
      authMode: "token",
      token: "private-token",
    });
    const video = createOpenListVideoInstance(store, ctx.fetch);
    const selected = await video.resolveUrl?.(
      "https://user:secret@pan.test/d/movie.mp4?sign=private-sign%3A0&password=private-password#fragment",
      ctx.signal
    );
    expect(selected?.url).toBe("https://pan.test/movie.mp4");
    expect(JSON.stringify(selected)).not.toMatch(
      /private-token|private-sign|private-password|user:secret/
    );
  });

  it("普通搜索故障和刷新权限拒绝不会进入索引关闭或密码分支", async () => {
    await expect(
      searchDirectory(
        async () => jsonResponse({ code: 500, message: "database is locked" }),
        "https://pan.test",
        "token",
        {
          parent: "/",
          keywords: "movie",
          mediaType: "video",
        }
      )
    ).rejects.toMatchObject({ kind: "api" });
    await expect(
      listDirectory(
        async () => jsonResponse({ code: 403, message: "Refresh without permission" }),
        "https://pan.test",
        "token",
        {
          path: "/",
          refresh: true,
          mediaType: "video",
        }
      )
    ).rejects.toMatchObject({ kind: "api" });
  });

  it("账号登录发送官方静态 hash 和验证码，认证仍使用裸令牌", async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const fetcher: Fetch = async (input, init) => {
      requests.push({ url: String(input), init });
      return jsonResponse({ code: 200, data: { token: "session-token" } });
    };
    await loginWithPassword(fetcher, "https://pan.test", {
      username: "alice",
      password: "password",
      otpCode: "123456",
    });
    expect(requests[0].url).toBe("https://pan.test/api/auth/login/hash");
    expect(JSON.parse(String(requests[0].init?.body))).toEqual({
      username: "alice",
      password: "0ee0be47182acad90a4307dd35cc06d901875e870b2637955a1188637ee56675",
      otp_code: "123456",
    });
    await getFileDetail(fetcher, "https://pan.test", "session-token", { path: "/movie.mp4" });
    expect(new Headers(requests[1].init?.headers).get("Authorization")).toBe("session-token");
  });

  it("签名临近到期时仍返回真实未来时间，不人为变成已经过期", () => {
    const now = 1_800_000_000_000;
    expect(extractUrlExpiresAt("https://cdn.test/a.mp4?Expires=1800000045", now)).toBe(
      now + 45_000
    );
    expect(extractUrlExpiresAt("https://pan.test/p/a.mp4?sign=hash%3A1800000120", now)).toBe(
      now + 120_000
    );
  });

  it("字幕回退会继续检查第二页，且字幕请求不会携带 API token", async () => {
    const pages: number[] = [];
    const { ctx } = createFakeContext(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/fs/get")) {
        const body = JSON.parse(String(init?.body));
        return jsonResponse({
          code: 200,
          data: { name: body.path.slice(1), raw_url: `https://cdn.test${body.path}` },
        });
      }
      if (url.endsWith("/api/fs/list") && init?.body) {
        const body = JSON.parse(String(init.body));
        if (body.per_page === 100) {
          pages.push(body.page);
          return jsonResponse({
            code: 200,
            data: {
              total: 101,
              content:
                body.page === 1
                  ? Array.from({ length: 100 }, (_, i) => ({ name: `${i}.pdf` }))
                  : [{ name: "movie.zh.vtt" }],
            },
          });
        }
      }
      if (url === "https://cdn.test/movie.zh.vtt") {
        expect(new Headers(init?.headers).has("Authorization")).toBe(false);
        return new Response("WEBVTT\n\ncue-1\n00:01.000 --> 00:03.000\n第一行\n第二行");
      }
      return serverFetch(input, init);
    });
    const store = new OpenListStore(ctx);
    await store.connect({
      serverUrl: "https://pan.test",
      authMode: "token",
      token: "secret-token",
    });
    const ref = createOpenListMediaRef(store.getSnapshot(), "/movie.mp4", "movie.mp4");
    const captions = await createOpenListVideoInstance(store, ctx.fetch).getCaptions?.(
      ref,
      ctx.signal
    );
    expect(pages).toEqual([1, 2]);
    expect(captions?.segments).toEqual([{ start: 1000, end: 3000, text: "第一行\n第二行" }]);
  });

  it("匹配语言或双语后缀时不会命中另一集的编号前缀", () => {
    expect(pickMatchingSubtitle("Film.mp4", ["Film.2.zh.srt", "Film_extra.en.srt"])).toBeNull();
    expect(pickMatchingSubtitle("Film.mp4", ["Film.chs.eng.srt", "Film.en.srt"])).toMatchObject({
      name: "Film.chs.eng.srt",
    });
    expect(pickMatchingSubtitle("Film.mp4", ["Film.chs&eng.srt"])).toMatchObject({
      name: "Film.chs&eng.srt",
    });
  });

  it("非法时间戳被跳过，不会污染合法 cue id 与多行字幕", () => {
    const content =
      "WEBVTT\n\nbad\n00:99.000 --> 02:00.000\n错误\n\nchapter-1\n00:01.250 --> 00:03.000\n第一行\n第二行\n\n00:0x10.000 --> 00:20.000\n错误";
    expect(parseSrtOrVtt(content)?.segments).toEqual([
      { start: 1250, end: 3000, text: "第一行\n第二行" },
    ]);
  });

  it("字幕按 UTF-16 BOM 与 GBK 字节解码，不把中文替换成乱码", async () => {
    const utf16 = new Uint8Array([0xff, 0xfe, 0x2d, 0x4e]);
    const gbk = new Uint8Array([0xd6, 0xd0]);
    expect(await fetchSubtitleText(async () => new Response(utf16), "https://cdn.test/a.srt")).toBe(
      "中"
    );
    expect(await fetchSubtitleText(async () => new Response(gbk), "https://cdn.test/b.srt")).toBe(
      "中"
    );
  });
});

it("远端偏好与认证状态到达不替换本机会话，重开继续使用本机连接", async () => {
  vi.useFakeTimers();
  try {
    const { ctx, storage, secrets } = createFakeContext(serverFetch);
    const store = new OpenListStore(ctx);
    await store.connect({
      serverUrl: "https://local.test",
      authMode: "token",
      token: "local-token",
    });
    storage.set("openlist.state", {
      serverUrl: "https://remote.test",
      authMode: "token",
      authExpired: true,
      prefs: { autoSubtitle: false },
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(store.getSnapshot()).toMatchObject({
      serverUrl: "https://local.test",
      token: "local-token",
      connStatus: "connected",
      prefs: { autoSubtitle: false },
    });
    expect(await new OpenListStore(ctx).ensureHydrated()).toMatchObject({
      serverUrl: "https://local.test",
      token: "local-token",
      connStatus: "connected",
    });
    const retained = new OpenListStore(ctx);
    secrets.set(
      "openlist.secrets",
      JSON.stringify({ ...JSON.parse(secrets.get("openlist.secrets")!), future: { keep: 7 } })
    );
    await retained.ensureHydrated();
    await retained.markAuthExpired();
    expect(JSON.parse(secrets.get("openlist.secrets")!).future).toEqual({ keep: 7 });
    storage.set("openlist.state", { future: { keep: true }, prefs: { future: "retained" } });
    await retained.updatePrefs({ autoSubtitle: true });
    expect(storage.get("openlist.state")).toMatchObject({
      future: { keep: true },
      prefs: { future: "retained" },
    });
    const original = secrets.get("openlist.secrets");
    vi.spyOn(ctx.secrets, "get").mockRejectedValueOnce(new Error("locked"));
    await expect(new OpenListStore(ctx).ensureHydrated()).rejects.toThrow("locked");
    expect(secrets.get("openlist.secrets")).toBe(original);
  } finally {
    vi.useRealTimers();
  }
});
