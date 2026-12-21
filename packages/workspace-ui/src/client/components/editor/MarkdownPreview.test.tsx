import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MarkdownPreview } from "./MarkdownPreview";

describe("MarkdownPreview openlia:// link rendering", () => {
  it("rewrites openlia:// links to web routes and supports modifier clicks", () => {
    const onNavigateLink = vi.fn();
    const markdown = [
      "[Workspace](openlia://workspace/goals/roadmap.md)",
      "[Skill](openlia://skills/weather/SKILL.md)",
      "[Singular Skill](openlia://skill/weather/SKILL.md)",
      "[Agent](openlia://agent/SOUL.md)",
      "[Uppercase](OPENLIA://workspace/notes/start.md#milestones)",
      "[Encoded](openlia://workspace/calendar/2026-09-30%20sync.md)",
      "<openlia://agent/memories/USER.md>",
    ].join("\n\n");

    render(
      <MarkdownPreview
        content={markdown}
        currentFilePath="notes/index.md"
        onNavigateLink={onNavigateLink}
      />,
    );

    const wsLink = screen.getByRole("link", { name: "Workspace" });
    expect(wsLink).toHaveAttribute("href", "/files/goals/roadmap.md");
    expect(wsLink).not.toHaveAttribute("target");

    const skillLink = screen.getByRole("link", { name: "Skill" });
    expect(skillLink).toHaveAttribute("href", "/skills/weather/SKILL.md");

    const singularLink = screen.getByRole("link", { name: "Singular Skill" });
    expect(singularLink).toHaveAttribute("href", "/skills/weather/SKILL.md");

    const agentLink = screen.getByRole("link", { name: "Agent" });
    expect(agentLink).toHaveAttribute("href", "/agent/SOUL.md");

    const uppercaseLink = screen.getByRole("link", { name: "Uppercase" });
    expect(uppercaseLink).toHaveAttribute(
      "href",
      "/files/notes/start.md#milestones",
    );

    const encodedLink = screen.getByRole("link", { name: "Encoded" });
    expect(encodedLink).toHaveAttribute(
      "href",
      "/files/calendar/2026-09-30%20sync.md",
    );

    const angleAutolink = screen.getByRole("link", {
      name: "openlia://agent/memories/USER.md",
    });
    expect(angleAutolink).toHaveAttribute("href", "/agent/memories/USER.md");

    // Left-click navigates in-app
    fireEvent.click(agentLink);
    expect(onNavigateLink).toHaveBeenCalledTimes(1);
    expect(onNavigateLink).toHaveBeenCalledWith("openlia://agent/SOUL.md");

    // Cmd/Ctrl-click does NOT hijack browser open-in-new-tab
    fireEvent.click(wsLink, { metaKey: true });
    fireEvent.click(wsLink, { ctrlKey: true });
    expect(onNavigateLink).toHaveBeenCalledTimes(1);
  });

  it("autolinks bare openlia:// URIs in prose without touching code spans or fences", () => {
    const onNavigateLink = vi.fn();
    const markdown = [
      "See openlia://workspace/tasks.md, openlia://skills/weather/SKILL.md; and openlia://agent/SOUL.md.",
      "",
      "Inline code: `openlia://workspace/ignored.md`.",
      "",
      "```",
      "openlia://workspace/fenced.md",
      "```",
    ].join("\n");

    render(
      <MarkdownPreview
        content={markdown}
        currentFilePath="notes/index.md"
        onNavigateLink={onNavigateLink}
      />,
    );

    const tasksLink = screen.getByRole("link", {
      name: "openlia://workspace/tasks.md",
    });
    expect(tasksLink).toHaveAttribute("href", "/files/tasks.md");

    const skillLink = screen.getByRole("link", {
      name: "openlia://skills/weather/SKILL.md",
    });
    expect(skillLink).toHaveAttribute("href", "/skills/weather/SKILL.md");

    const agentLink = screen.getByRole("link", {
      name: "openlia://agent/SOUL.md",
    });
    expect(agentLink).toHaveAttribute("href", "/agent/SOUL.md");

    expect(
      screen.queryByRole("link", { name: "openlia://workspace/ignored.md" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "openlia://workspace/fenced.md" }),
    ).not.toBeInTheDocument();

    fireEvent.click(tasksLink);
    expect(onNavigateLink).toHaveBeenCalledWith("openlia://workspace/tasks.md");
  });

  it("generates heading ids and keeps local #anchor links in the same tab", () => {
    const markdown = [
      "# Project Plan",
      "",
      "Jump to [Milestones](#milestones).",
      "",
      "## Milestones",
      "",
      "## Milestones",
    ].join("\n");

    render(<MarkdownPreview content={markdown} />);

    const headings = screen.getAllByRole("heading", { name: "Milestones" });
    expect(headings[0]).toHaveAttribute("id", "milestones");
    expect(headings[1]).toHaveAttribute("id", "milestones-1");

    const anchor = screen.getByRole("link", { name: "Milestones" });
    expect(anchor).toHaveAttribute("href", "#milestones");
    expect(anchor).not.toHaveAttribute("target");
  });

  it("resolves embedded images across workspace, skills, and agent scopes", () => {
    const rawUrl = (path: string, scope = "workspace") =>
      `/api/${scope}/raw?path=${encodeURIComponent(path)}`;
    const markdown = [
      "![WS](openlia://workspace/img.png)",
      "![Skill](openlia://skills/weather/chart.png)",
      "![Agent](openlia://agent/avatar.png)",
    ].join("\n\n");

    render(
      <MarkdownPreview
        content={markdown}
        currentFilePath="notes/index.md"
        rawUrl={rawUrl}
      />,
    );

    expect(screen.getByAltText("WS")).toHaveAttribute(
      "src",
      "/api/workspace/raw?path=img.png",
    );
    expect(screen.getByAltText("Skill")).toHaveAttribute(
      "src",
      "/api/skills/raw?path=weather%2Fchart.png",
    );
    expect(screen.getByAltText("Agent")).toHaveAttribute(
      "src",
      "/api/agent/raw?path=avatar.png",
    );
  });

  it("renders clickable openlia:// links inside OpenUI MarkDownRenderer, TextContent, Callout, Steps, and Table", () => {
    const onNavigateLink = vi.fn();
    const markdown = [
      "```openui",
      'md = MarkDownRenderer("See [Roadmap](openlia://workspace/goals/roadmap.md) and openlia://agent/SOUL.md")',
      'txt = TextContent("Check [Weather](openlia://skills/weather/SKILL.md)")',
      'callout = Callout("info", "Heads up", "Read [Memory](openlia://agent/memories/MEMORY.md)")',
      'steps = Steps([StepsItem("Step 1", "Open [Plan](openlia://workspace/plan.md)")])',
      'tbl = Table([Col("Doc", ["openlia://workspace/tasks.md"])])',
      "root = Stack([md, txt, callout, steps, tbl])",
      "```",
    ].join("\n");

    render(
      <MarkdownPreview
        content={markdown}
        currentFilePath="notes/index.md"
        onNavigateLink={onNavigateLink}
      />,
    );

    const roadmap = screen.getByRole("link", { name: "Roadmap" });
    expect(roadmap).toHaveAttribute("href", "/files/goals/roadmap.md");
    fireEvent.click(roadmap);
    expect(onNavigateLink).toHaveBeenCalledWith(
      "openlia://workspace/goals/roadmap.md",
    );

    const bareSoul = screen.getByRole("link", {
      name: "openlia://agent/SOUL.md",
    });
    expect(bareSoul).toHaveAttribute("href", "/agent/SOUL.md");

    const weather = screen.getByRole("link", { name: "Weather" });
    expect(weather).toHaveAttribute("href", "/skills/weather/SKILL.md");
    fireEvent.click(weather);
    expect(onNavigateLink).toHaveBeenCalledWith(
      "openlia://skills/weather/SKILL.md",
    );

    const memory = screen.getByRole("link", { name: "Memory" });
    expect(memory).toHaveAttribute("href", "/agent/memories/MEMORY.md");

    const plan = screen.getByRole("link", { name: "Plan" });
    expect(plan).toHaveAttribute("href", "/files/plan.md");

    const tableLink = screen.getByRole("link", { name: "tasks.md" });
    expect(tableLink).toHaveAttribute("href", "/files/tasks.md");
    fireEvent.click(tableLink);
    expect(onNavigateLink).toHaveBeenCalledWith("openlia://workspace/tasks.md");
  });
});
