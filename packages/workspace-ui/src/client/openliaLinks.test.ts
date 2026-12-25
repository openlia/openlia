import { describe, expect, it } from "vitest";
import type { WorkspaceTreeEntry } from "../shared/api";
import { resolveWorkspaceImageSrc } from "./components/editor/MarkdownPreview";
import {
  buildCanonicalDocumentUri,
  buildDocumentLink,
  parseOpenLiaUri,
  resolveLinkTarget,
  resolveMarkdownLinkHref,
} from "./openliaLinks";

const workspaceTree: WorkspaceTreeEntry[] = [
  { editable: true, kind: "file", path: "weather/SKILL.md" },
  { editable: true, kind: "file", path: "notes/start.md" },
];

const skillsTree: WorkspaceTreeEntry[] = [
  {
    editable: true,
    kind: "file",
    path: "weather/SKILL.md",
    scope: "skills",
  },
  {
    editable: true,
    kind: "file",
    path: "weather/helpers.md",
    scope: "skills",
  },
];

const agentTree: WorkspaceTreeEntry[] = [
  {
    editable: true,
    kind: "file",
    path: "SOUL.md",
    scope: "agent",
  },
  {
    editable: true,
    kind: "file",
    path: "memories/USER.md",
    scope: "agent",
  },
];

describe("scoped workspace links", () => {
  it("resolves explicit skill and workspace URIs against their own trees", () => {
    expect(
      resolveLinkTarget("openlia://skills/weather/SKILL.md", {
        skillsTree,
        tree: workspaceTree,
      }),
    ).toMatchObject({
      exists: true,
      kind: "skills",
      path: "weather/SKILL.md",
      scope: "skills",
    });

    expect(
      resolveLinkTarget("openlia://workspace/weather/SKILL.md", {
        skillsTree,
        tree: workspaceTree,
      }),
    ).toMatchObject({
      exists: true,
      kind: "workspace",
      path: "weather/SKILL.md",
      scope: "workspace",
    });
  });

  it("keeps relative links in the current skills scope", () => {
    expect(
      resolveLinkTarget("./helpers.md", {
        currentFilePath: "weather/SKILL.md",
        currentScope: "skills",
        skillsTree,
        tree: workspaceTree,
      }),
    ).toMatchObject({
      exists: true,
      kind: "skills",
      path: "weather/helpers.md",
      scope: "skills",
    });
  });

  it("builds skill web and canonical links", () => {
    expect(
      buildDocumentLink(
        "weather/SKILL.md",
        "skills",
        "https://workspace.example.test/",
      ),
    ).toBe("https://workspace.example.test/skills/weather/SKILL.md");
    expect(buildCanonicalDocumentUri("weather/SKILL.md", "skills")).toBe(
      "openlia://skills/weather/SKILL.md",
    );
  });

  it("builds folder web links and canonical URIs across scopes with normalization", () => {
    expect(
      buildDocumentLink(
        "/family menu/recipes/",
        "workspace",
        "https://workspace.example.test/",
      ),
    ).toBe("https://workspace.example.test/files/family%20menu/recipes");
    expect(
      buildCanonicalDocumentUri("/family menu/recipes/", "workspace"),
    ).toBe("openlia://workspace/family%20menu/recipes");

    expect(
      buildDocumentLink("weather/", "skills", "https://workspace.example.test"),
    ).toBe("https://workspace.example.test/skills/weather");
    expect(buildCanonicalDocumentUri("weather/", "skills")).toBe(
      "openlia://skills/weather",
    );

    expect(
      buildDocumentLink("memories", "agent", "https://workspace.example.test"),
    ).toBe("https://workspace.example.test/agent/memories");
    expect(buildCanonicalDocumentUri("memories", "agent")).toBe(
      "openlia://agent/memories",
    );
  });

  it("loads embedded images from the URI's scope, not the current document scope", () => {
    const rawUrl = (path: string, scope = "workspace") =>
      `/api/${scope}/raw?${new URLSearchParams({ path })}`;

    expect(
      resolveWorkspaceImageSrc(
        "openlia://skills/weather/chart.png",
        "notes/readme.md",
        rawUrl,
        "workspace",
      ),
    ).toBe("/api/skills/raw?path=weather%2Fchart.png");

    expect(
      resolveWorkspaceImageSrc(
        "../shared/image.png",
        "weather/SKILL.md",
        rawUrl,
        "skills",
      ),
    ).toBe("/api/skills/raw?path=shared%2Fimage.png");

    expect(
      resolveWorkspaceImageSrc(
        "openlia://agent/avatar.png",
        "notes/readme.md",
        rawUrl,
        "workspace",
      ),
    ).toBe("/api/agent/raw?path=avatar.png");

    expect(
      resolveWorkspaceImageSrc(
        "OPENLIA://skills/weather/my%20chart.png",
        "notes/readme.md",
        rawUrl,
        "workspace",
      ),
    ).toBe("/api/skills/raw?path=weather%2Fmy+chart.png");

    expect(
      resolveWorkspaceImageSrc(
        "/agent/assets/logo.png",
        "notes/readme.md",
        rawUrl,
        "workspace",
      ),
    ).toBe("/api/agent/raw?path=assets%2Flogo.png");
  });

  it("resolves agent URIs, case-insensitive schemes, and fragment links", () => {
    expect(
      resolveLinkTarget("openlia://agent/SOUL.md", {
        agentTree,
        skillsTree,
        tree: workspaceTree,
      }),
    ).toMatchObject({
      exists: true,
      kind: "agent",
      path: "SOUL.md",
      scope: "agent",
    });

    expect(
      resolveLinkTarget("OPENLIA://workspace/notes/start.md#milestones", {
        agentTree,
        skillsTree,
        tree: workspaceTree,
      }),
    ).toMatchObject({
      exists: true,
      kind: "workspace",
      path: "notes/start.md",
      scope: "workspace",
    });

    expect(parseOpenLiaUri("OPENLIA://skill/weather/SKILL.md#usage")).toEqual({
      hash: "#usage",
      path: "weather/SKILL.md",
      scope: "skills",
      search: "",
    });
  });

  it("rewrites internal markdown hrefs to browser-navigable routes", () => {
    expect(
      resolveMarkdownLinkHref(
        "openlia://workspace/calendar/2026-09-30%20sync.md#agenda",
      ),
    ).toBe("/files/calendar/2026-09-30%20sync.md#agenda");

    expect(resolveMarkdownLinkHref("openlia://skills/weather/SKILL.md")).toBe(
      "/skills/weather/SKILL.md",
    );

    expect(resolveMarkdownLinkHref("openlia://skill/weather/SKILL.md")).toBe(
      "/skills/weather/SKILL.md",
    );

    expect(resolveMarkdownLinkHref("openlia://agent/SOUL.md")).toBe(
      "/agent/SOUL.md",
    );

    expect(
      resolveMarkdownLinkHref("./helpers.md#section", {
        currentFilePath: "weather/SKILL.md",
        currentScope: "skills",
      }),
    ).toBe("/skills/weather/helpers.md#section");

    expect(resolveMarkdownLinkHref("/agent/memories/USER.md")).toBe(
      "/agent/memories/USER.md",
    );

    expect(resolveMarkdownLinkHref("https://example.com/docs")).toBeNull();
    expect(resolveMarkdownLinkHref("#local-heading")).toBeNull();
  });
});
