import type { PagesFunction } from "@cloudflare/workers-types";
import { fetchLinkPreviewMetadata } from "../utils/_linkPreview";

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

const json = (data: any, status = 200, extraHeaders: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  });

export const onRequestOptions: PagesFunction = async () =>
  new Response(null, { status: 204, headers: corsHeaders });

export const onRequestGet: PagesFunction = async ({ request, waitUntil }) => {
  try {
    const reqUrl = new URL(request.url);
    const target = reqUrl.searchParams.get("url")?.trim() || "";

    if (!target) {
      return json({ success: false, error: "Missing url query parameter" }, 400, {
        "Cache-Control": "no-store",
      });
    }

    // Try Cloudflare Edge Cache first (30-min cache per normalized URL)
    const edgeCache: Cache | undefined = (caches as any)?.default;
    const cacheKeyUrl = new URL(reqUrl.origin + "/api/link-preview");
    cacheKeyUrl.searchParams.set("url", target);
    const cacheKey = new Request(cacheKeyUrl.toString(), { method: "GET" });

    if (edgeCache) {
      try {
        const cachedResp = await edgeCache.match(cacheKey);
        if (cachedResp) {
          return cachedResp;
        }
      } catch {
        // Ignore edge cache read failures in local/preview environments
      }
    }

    const result = await fetchLinkPreviewMetadata(target);
    if (!result.ok || !result.data) {
      return json(
        { success: false, error: result.error || "Unable to preview link" },
        result.status || 400,
        { "Cache-Control": "no-store" }
      );
    }

    const response = json(
      {
        success: true,
        ...result.data,
        data: result.data,
      },
      200,
      {
        "Cache-Control": "public, max-age=1800, s-maxage=1800, stale-while-revalidate=3600",
      }
    );

    if (edgeCache) {
      const putPromise = edgeCache.put(cacheKey, response.clone()).catch(() => {});
      if (typeof waitUntil === "function") {
        waitUntil(putPromise);
      }
    }

    return response;
  } catch {
    return json({ success: false, error: "Failed to fetch link preview" }, 500, {
      "Cache-Control": "no-store",
    });
  }
};
