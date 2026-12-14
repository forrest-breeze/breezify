import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { getActiveWorkspace } from "@/lib/db/workspace";
import { isWorkspaceOnPaidTier } from "@/lib/db/subscription";
import { generateEmbedding } from "@/lib/embeddings";
import { searchSettingsHybrid } from "@/lib/settings-search-server";
import { safeSearchParams } from "@/lib/validation";
import { requireRouteUser } from "@/lib/auth/route-auth";

const querySchema = z.object({
  q: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(20).default(5),
  // 0.65 matches SETTINGS_SEMANTIC_THRESHOLD — off-topic queries that don't
  // appear in any doc should return nothing, not a loose semantic match.
  threshold: z.coerce.number().min(0).max(1).default(0.65),
});

// ---------------------------------------------------------------------------
// GET /api/search?q=...&limit=5&threshold=0.65
//
// Combined knowledge + settings response for the command palette:
//   - knowledge (all tiers): title substring matches first, so a short query
//     like "quick" always finds "Quick Start".
//   - paid knowledge: + pgvector cosine (skipped when embedding / vector
//     lookup fails) + keyword grep over content.
//   - free knowledge: + keyword grep over content, with no embedding
//     generation.
//   - every knowledge hit carries `breadcrumb` (its folder path) when the
//     document lives in a folder.
//   - settings: in-process hybrid (keyword + cosine) over SETTINGS_CATALOG,
//     reusing the query embedding already generated for pgvector.
//
// Always 200 once auth + input validation pass — both top-level fields are
// non-null arrays and consumers can render whatever's available.
// ---------------------------------------------------------------------------

/**
 * Shape of one row returned by the `match_documents` RPC. Fields beyond
 * `id` and `title` are optional because `match_documents` is the only
 * caller and may evolve its return columns; consumers should be tolerant.
 */
export interface KnowledgeResult {
  id: string;
  title: string;
  content?: string;
  source?: string | null;
  author?: string | null;
  updated_at?: string;
  similarity?: number;
  /**
   * Folder path from the top-level folder down to the one the document lives
   * in. Omitted for workspace-level documents. Lets the UI tell apart
   * documents that share a title.
   */
  breadcrumb?: string[];
}

interface FolderRow {
  id: string;
  name: string;
  display_name: string | null;
  parent_folder_id: string | null;
}

/** Mirrors the nesting cap enforced by the check_folder_parent trigger. */
const MAX_FOLDER_DEPTH = 64;

interface GrepDocumentRow {
  document_id: string;
  title: string;
  line_number: number;
  line_text: string;
}

interface SearchResponse {
  knowledge: KnowledgeResult[];
  settings: SettingsResponseEntry[];
}

interface SettingsResponseEntry {
  id: string;
  label: string;
  href: string;
  description: string;
  score: number;
  matchedKeyword?: string;
  highlight?: { field: "label" | "description"; span: [number, number] };
  breadcrumb?: string[];
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const supabase = await createClient();

  const { user, response: authResponse } = await requireRouteUser(supabase);

  if (!user) {
    return authResponse;
  }

  const parsedQuery = safeSearchParams(request.nextUrl, querySchema);
  if (!parsedQuery.ok) return parsedQuery.response;
  const { q: trimmed, limit, threshold } = parsedQuery.data;

  // Resolve workspace lazily — settings work without one.
  const workspace = await getActiveWorkspace(supabase, user.id);
  const paidWorkspace = workspace
    ? await isWorkspaceOnPaidTier(workspace.workspace_id)
    : false;

  // 1) Generate query embedding once. Reused for pgvector AND for settings
  //    semantic ranking. Failure here downgrades knowledge to [] and falls
  //    back to keyword-only settings.
  let queryEmbedding: number[] | null = null;
  if (workspace && paidWorkspace) {
    try {
      queryEmbedding = await generateEmbedding(trimmed, "RETRIEVAL_QUERY");
    } catch (err) {
      console.error("[Breezify] Query embedding failed:", err);
      queryEmbedding = null;
    }
  }

  // 2) Knowledge. Three sources, merged in priority order and deduped by id:
  //    a) title substring match — always, for every tier. Vector similarity
  //       of a short query ("quick") against a whole-document embedding
  //       rarely clears the threshold, and grep_documents only emits rows for
  //       matching *content* lines, so without this a doc titled
  //       "Quick Start" was unreachable by searching "quick".
  //    b) paid: pgvector semantic matches.
  //    c) content keyword matches via grep_documents (free: the only content
  //       path; paid: catches exact terms the vector pass misses).
  let knowledge: KnowledgeResult[] = [];
  if (workspace) {
    const titlePromise = searchTitles(supabase, workspace.workspace_id, trimmed, limit);
    const grepPromise = grepContent(supabase, workspace, trimmed, limit);
    let vector: KnowledgeResult[] = [];
    if (paidWorkspace && queryEmbedding) {
      const { data, error } = await supabase.rpc("match_documents", {
        query_embedding: queryEmbedding,
        match_threshold: threshold,
        match_count: limit,
        workspace_id: workspace.workspace_id,
      });
      if (error) {
        console.error("[Breezify] Vector search failed:", error.message);
      } else if (Array.isArray(data)) {
        vector = data as KnowledgeResult[];
      }
    }
    const [titles, grep] = await Promise.all([titlePromise, grepPromise]);
    knowledge = await attachBreadcrumbs(
      supabase,
      workspace.workspace_id,
      mergeKnowledge([titles, vector, grep], limit),
    );
  }

  // 3) Settings — always computed. Hybrid scoring uses the query embedding
  //    when available, degrades to keyword-only when not.
  const settingsMatches = searchSettingsHybrid(trimmed, queryEmbedding);
  const settings: SettingsResponseEntry[] = settingsMatches.map((m) => ({
    id: m.entry.id,
    label: m.entry.label,
    href: m.entry.href,
    description: m.entry.description,
    score: m.score,
    matchedKeyword: m.matchedKeyword,
    highlight: m.highlight,
    breadcrumb: m.entry.breadcrumb,
  }));

  const body: SearchResponse = { knowledge, settings };
  return NextResponse.json(body);
}

type ServerSupabase = Awaited<ReturnType<typeof createClient>>;

/** Escape LIKE/ILIKE wildcards so user input is matched literally. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Case-insensitive title substring match. Uses the caller's RLS-scoped
 * client, so folder visibility is enforced by the documents read policy.
 */
async function searchTitles(
  supabase: ServerSupabase,
  workspaceId: string,
  q: string,
  limit: number,
): Promise<KnowledgeResult[]> {
  const { data, error } = await supabase
    .from("documents")
    .select("id, title, updated_at")
    .eq("workspace_id", workspaceId)
    .is("deleted_at", null)
    .ilike("title", `%${escapeLike(q)}%`)
    .order("updated_at", { ascending: false })
    .limit(limit);
  if (error) {
    console.error("[Breezify] Title search failed:", error.message);
    return [];
  }
  const rows = (data ?? []) as KnowledgeResult[];
  // Titles that start with the query rank above mid-title matches.
  const lower = q.toLowerCase();
  return [...rows].sort(
    (a, b) =>
      Number(!a.title.toLowerCase().startsWith(lower)) -
      Number(!b.title.toLowerCase().startsWith(lower)),
  );
}

async function grepContent(
  supabase: ServerSupabase,
  workspace: { workspace_id: string; role: string },
  q: string,
  limit: number,
): Promise<KnowledgeResult[]> {
  const { data, error } = await supabase.rpc("grep_documents", {
    p_workspace_id: workspace.workspace_id,
    p_pattern: q,
    p_is_regex: false,
    p_max_results: limit,
    p_max_per_doc: 1,
    p_caller_role: workspace.role,
  });
  if (error) {
    console.error("[Breezify] Keyword search failed:", error.message);
    return [];
  }
  if (!Array.isArray(data)) return [];
  return (data as GrepDocumentRow[]).map((row) => ({
    id: row.document_id,
    title: row.title,
    content: row.line_text,
  }));
}

function mergeKnowledge(
  sources: KnowledgeResult[][],
  limit: number,
): KnowledgeResult[] {
  const seen = new Set<string>();
  const out: KnowledgeResult[] = [];
  for (const source of sources) {
    for (const row of source) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      out.push(row);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/**
 * Add each result's folder path. The three knowledge sources return different
 * columns, so the owning folder is looked up once for the merged list, then
 * the folder chain is walked one level per query (batched across results).
 *
 * Uses the caller's RLS-scoped client: a folder the caller can't read is
 * simply missing, which ends that path there instead of leaking its name.
 * Any failure degrades to results without a breadcrumb.
 */
async function attachBreadcrumbs(
  supabase: ServerSupabase,
  workspaceId: string,
  results: KnowledgeResult[],
): Promise<KnowledgeResult[]> {
  if (results.length === 0) return results;

  const { data: docRows, error: docError } = await supabase
    .from("documents")
    .select("id, folder_id")
    .eq("workspace_id", workspaceId)
    .in(
      "id",
      results.map((r) => r.id),
    );
  if (docError) {
    console.error("[Breezify] Search folder lookup failed:", docError.message);
    return results;
  }

  const folderByDoc = new Map<string, string>();
  for (const row of (docRows ?? []) as Array<{ id: string; folder_id: string | null }>) {
    if (row.folder_id) folderByDoc.set(row.id, row.folder_id);
  }

  const folders = new Map<string, FolderRow>();
  let pending = new Set(folderByDoc.values());
  for (let depth = 0; pending.size > 0 && depth < MAX_FOLDER_DEPTH; depth += 1) {
    const { data, error } = await supabase
      .from("folders")
      .select("id, name, display_name, parent_folder_id")
      .eq("workspace_id", workspaceId)
      .in("id", Array.from(pending));
    if (error) {
      console.error("[Breezify] Search folder path lookup failed:", error.message);
      return results;
    }
    const next = new Set<string>();
    for (const row of (data ?? []) as FolderRow[]) {
      folders.set(row.id, row);
      if (row.parent_folder_id && !folders.has(row.parent_folder_id)) {
        next.add(row.parent_folder_id);
      }
    }
    pending = next;
  }

  return results.map((result) => {
    const breadcrumb: string[] = [];
    const visited = new Set<string>();
    let cursor = folderByDoc.get(result.id) ?? null;
    while (cursor && !visited.has(cursor)) {
      visited.add(cursor);
      const folder = folders.get(cursor);
      if (!folder) break;
      breadcrumb.unshift(folder.display_name || folder.name);
      cursor = folder.parent_folder_id;
    }
    return breadcrumb.length > 0 ? { ...result, breadcrumb } : result;
  });
}
