/** Workbooks the Excel panel opens. The plugin reads the first two by itself, Excel on the host the others. */
export const EXCEL_EXTENSIONS = ["xlsx", "xlsm", "xls", "xlsb", "ods"];
/** Decks shown through PowerPoint on the host, one image per slide. */
export const SLIDE_EXTENSIONS = ["pptx", "pptm", "ppt", "ppsx", "ppsm", "pps", "potx", "potm", "pot", "odp"];
/** Documents shown as page images: Word through Word, PDF through Windows' own renderer. */
export const WORD_EXTENSIONS = ["docx", "docm", "doc", "dotx", "dotm", "dot", "rtf", "odt"];
/** Office's formats from before 2007. A protected one is hard to tell from a plain one, as both are OLE files. */
export const OLD_OFFICE_EXTENSIONS = ["xls", "doc", "dot", "ppt", "pps", "pot"];
export const PDF_EXTENSIONS = ["pdf"];
export const DOCUMENT_EXTENSIONS = [...SLIDE_EXTENSIONS, ...WORD_EXTENSIONS, ...PDF_EXTENSIONS];
export const ARCHIVE_EXTENSIONS = ["zip", "7z", "rar", "tar", "tgz", "gz", "bz2", "xz"];

export const MEDIA_TYPES = new Map(Object.entries({
  mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm",
  mkv: "video/x-matroska", avi: "video/x-msvideo", wmv: "video/x-ms-wmv", "3gp": "video/3gpp",
  mpg: "video/mpeg", mpeg: "video/mpeg", mts: "video/mp2t", m2ts: "video/mp2t",
  mp3: "audio/mpeg", m4a: "audio/mp4", m4b: "audio/mp4", aac: "audio/aac",
  wav: "audio/wav", flac: "audio/flac", ogg: "audio/ogg", oga: "audio/ogg",
  opus: "audio/ogg", weba: "audio/webm", wma: "audio/x-ms-wma", amr: "audio/amr",
  aif: "audio/aiff", aiff: "audio/aiff", caf: "audio/x-caf",
}));

/** The last part of a path written with either kind of slash. */
export function fileNameOf(path: string): string {
  return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
}

export function extensionOf(path: string): string {
  const name = fileNameOf(path);
  const dot = name.lastIndexOf(".");
  if (name.toLowerCase() === ".ini") return "ini";
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/**
 * Viewers that draw inside an HTML frame. The host converts the file once into a description
 * (`meta`) and a block of binary data, and the frame's page draws from those.
 */
export const VIEWER_KINDS = ["step", "dwg"] as const;
export type ViewerKind = (typeof VIEWER_KINDS)[number];

export const VIEWER_EXTENSIONS: Record<ViewerKind, string[]> = {
  step: ["stp", "step"],
  dwg: ["dwg", "dxf"],
};

export function viewerKindOf(extension: string): ViewerKind | undefined {
  return VIEWER_KINDS.find((kind) => VIEWER_EXTENSIONS[kind].includes(extension));
}
