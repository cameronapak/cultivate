import axios from "axios";
import { defaultTreeAdapter, parse } from "parse5";
import { globalHttpAgent, globalHttpsAgent } from "request-filtering-agent";
import type { MiddlewareConfigFn } from "wasp/server";
import type { GetUrlMetadata } from "wasp/server/api";

export const urlMetadataNamespaceMiddlewareFn: MiddlewareConfigFn = (config) =>
  config;

function assetUrl(value: string | undefined, base: string) {
  if (!value) return "";
  const asset = URL.parse(value, base);
  return asset && ["http:", "https:"].includes(asset.protocol)
    ? asset.href
    : "";
}

export const getUrlMetadata: GetUrlMetadata = async (req, res) => {
  const url = typeof req.query.url === "string" ? req.query.url : "";
  const fallback = {
    title: url,
    description: "",
    image: "",
    favicon: "",
    siteName: "",
    url,
  };
  try {
    const target = new URL(url);
    if (
      !["http:", "https:"].includes(target.protocol) ||
      target.username ||
      target.password
    ) {
      res.json(fallback);
      return;
    }

    const response = await axios.get<string>(target.href, {
      // Check the destination at connection time, including every redirect hop.
      proxy: false,
      httpAgent: globalHttpAgent,
      httpsAgent: globalHttpsAgent,
      maxRedirects: 10,
      signal: AbortSignal.timeout(10_000),
      maxContentLength: 2 * 1024 * 1024,
      responseType: "text",
    });
    const mime = String(response.headers["content-type"] ?? "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (mime !== "text/html" && mime !== "application/xhtml+xml") {
      res.json(fallback);
      return;
    }

    const { isElementNode, isTextNode } = defaultTreeAdapter;
    const html = parse(response.data).childNodes.find(isElementNode);
    const head = html?.childNodes
      .filter(isElementNode)
      .find((node) => node.tagName === "head");
    const meta = new Map<string, string>();
    let title = "";
    let favicon = "";
    for (const node of head?.childNodes ?? []) {
      if (!isElementNode(node)) continue;
      if (node.tagName === "title") {
        title ||= node.childNodes
          .filter(isTextNode)
          .map((text) => text.value)
          .join("")
          .trim();
      }
      if (node.tagName !== "meta" && node.tagName !== "link") continue;
      const attrs = Object.fromEntries(
        node.attrs.map(({ name, value }) => [name, value]),
      );
      if (node.tagName === "meta") {
        const key = (
          attrs.name ||
          attrs.property ||
          attrs.itemprop
        )?.toLowerCase();
        const content = attrs.content?.trim();
        if (key && content && !meta.has(key)) meta.set(key, content);
      } else if (
        /(?:^|\s)(?:icon|apple-touch-icon|mask-icon)(?:\s|$)/i.test(attrs.rel)
      ) {
        favicon ||= attrs.href;
      }
    }
    const finalUrl = response.request.res.responseUrl || url;
    res.json({
      title: title || meta.get("og:title") || "",
      description: (
        meta.get("description") ||
        meta.get("og:description") ||
        ""
      ).slice(0, 750),
      image: assetUrl(meta.get("image") || meta.get("og:image"), finalUrl),
      favicon: assetUrl(favicon, finalUrl),
      siteName: meta.get("og:site_name") || "",
      url: finalUrl,
    });
  } catch {
    res.json(fallback);
  }
};
