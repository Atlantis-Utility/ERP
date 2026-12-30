import { pageUrl } from "./captions";
import { PLATFORMS, type BufferChannel, type Delivery, type Platform } from "./types";

/**
 * Buffer, which does the actual publishing.
 *
 * One API for six networks, each of which would otherwise want its own app
 * review. Buffer also holds the clock: we hand a post over when it is
 * approved and it goes out at its time, so nothing here depends on our own
 * once-a-day cron being punctual.
 *
 * Needs BUFFER_API_KEY with the posts and assets scopes. Server only.
 */
const API = "https://api.buffer.com";
const UPLOADS = "https://uploads.buffer.com/uploads";

export const isBufferConfigured = () => Boolean(process.env.BUFFER_API_KEY?.trim());

/** Buffer gave a definite no, so nothing was created and trying again is safe. */
export class BufferRefused extends Error {}

const auth = () => ({ Authorization: `Bearer ${process.env.BUFFER_API_KEY?.trim()}` });

async function gql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const res = await fetch(API, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...auth() },
    body: JSON.stringify({ query, variables }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 401 || res.status === 403) {
    throw new BufferRefused("Buffer refused the API key. Check BUFFER_API_KEY and that it has the posts and assets scopes.");
  }
  if (res.status === 429) throw new BufferRefused("Buffer's request limit is used up for now. Try again later.");
  const json = (await res.json().catch(() => null)) as { data?: T; errors?: { message: string }[] } | null;
  if (json?.errors?.length) {
    const message = json.errors[0].message;
    throw res.status < 500 && !json.data ? new BufferRefused(message) : new Error(message);
  }
  if (!res.ok || !json?.data) throw new Error(`Buffer answered ${res.status}`);
  return json.data;
}

/** Every connected account on a network we post to. */
export async function listChannels(): Promise<BufferChannel[]> {
  const { account } = await gql<{ account: { organizations: { id: string }[] } }>(
    "query { account { organizations { id } } }",
  );
  const out: BufferChannel[] = [];
  for (const org of account.organizations) {
    const { channels } = await gql<{
      channels: {
        id: string; name: string; service: string; isLocked: boolean; isDisconnected: boolean;
        metadata?: { boards?: { serviceId: string }[] } | null;
      }[];
    }>(
      `query Channels($org: OrganizationId!) {
        channels(input: { organizationId: $org }) {
          id name service isLocked isDisconnected
          metadata { ... on PinterestMetadata { boards { serviceId } } }
        }
      }`,
      { org: org.id },
    );
    for (const c of channels) {
      if (c.isLocked || c.isDisconnected || !PLATFORMS.some((p) => p.key === c.service)) continue;
      out.push({
        id: c.id,
        name: c.name,
        service: c.service as Platform,
        organizationId: org.id,
        boardId: c.metadata?.boards?.[0]?.serviceId,
      });
    }
  }
  return out;
}

/** Stores a file with Buffer and returns the id a post attaches it by. */
export async function uploadAsset(file: Buffer, filename: string, organizationId: string): Promise<string> {
  const b64 = (s: string) => Buffer.from(s).toString("base64");
  const res = await fetch(UPLOADS, {
    method: "POST",
    headers: {
      ...auth(),
      "Tus-Resumable": "1.0.0",
      "Content-Type": "application/offset+octet-stream",
      "Upload-Length": String(file.byteLength),
      "Upload-Metadata": `filename ${b64(filename)},organizationId ${b64(organizationId)}`,
    },
    body: new Uint8Array(file),
    cache: "no-store",
    signal: AbortSignal.timeout(90_000),
  });
  const json = (await res.json().catch(() => null)) as { id?: string; status?: string; error?: string } | null;
  if (!res.ok || !json?.id) {
    throw new Error(
      res.status === 403
        ? "The Buffer key can't upload files. Create a new key with the assets scopes."
        : `Buffer wouldn't take the file: ${json?.error ?? res.status}`,
    );
  }
  return json.id;
}

export type BufferAsset =
  | { image: { id: string; metadata: { altText: string } } }
  | { video: { id: string; metadata?: { thumbnailOffset: number } } }
  | { document: { id: string; title: string } };

function metadataFor(channel: BufferChannel, title: string, path: string, video: boolean, aiVoice: boolean): Record<string, unknown> | undefined {
  // The two networks where Buffer can mark a post as AI-generated.
  const label = aiVoice ? { isAiGenerated: true } : {};
  switch (channel.service) {
    case "instagram":      return { instagram: { type: video ? "reel" : "post", shouldShareToFeed: true, ...label } };
    case "facebook":       return { facebook: { type: video ? "reel" : "post" } };
    case "googlebusiness": return { google: { type: "whats_new", detailsWhatsNew: { button: "learn_more", link: pageUrl(path, "googlebusiness") } } };
    case "pinterest":      return { pinterest: { boardServiceId: channel.boardId, title: title.slice(0, 100), url: pageUrl(path, "pinterest") } };
    case "tiktok":         return !video ? { tiktok: { title: title.slice(0, 90) } } : aiVoice ? { tiktok: label } : undefined;
    default:               return undefined;
  }
}

export async function createPost(input: {
  channel: BufferChannel; text: string; title: string; dueAt: string; link: string; assets: BufferAsset[]; aiVoice: boolean;
}): Promise<string> {
  const { channel } = input;
  if (channel.service === "pinterest" && !channel.boardId) {
    throw new BufferRefused("That Pinterest account has no boards. Create one there first.");
  }
  const { createPost: result } = await gql<{ createPost: { post?: { id: string }; message?: string } }>(
    `mutation Create($input: CreatePostInput!) {
      createPost(input: $input) {
        ... on PostActionSuccess { post { id } }
        ... on MutationError { message }
      }
    }`,
    {
      input: {
        channelId: channel.id,
        text: input.text,
        schedulingType: "automatic",
        mode: "customScheduled",
        dueAt: input.dueAt,
        assets: input.assets,
        metadata: metadataFor(channel, input.title, input.link, input.assets.some((a) => "video" in a), input.aiVoice),
      },
    },
  );
  if (!result.post?.id) throw new BufferRefused(result.message ?? "Buffer didn't accept the post");
  return result.post.id;
}

export async function deletePost(id: string): Promise<void> {
  const { deletePost: result } = await gql<{ deletePost: { id?: string; message?: string } }>(
    `mutation Remove($id: PostId!) {
      deletePost(input: { id: $id }) {
        ... on DeletePostSuccess { id }
        ... on MutationError { message }
      }
    }`,
    { id },
  );
  if (!result.id) throw new Error(result.message ?? "Buffer didn't remove the post");
}

/** How a handed-over post is getting on. */
export async function readPost(id: string): Promise<Pick<Delivery, "state" | "error" | "link">> {
  const { post } = await gql<{
    post: { status: string; externalLink: string | null; error: { message: string } | null };
  }>("query Read($id: PostId!) { post(input: { id: $id }) { status externalLink error { message } } }", { id });
  if (post.status === "sent") return { state: "sent", link: post.externalLink ?? undefined };
  if (post.status === "error") return { state: "error", error: post.error?.message ?? "The network refused it" };
  return { state: "scheduled" };
}
