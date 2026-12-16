/**
 * Home feed helpers that read the parsed browse response leniently.
 *
 * youtubei.js's HomeFeed constructor insists every section is a
 * MusicCarouselShelf or MusicTasteBuilderShelf and throws on anything else.
 * YouTube added musicGridCarouselShelfViewModel to signed-in Home feeds in
 * December 2026, which broke the whole page. Keeping only the carousel shelves
 * we know how to render lets the rest of Home load.
 */

export interface HomeChunk {
  sections: unknown[];
  next: string | null;
}

const isCarousel = (node: unknown) => (node as { type?: string } | null)?.type === 'MusicCarouselShelf';

/** The carousel shelves among parsed Home nodes; unknown shelf kinds are skipped. */
export function homeSections(nodes: readonly unknown[] | undefined): unknown[] {
  return (nodes ?? []).filter(isCarousel);
}

export function homeChunkFromSectionList(
  list: { contents?: readonly unknown[] | null; continuation?: string | null } | undefined,
): HomeChunk {
  if (!list) throw new Error('Could not find Home tab.');
  return { sections: homeSections(list.contents ?? undefined), next: list.continuation || null };
}

export function homeChunkFromContinuation(
  contents: { contents?: readonly unknown[] | null; continuation?: string | null } | undefined,
): HomeChunk {
  if (!contents) throw new Error('Continuation did not have any content');
  return { sections: homeSections(contents.contents ?? undefined), next: contents.continuation || null };
}
