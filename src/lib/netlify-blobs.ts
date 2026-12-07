import "server-only";

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { getStore } from "@netlify/blobs";

const CMS_STORE_NAME = "articut-cms";
const CMS_CONTENT_KEY = "cms/content.json";
const CMS_MEDIA_PREFIX = "cms-media";
const DASHBOARD_CREDENTIALS_KEY = "dashboard/credentials.json";

function cmsStore() {
  const siteID = process.env.NETLIFY_SITE_ID;
  const token = process.env.NETLIFY_AUTH_TOKEN;
  const hasNetlifyRuntimeContext = process.env.NETLIFY === "true" || process.env.NODE_ENV === "production";
  const options = { name: CMS_STORE_NAME, consistency: "strong" } as const;

  try {
    if (hasNetlifyRuntimeContext) {
      // Explicit credentials override the context supplied by Netlify Functions.
      try {
        return getStore(options);
      } catch (error) {
        if (!(error instanceof Error) || error.name !== "MissingBlobsEnvironmentError" || !siteID || !token) {
          throw error;
        }
      }
    }

    return siteID && token ? getStore({ ...options, siteID, token }) : null;
  } catch (error) {
    console.error("Netlify Blobs store initialization failed", error);
    // Allow production builds to use the checked-in CMS fallback when Blob
    // credentials are unavailable or invalid.
    return null;
  }
}

export function cmsMediaUrl(key: string) {
  return `/api/cms-media/${key.split("/").map(encodeURIComponent).join("/")}`;
}

function contentHash(data: ArrayBuffer) {
  return createHash("sha256").update(Buffer.from(data)).digest("hex");
}

export async function readCmsContentBlob() {
  const store = cmsStore();
  if (!store) return null;

  try {
    return await store.get(CMS_CONTENT_KEY, { type: "text" });
  } catch {
    // Keep local development usable when the Blob API is unavailable.
    return null;
  }
}

export async function readDashboardCredentials() {
  const store = cmsStore();
  if (!store) return null;

  try {
    const value = await store.get(DASHBOARD_CREDENTIALS_KEY, { type: "json" });
    return value as {
      username?: unknown;
      salt?: unknown;
      passwordHash?: unknown;
    } | null;
  } catch {
    return null;
  }
}

export async function writeDashboardCredentials(credentials: {
  username: string;
  salt: string;
  passwordHash: string;
}) {
  const store = cmsStore();
  if (!store) return false;

  try {
    await store.setJSON(DASHBOARD_CREDENTIALS_KEY, credentials);
    return true;
  } catch (error) {
    console.error("Netlify Blobs CMS content write failed", error);
    return false;
  }
}

export async function writeCmsContentBlob(content: unknown) {
  const store = cmsStore();
  if (!store) return false;

  try {
    await store.setJSON(CMS_CONTENT_KEY, content);
    return true;
  } catch {
    return false;
  }
}

export async function uploadCmsMedia(file: File, baseName: string) {
  const store = cmsStore();
  if (!store) return null;

  const extension = file.name.includes(".") ? file.name.slice(file.name.lastIndexOf(".")).toLowerCase() : ".bin";
  const data = await file.arrayBuffer();
  const hash = contentHash(data);
  const key = `${CMS_MEDIA_PREFIX}/${Date.now()}-${hash.slice(0, 16)}-${baseName || "file"}${extension}`;
  const contentType = file.type || "application/octet-stream";

  try {
    await store.set(key, data, { metadata: { contentType, sha256: hash } });

    const saved = await store.get(key, { type: "arrayBuffer" });
    if (contentHash(saved) !== hash) {
      throw new Error(`Uploaded media verification failed for ${key}`);
    }
  } catch (error) {
    console.error("Netlify Blobs media upload failed", error);
    throw error;
  }
  return { key, contentType };
}

export async function readCmsMedia(key: string) {
  const prefix = `${CMS_MEDIA_PREFIX}/`;
  if (!key.startsWith(prefix)) return null;

  let blobError: unknown;
  try {
    const media = await cmsStore()?.getWithMetadata(key, { type: "arrayBuffer" });
    if (media) return media;
  } catch (error) {
    blobError = error;
    console.error("Netlify Blobs media read failed", { key, error });
  }

  const filename = key.slice(prefix.length);
  if (/^[\w-][\w.-]*$/.test(filename)) {
    try {
      const data = await readFile(path.join(process.cwd(), "public", "uploads", "cms", filename));
      return {
        data: Uint8Array.from(data).buffer,
        metadata: { contentType: bundledMediaContentTypes.get(path.extname(filename).toLowerCase()) },
        etag: null,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  if (blobError) throw blobError;
  return null;
}

const bundledMediaContentTypes = new Map([
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".png", "image/png"],
  [".webp", "image/webp"],
  [".mp4", "video/mp4"],
]);
