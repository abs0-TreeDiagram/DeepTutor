import { redirect } from "next/navigation";

/**
 * Open the learning timeline. Explicit new chats still use `/chat`.
 * `next.config.js` redirects `/` before routing, so this page is only a
 * fallback — it stays so links to `/` still resolve to a real page.
 */
export default function WorkspaceRootPage() {
  redirect("/lifelong");
}
