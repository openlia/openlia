import type { MouseEvent } from "react";
import { defaultUrlTransform } from "react-markdown";
import type { DocumentScope } from "../shared/api";
import {
  isOpenLiaUri,
  parseOpenLiaUri,
  resolveRelativePath,
  safeDecode,
} from "./openliaLinks";

interface MdastNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdastNode[];
  data?: {
    hProperties?: Record<string, unknown>;
    [key: string]: unknown;
  };
}

const BARE_OPENLIA_URI_RE =
  /\bopenlia:\/\/(?:workspace|skills?|agent)\/[^\s<>()[\]"'`]+/gi;

const TRAILING_PUNCTUATION_RE = /[.,;:!?]+$/;

const SKIP_AUTOLINK_ANCESTORS = new Set([
  "code",
  "definition",
  "html",
  "inlineCode",
  "link",
  "linkReference",
]);

export function transformMarkdownUrl(url: string): string {
  if (
    isOpenLiaUri(url) ||
    url.startsWith("/") ||
    url.startsWith("./") ||
    url.startsWith("../")
  ) {
    return url;
  }
  return defaultUrlTransform(url);
}

export function resolveWorkspaceImageSrc(
  src: string | undefined,
  currentFilePath: string | undefined,
  rawUrl?: ((path: string, scope?: DocumentScope) => string) | undefined,
  currentScope: DocumentScope = "workspace",
): string | undefined {
  if (!src) return undefined;
  if (
    src.startsWith("http://") ||
    src.startsWith("https://") ||
    src.startsWith("data:") ||
    src.startsWith("/api/")
  ) {
    return src;
  }
  let targetScope = currentScope;
  let cleanTarget: string;
  if (isOpenLiaUri(src)) {
    const parsed = parseOpenLiaUri(src);
    if (!parsed) return src;
    targetScope = parsed.scope;
    cleanTarget = parsed.path;
  } else if (src.startsWith("/files/")) {
    targetScope = "workspace";
    cleanTarget = safeDecode(
      src
        .replace(/^\/files\//, "")
        .split("#")[0]
        ?.split("?")[0] ?? "",
    );
  } else if (src.startsWith("/skills/")) {
    targetScope = "skills";
    cleanTarget = safeDecode(
      src
        .replace(/^\/skills\//, "")
        .split("#")[0]
        ?.split("?")[0] ?? "",
    );
  } else if (src.startsWith("/agent/")) {
    targetScope = "agent";
    cleanTarget = safeDecode(
      src
        .replace(/^\/agent\//, "")
        .split("#")[0]
        ?.split("?")[0] ?? "",
    );
  } else if (src.startsWith("./") || src.startsWith("../")) {
    cleanTarget = currentFilePath
      ? resolveRelativePath(src, currentFilePath)
      : safeDecode(src.replace(/^\.\//, "").split("#")[0]?.split("?")[0] ?? "");
  } else if (!src.startsWith("/")) {
    cleanTarget = currentFilePath
      ? resolveRelativePath(src, currentFilePath)
      : safeDecode(src.split("#")[0]?.split("?")[0] ?? "");
  } else {
    cleanTarget = safeDecode(
      src.replace(/^\/+/, "").split("#")[0]?.split("?")[0] ?? "",
    );
  }
  if (!cleanTarget) return src;
  return rawUrl
    ? rawUrl(cleanTarget, targetScope)
    : `/api/${targetScope}/raw?${new URLSearchParams({ path: cleanTarget })}`;
}

export function shouldInterceptInternalLinkClick(
  event: MouseEvent<HTMLAnchorElement>,
): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

export function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function extractNodeText(node: MdastNode): string {
  if (typeof node.value === "string") return node.value;
  if (!Array.isArray(node.children)) return "";
  return node.children.map(extractNodeText).join("");
}

function splitTextWithOpenLiaLinks(value: string): MdastNode[] | null {
  BARE_OPENLIA_URI_RE.lastIndex = 0;
  let match = BARE_OPENLIA_URI_RE.exec(value);
  if (!match) return null;

  const nodes: MdastNode[] = [];
  let cursor = 0;

  while (match) {
    const start = match.index;
    const rawMatch = match[0];
    const cleanUrl = rawMatch.replace(TRAILING_PUNCTUATION_RE, "");

    if (cleanUrl && parseOpenLiaUri(cleanUrl)) {
      if (start > cursor) {
        nodes.push({ type: "text", value: value.slice(cursor, start) });
      }
      nodes.push({
        children: [{ type: "text", value: cleanUrl }],
        type: "link",
        url: cleanUrl,
      });
      cursor = start + cleanUrl.length;
    }

    match = BARE_OPENLIA_URI_RE.exec(value);
  }

  if (nodes.length === 0) return null;
  if (cursor < value.length) {
    nodes.push({ type: "text", value: value.slice(cursor) });
  }
  return nodes;
}

function visitAutolinks(node: MdastNode): void {
  if (SKIP_AUTOLINK_ANCESTORS.has(node.type) || !Array.isArray(node.children)) {
    return;
  }

  for (let i = 0; i < node.children.length; i += 1) {
    const child = node.children[i];
    if (!child) continue;
    if (child.type === "text" && typeof child.value === "string") {
      const replacement = splitTextWithOpenLiaLinks(child.value);
      if (replacement) {
        node.children.splice(i, 1, ...replacement);
        i += replacement.length - 1;
      }
    } else {
      visitAutolinks(child);
    }
  }
}

export function remarkOpenLiaAutolinks() {
  return (tree: MdastNode) => {
    visitAutolinks(tree);
  };
}

export function remarkHeadingIds() {
  return (tree: MdastNode) => {
    const seen = new Map<string, number>();

    function visit(node: MdastNode): void {
      if (node.type === "heading") {
        const base = slugifyHeading(extractNodeText(node));
        if (base) {
          const count = seen.get(base) ?? 0;
          seen.set(base, count + 1);
          const id = count === 0 ? base : `${base}-${count}`;
          node.data = {
            ...node.data,
            hProperties: {
              ...node.data?.hProperties,
              id,
            },
          };
        }
      }
      if (Array.isArray(node.children)) {
        for (const child of node.children) {
          visit(child);
        }
      }
    }

    visit(tree);
  };
}
