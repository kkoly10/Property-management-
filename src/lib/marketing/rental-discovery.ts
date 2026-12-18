/**
 * Public rental discovery: the "Find rentals" search page, its navigation links, and the listing
 * editor's opt-in that adds a published listing to that search.
 *
 * It is OFF for the pilot. Landlords share each listing by its direct link (`/l/:publicId`), and
 * questions, tours and applications from that link work exactly as before. Nothing was deleted: set
 * this to `true` to bring discovery back.
 *
 * With discovery off, `/search` still answers (the rentals host redirects its root there) but explains
 * that listings are shared by link and does not query listings.
 */
export const RENTAL_DISCOVERY_ENABLED: boolean = false;
