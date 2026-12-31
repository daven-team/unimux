/** Where a window keeps what is written in its composers: the small chat on the desktop has a place of its own, as both write the
 *  whole of theirs. The page itself says which, so nothing can read before it is known. */
export const MAIN_DRAFTS = 'unimux.composerDrafts';
export const SMALL_DRAFTS = 'unimux.composerDrafts.small';

export const isSmallPage = (path: string): boolean => path.endsWith('/desk-chat.html');

const isSmall = isSmallPage(globalThis.location?.pathname ?? '');

/** The drafts of this window, and those of the other. */
export const DRAFTS_KEY = isSmall ? SMALL_DRAFTS : MAIN_DRAFTS;
export const OTHER_DRAFTS_KEY = isSmall ? MAIN_DRAFTS : SMALL_DRAFTS;

/** The answers to questions of agents that did not go out yet, of the small chat alone. */
export const SMALL_ANSWERS = 'unimux.questionDrafts.small';

/** Whom the user asks with the quick question. */
export const QUICK_AGENT = 'unimux.quickAgent';
