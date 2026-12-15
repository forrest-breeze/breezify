"use client"

import { usePathname } from "next/navigation"
import DocumentLoading from "@/app/(app)/knowledge/[id]/loading"
import KnowledgeLoading from "@/app/(app)/knowledge/loading"
import { useKnowledgeBuilderActive } from "@/components/app/knowledge-portal-access"
import { KnowledgeBuilderSkeleton } from "@/components/portal-builder/portal-builder-skeleton"
import {
  documentSurfaceBase,
  knowledgeDocumentIdFromPath,
} from "@/lib/knowledge-route"

/**
 * The (app) loading fallback, matched to the route being opened.
 *
 * Preview (/knowledge) and Editor (/editor) have layouts that wait on the
 * server, so this fallback is on screen before either layout exists. Showing
 * the generic section placeholder there made the page change shape twice:
 * generic cards first, then the surface's own skeleton. Each surface gets the
 * skeleton its layout shows next, so the hand-off does not move anything.
 *
 * `children` is the generic placeholder for every other section.
 */
export function AppRouteLoading({
  children,
}: {
  children: React.ReactNode
}): React.ReactElement {
  const pathname = usePathname() ?? ""
  // Same gate as KnowledgeShell and the sidebar, so all three agree on whether
  // Preview is the builder or the plain Knowledge view.
  const builderActive = useKnowledgeBuilderActive(pathname)
  const surface = documentSurfaceBase(pathname)

  if (!surface) return <>{children}</>
  if (surface === "/knowledge" && builderActive) {
    return <KnowledgeBuilderSkeleton />
  }
  // Bare /editor opens its first document, so it loads as a document too.
  if (pathname === "/editor" || knowledgeDocumentIdFromPath(pathname)) {
    return <DocumentLoading />
  }
  return <KnowledgeLoading />
}
