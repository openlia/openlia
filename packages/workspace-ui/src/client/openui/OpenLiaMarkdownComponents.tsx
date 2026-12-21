import { useStateField } from "@openuidev/react-lang";
import {
  Callout,
  MarkDownRenderer,
  openuiLibrary,
  Steps,
  StepsItem,
  useTheme,
} from "@openuidev/react-ui";
import type { ComponentProps, CSSProperties } from "react";
import { useEffect, useMemo } from "react";
import remarkGfm from "remark-gfm";
import {
  remarkOpenLiaAutolinks,
  resolveWorkspaceImageSrc,
  shouldInterceptInternalLinkClick,
  transformMarkdownUrl,
} from "../markdownLinks";
import { resolveMarkdownLinkHref } from "../openliaLinks";
import { useOpenLiaOpenUI } from "./context";

const upstreamMarkDownRenderer = openuiLibrary.components.MarkDownRenderer;
if (!upstreamMarkDownRenderer) {
  throw new Error("The OpenUI MarkDownRenderer component is unavailable");
}

const upstreamTextContent = openuiLibrary.components.TextContent;
if (!upstreamTextContent) {
  throw new Error("The OpenUI TextContent component is unavailable");
}

const upstreamCallout = openuiLibrary.components.Callout;
if (!upstreamCallout) {
  throw new Error("The OpenUI Callout component is unavailable");
}

const upstreamSteps = openuiLibrary.components.Steps;
if (!upstreamSteps) {
  throw new Error("The OpenUI Steps component is unavailable");
}

type MarkdownAnchorProps = ComponentProps<"a"> & { node?: unknown };
type MarkdownImageProps = ComponentProps<"img"> & { node?: unknown };

const BODY_SIZE_VARS: Record<string, string> = {
  default: "--openui-text-body-default",
  large: "--openui-text-body-lg",
  "large-heavy": "--openui-text-body-lg-heavy",
  small: "--openui-text-body-sm",
  "small-heavy": "--openui-text-body-sm-heavy",
};

function OpenLiaMarkDownContent({
  className,
  textMarkdown,
  variant,
}: {
  className?: string | undefined;
  textMarkdown: string;
  variant?: "clear" | "card" | "sunk" | undefined;
}) {
  const {
    filePath,
    onNavigateLink,
    rawUrl,
    scope = "workspace",
  } = useOpenLiaOpenUI();

  const options = useMemo(
    () => ({
      components: {
        a: ({
          children,
          href,
          node: _node,
          onClick,
          ...props
        }: MarkdownAnchorProps) => {
          if (href?.startsWith("#")) {
            return (
              <a
                {...props}
                className="openui-markdown-renderer-link"
                href={href}
                onClick={onClick}
              >
                {children}
              </a>
            );
          }

          const internalHref = resolveMarkdownLinkHref(href, {
            currentFilePath: filePath,
            currentScope: scope,
          });

          if (internalHref && href) {
            return (
              <a
                {...props}
                className="openui-markdown-renderer-link"
                href={internalHref}
                onClick={
                  onNavigateLink
                    ? (event) => {
                        onClick?.(event);
                        if (!shouldInterceptInternalLinkClick(event)) return;
                        event.preventDefault();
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
              className="openui-markdown-renderer-link"
              href={href}
              onClick={onClick}
              rel="noopener noreferrer"
              target="_blank"
            >
              {children}
            </a>
          );
        },
        img: ({ alt, node: _node, src, ...props }: MarkdownImageProps) => {
          const resolvedSrc = resolveWorkspaceImageSrc(
            typeof src === "string" ? src : undefined,
            filePath,
            rawUrl,
            scope,
          );
          return <img {...props} alt={alt ?? ""} src={resolvedSrc} />;
        },
      },
      remarkPlugins: [
        [remarkGfm, { singleTilde: false }],
        remarkOpenLiaAutolinks,
      ] as NonNullable<
        ComponentProps<typeof MarkDownRenderer>["options"]
      >["remarkPlugins"],
      urlTransform: transformMarkdownUrl,
    }),
    [filePath, onNavigateLink, rawUrl, scope],
  );

  return (
    <MarkDownRenderer
      {...(className ? { className } : {})}
      {...(variant ? { variant } : {})}
      options={options}
      textMarkdown={textMarkdown}
    />
  );
}

type BaseMarkDownRendererArgs = Parameters<
  typeof upstreamMarkDownRenderer.component
>[0];
type BaseTextContentArgs = Parameters<typeof upstreamTextContent.component>[0];
type BaseCalloutArgs = Parameters<typeof upstreamCallout.component>[0];
type BaseStepsArgs = Parameters<typeof upstreamSteps.component>[0];

export const OpenLiaMarkDownRenderer = {
  ...upstreamMarkDownRenderer,
  component: ({ props }: BaseMarkDownRendererArgs) => (
    <OpenLiaMarkDownContent
      textMarkdown={props.textMarkdown}
      variant={props.variant}
    />
  ),
};

export const OpenLiaTextContent = {
  ...upstreamTextContent,
  component: ({ props }: BaseTextContentArgs) => {
    const { mode } = useTheme();
    const size = props.size ?? "default";
    const varName = BODY_SIZE_VARS[size] ?? BODY_SIZE_VARS.default;
    const style =
      size === "default"
        ? undefined
        : ({
            "--openui-text-body-default": `var(${varName})`,
            "--openui-text-body-default-letter-spacing": `var(${varName}-letter-spacing)`,
          } as CSSProperties);

    return (
      <div style={style}>
        <div className="openui-text-content">
          <OpenLiaMarkDownContent
            className={
              mode === "dark"
                ? "openui-text-content-markdown openui-text-content-markdown-dark-mode"
                : "openui-text-content-markdown"
            }
            textMarkdown={props.text == null ? "" : String(props.text)}
          />
        </div>
      </div>
    );
  },
};

export const OpenLiaCallout = {
  ...upstreamCallout,
  component: ({ props }: BaseCalloutArgs) => {
    const field = useStateField("visible", props.visible);
    const hasVisibleBinding = field.isReactive;
    const isVisible = hasVisibleBinding
      ? field.value === true || field.value === "true"
      : true;

    useEffect(() => {
      if (!hasVisibleBinding || !isVisible) return;
      const timer = setTimeout(() => {
        field.setValue(false);
      }, 3000);
      return () => clearTimeout(timer);
    }, [field, hasVisibleBinding, isVisible]);

    if (!isVisible) return null;

    const variantMap: Record<
      string,
      "info" | "warning" | "success" | "neutral"
    > = {
      error: "warning",
      info: "info",
      neutral: "neutral",
      success: "success",
      warning: "warning",
    };
    const resolvedVariant =
      variantMap[String(props.variant ?? "info")] ?? "info";

    return (
      <Callout
        description={
          <OpenLiaMarkDownContent textMarkdown={props.description} />
        }
        {...(hasVisibleBinding ? { duration: 3000 } : {})}
        title={props.title}
        variant={resolvedVariant}
      />
    );
  },
};

export const OpenLiaSteps = {
  ...upstreamSteps,
  component: ({ props, renderNode }: BaseStepsArgs) => {
    const items = (props.items ?? []) as Array<{
      props: { title: string; details: unknown };
    }>;
    const seen = new Map<string, number>();
    return (
      <Steps>
        {items.map((item, index) => {
          const title = item.props.title;
          const occurrence = (seen.get(title) ?? 0) + 1;
          seen.set(title, occurrence);
          const details = item.props.details;
          const detailsContent =
            typeof details === "string" ? (
              <OpenLiaMarkDownContent textMarkdown={details} />
            ) : (
              renderNode(details)
            );
          return (
            <StepsItem
              details={detailsContent}
              key={`${title}:${occurrence}`}
              number={index + 1}
              title={title}
            />
          );
        })}
      </Steps>
    );
  },
};
