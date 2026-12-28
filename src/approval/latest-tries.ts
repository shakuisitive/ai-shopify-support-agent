/** A Run's Actions without the replies a later retry replaced: a retried reply counts by its retry, the latest try. */
export function latestTries<A extends { id: string; retryOfActionId: string | null }>(runActions: readonly A[]): A[] {
  return runActions.filter((a) => !runActions.some((b) => b.retryOfActionId === a.id));
}
