import { Renderer } from "@openuidev/react-lang";
import { ThemeProvider } from "@openuidev/react-ui";
import "@openuidev/react-ui/index.css";
import type { ComponentProps, JSX } from "react";
import { isValidElement, useMemo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { DocumentScope } from "../../../shared/api";
import { openUIErrors } from "../../../shared/openui";
import { httpWorkspaceApi, type WorkspaceApi } from "../../api";
import { FrontmatterBlock } from "../../FrontmatterBlock";
import { parseMarkdownFrontmatter } from "../../frontmatter";
import { extractOriginalMessage } from "../../markdown";
import {
  remarkHeadingIds,
  remarkOpenLiaAutolinks,
  resolveWorkspaceImageSrc,
  shouldInterceptInternalLinkClick,
  transformMarkdownUrl,
} from "../../markdownLinks";
import { resolveMarkdownLinkHref } from "../../openliaLinks";
import { CHART_THEME } from "../../openui/charts/palette";
import { OpenLiaOpenUIProvider } from "../../openui/context";
import { normalizeOpenUIProgram, openliaLibrary } from "../../openui/library";
import { OpenUIDiagnostics } from "../../openui/OpenUIDiagnostics";
import { OpenUIErrorBoundary } from "../../openui/OpenUIErrorBoundary";

export { resolveWorkspaceImageSrc, transformMarkdownUrl };

function InlineOpenUIBlock({
  api = httpWorkspaceApi,
  code,
  currentFilePath,
  onNavigateLink,
  rawUrl,
  scope = "workspace",
}: {
  api?: WorkspaceApi | undefined;
  code: string;
  currentFilePath?: string | undefined;
  onNavigateLink?: ((href: string) => void) | undefined;
  rawUrl?: ((path: string, scope?: DocumentScope) => string) | undefined;
  scope?: DocumentScope | undefined;
}) {
  const errors = useMemo(() => openUIErrors(code), [code]);
  const normalizedCode = useMemo(
    () => (errors.length ? "" : normalizeOpenUIProgram(code)),
    [code, errors.length],
  );
  const contextValue = useMemo(
    () => ({
      api,
      filePath: currentFilePath,
      onNavigateLink,
      rawUrl,
      scope,
    }),
    [api, currentFilePath, onNavigateLink, rawUrl, scope],
  );

  if (errors.length > 0) {
    return (
      <div className="my-4 overflow-hidden rounded-xl border border-warning/30 bg-base-200/40">
        <OpenUIDiagnostics content={code} variant="errors-only" />
        <pre className="m-0 overflow-x-auto p-3 text-xs">
          <code>{code}</code>
        </pre>
      </div>
    );
  }

  return (
    <section
      aria-label="Inline OpenUI view"
      className="workspace-openui-surface my-4 min-w-0"
    >
      <ThemeProvider
        mode="dark"
        lightTheme={CHART_THEME}
        darkTheme={CHART_THEME}
      >
        <OpenLiaOpenUIProvider value={contextValue}>
          <OpenUIErrorBoundary source={code} uiPath={currentFilePath}>
            <Renderer
              library={openliaLibrary}
              response={normalizedCode}
              isStreaming={false}
              onAction={(event) => {
                if (
                  event.type === "open_url" &&
                  typeof event.params?.url === "string"
                ) {
                  const url = event.params.url;
                  if (
                    /^(?:openlia:\/\/(?:workspace|skills?|agent)\/|\/files\/|\/skills?\/|\/agent\/|\.\.?\/)/i.test(
                      url,
                    )
                  )
                    onNavigateLink?.(url);
                }
              }}
            />
          </OpenUIErrorBoundary>
        </OpenLiaOpenUIProvider>
      </ThemeProvider>
    </section>
  );
}

export function MarkdownPreview({
  api = httpWorkspaceApi,
  content,
  currentFilePath,
  onNavigateLink,
  rawUrl,
  scope = "workspace",
}: {
  api?: WorkspaceApi | undefined;
  content: string;
  currentFilePath?: string | undefined;
  onNavigateLink?: ((href: string) => void) | undefined;
  rawUrl?: ((path: string, scope?: DocumentScope) => string) | undefined;
  scope?: DocumentScope | undefined;
}) {
  const {
    frontmatter,
    rawYaml,
    body: markdownBody,
  } = useMemo(() => parseMarkdownFrontmatter(content), [content]);
  const { body, originalMessage } = useMemo(
    () => extractOriginalMessage(markdownBody),
    [markdownBody],
  );

  const customComponents = useMemo(() => {
    type MarkdownProps<T extends keyof JSX.IntrinsicElements> =
      ComponentProps<T> & { node?: unknown };

    return {
      pre: ({ children, node: _node, ...props }: MarkdownProps<"pre">) => {
        if (
          isValidElement<{ className?: string }>(children) &&
          typeof children.props?.className === "string" &&
          /^language-openui(?:-lang)?$/i.test(children.props.className)
        ) {
          return <>{children}</>;
        }
        return <pre {...props}>{children}</pre>;
      },
      code: ({
        className,
        children,
        node: _node,
        ...props
      }: MarkdownProps<"code">) => {
        if (
          typeof className === "string" &&
          /^language-openui(?:-lang)?$/i.test(className)
        ) {
          const rawCode = String(children ?? "").replace(/\n$/, "");
          return (
            <InlineOpenUIBlock
              api={api}
              code={rawCode}
              currentFilePath={currentFilePath}
              onNavigateLink={onNavigateLink}
              rawUrl={rawUrl}
              scope={scope}
            />
          );
        }
        return (
          <code className={className} {...props}>
            {children}
          </code>
        );
      },
      a: ({
        children,
        href,
        node: _node,
        onClick,
        ...props
      }: MarkdownProps<"a">) => {
        if (href?.startsWith("#")) {
          return (
            <a {...props} href={href} onClick={onClick}>
              {children}
            </a>
          );
        }

        const internalHref = resolveMarkdownLinkHref(href, {
          currentFilePath,
          currentScope: scope,
        });

        if (internalHref && href) {
          return (
            <a
              {...props}
              href={internalHref}
              onClick={
                onNavigateLink
                  ? (e) => {
                      onClick?.(e);
                      if (!shouldInterceptInternalLinkClick(e)) return;
                      e.preventDefault();
                      onNavigateLink(href);
                    }
                  : onClick
              }
              title={props.title || "Open in Workspace UI"}
            >
              {children}
            </a>
          );
        }

        return (
          <a
            {...props}
            href={href}
            onClick={onClick}
            rel="noreferrer noopener"
            target="_blank"
          >
            {children}
          </a>
        );
      },
      img: ({ src, alt, node: _node, ...props }: MarkdownProps<"img">) => {
        const resolvedSrc = resolveWorkspaceImageSrc(
          typeof src === "string" ? src : undefined,
          currentFilePath,
          rawUrl,
          scope,
        );
        return <img {...props} alt={alt ?? ""} src={resolvedSrc} />;
      },
      input: ({ checked, node: _node, ...props }: MarkdownProps<"input">) => (
        <input {...props} checked={checked} disabled type="checkbox" />
      ),
    };
  }, [api, currentFilePath, onNavigateLink, rawUrl, scope]);

  if (!content)
    return (
      <div className="grid h-full min-h-[22rem] place-items-center p-6 text-center text-sm italic text-base-content/50">
        Preview appears here when you select a document.
      </div>
    );

  return (
    <article aria-label="Markdown preview" className="workspace-markdown">
      {frontmatter && rawYaml && (
        <FrontmatterBlock data={frontmatter} rawYaml={rawYaml} />
      )}
      {body && (
        <ReactMarkdown
          components={customComponents}
          remarkPlugins={[remarkGfm, remarkOpenLiaAutolinks, remarkHeadingIds]}
          urlTransform={transformMarkdownUrl}
        >
          {body}
        </ReactMarkdown>
      )}
      {originalMessage !== null && (
        <section
          aria-label="Original message"
          className="workspace-original-message"
        >
          <h2 className="workspace-original-message-heading">
            Original message
          </h2>
          <div className="workspace-original-message-content">
            <ReactMarkdown
              components={customComponents}
              remarkPlugins={[
                remarkGfm,
                remarkOpenLiaAutolinks,
                remarkHeadingIds,
              ]}
              urlTransform={transformMarkdownUrl}
            >
              {originalMessage}
            </ReactMarkdown>
          </div>
        </section>
      )}
    </article>
  );
}
