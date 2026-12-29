// functions/api/comments/upload-image.ts
import type { PagesFunction } from "@cloudflare/workers-types";
import {
  uploadCommentImageBytesToR2,
  uploadCommentImageFileToR2,
} from "../../utils/_commentImage";

type Env = { R2?: R2Bucket };

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-user-id",
};

const json = (data: any, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      ...cors,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });

export const onRequestOptions: PagesFunction = async () =>
  new Response(null, { status: 204, headers: cors });

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  try {
    if (!env.R2) {
      return json({ success: false, error: "R2 binding missing (env.R2)" }, 500);
    }

    const ct = (request.headers.get("content-type") || "").toLowerCase();

    if (ct.includes("multipart/form-data")) {
      const form = await request.formData();
      const fileCandidate = form.get("image") ?? form.get("file") ?? form.get("photo");

      if (!(fileCandidate instanceof File)) {
        return json(
          { success: false, error: "Image file is required (field name: image or file)" },
          400
        );
      }

      const uploaded = await uploadCommentImageFileToR2(env, fileCandidate);
      if (!uploaded.ok || !uploaded.url) {
        return json(
          { success: false, error: uploaded.error || "Failed to upload image" },
          uploaded.status || 400
        );
      }

      return json(
        {
          success: true,
          image_url: uploaded.url,
          url: uploaded.url,
          key: uploaded.key,
          mime_type: uploaded.mime_type,
          size_bytes: uploaded.size_bytes,
        },
        201
      );
    }

    // Optional JSON base64 fallback for native clients
    const body: any = await request.json().catch(() => ({}));
    const rawBase64 = String(body.dataBase64 || body.image_base64 || "").trim();
    if (!rawBase64) {
      return json(
        { success: false, error: "Multipart image file or dataBase64 is required" },
        400
      );
    }

    const base64 = rawBase64.includes("base64,")
      ? rawBase64.split("base64,")[1]
      : rawBase64;

    // Quick pre-decode size guard (~10MB decoded -> ~13.7MB base64)
    if (base64.length > 14_500_000) {
      return json({ success: false, error: "Image must be 10MB or smaller" }, 413);
    }

    let bin: string;
    try {
      bin = atob(base64);
    } catch {
      return json({ success: false, error: "Invalid base64 image data" }, 400);
    }

    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }

    const uploaded = await uploadCommentImageBytesToR2(env, bytes);
    if (!uploaded.ok || !uploaded.url) {
      return json(
        { success: false, error: uploaded.error || "Failed to upload image" },
        uploaded.status || 400
      );
    }

    return json(
      {
        success: true,
        image_url: uploaded.url,
        url: uploaded.url,
        key: uploaded.key,
        mime_type: uploaded.mime_type,
        size_bytes: uploaded.size_bytes,
      },
      201
    );
  } catch (err: any) {
    return json(
      { success: false, error: err?.message || "Failed to upload comment image" },
      500
    );
  }
};
