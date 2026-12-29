/** A listing can be refreshed for the whole PC, or shared for one path and set of options. */
export const folderKeys = {
  listings: (host: string) => ["folders", host],
  listing: (host: string, path: string, hidden: boolean, details: boolean) => [...folderKeys.listings(host), path, hidden, details],
  searches: (host: string) => ["folders-search", host],
  thumbnails: (host: string) => ["folder-thumb", host],
};
