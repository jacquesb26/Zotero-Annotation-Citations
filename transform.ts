/* ------------------------------------------------------------------ */
/*  Shared types                                                      */
/* ------------------------------------------------------------------ */

/** One Zotero item reference found inside a citation cluster. */
export interface SelectRef {
	raw: string; // the whole "[text](zotero://select/.../items/KEY)" match
	text: string; // the display text, e.g. "Smith, 2020, p. 5"
	libPath: string; // "library" or "groups/12345"
	itemKey: string;
}

/**
 * One annotation link found inside a citation cluster. It points at the
 * attachment that holds the annotation: a PDF, an ePub or a snapshot.
 */
export interface AttachmentRef {
	raw: string;
	libPath: string;
	itemKey: string;
	/**
	 * Everything after the "?", kept exactly as Zotero wrote it, e.g.
	 *   PDF:      page=12&annotation=WXYZ5678
	 *   ePub:     cfi=epubcfi(/6/26!/4/62,/1:0,/1:6)&annotation=WXYZ5678
	 *   snapshot: sel=p%3Afirst-child&annotation=WXYZ5678
	 */
	query: string;
}

export interface ResolveItem {
	itemKey: string;
	libPath: string;
	displayText: string;
}

export interface CitekeyResolver {
	/** Look up everything needed for the whole batch in as few round trips as possible. */
	prepare(items: ResolveItem[]): Promise<void>;
	/** Return the resolved citekey for one item, or null if it couldn't be resolved. */
	resolve(item: ResolveItem): string | null;
}

/* ------------------------------------------------------------------ */
/*  Regexes for the Zotero annotation format (drag-and-drop and paste) */
/* ------------------------------------------------------------------ */

const KEY = "[A-Z0-9]{6,12}";
const LIB = "(?:library|groups\\/\\d+)";

// The query of an annotation link: everything up to and including
// "&annotation=KEY". Lazy, so it stops at the first annotation key. This
// covers PDF (page=), ePub (cfi=) and snapshot (sel=) links alike, including
// ePub CFIs whose parentheses come through escaped as \( and \).
const ANNOTATION_QUERY = `\\S+?&annotation=${KEY}`;

// A single "[Smith, 2020, p. 5](zotero://select/library/items/ABCD1234)"
export const SELECT_LINK_RE = new RegExp(
	`\\[([^\\]]+)\\]\\(zotero://select/(${LIB})/items/(${KEY})\\)`,
	"g"
);

// A single annotation link: "[pdf](zotero://open-pdf/...)", "[epub](...)" or
// "[snapshot](...)". Zotero uses the open-pdf scheme for all three.
export const ATTACHMENT_LINK_RE = new RegExp(
	`\\[([^\\]]+)\\]\\(zotero://open-pdf/(${LIB})/items/(${KEY})\\?(${ANNOTATION_QUERY})\\)`,
	"g"
);

// One item link, e.g. "[Smith, 2020, p. 5](zotero://select/library/items/ABCD1234)"
const SELECT_ONE = `\\[[^\\]]+\\]\\(zotero://select/${LIB}/items/${KEY}\\)`;
// One or more item links, separated by "; " when several annotations are dragged together.
const SELECT_LIST = `${SELECT_ONE}(?:;\\s*${SELECT_ONE})*`;
// One annotation link in its own parentheses, e.g. "([pdf](zotero://open-pdf/...))".
const ATTACHMENT_ONE = `\\(\\[[^\\]]+\\]\\(zotero://open-pdf/${LIB}/items/${KEY}\\?${ANNOTATION_QUERY}\\)\\)`;

// A citation cluster as Zotero writes it when you copy or drag annotations
// (verified against output with no plugin enabled). The item link is wrapped
// in parentheses, followed by one parenthesised annotation link. The same
// layout is used for PDF, ePub and snapshot annotations:
//   ([Smith, 2020, p. 5](select-link)) ([pdf](annotation-link))
//   ([Scruton, 2009](select-link)) ([epub](annotation-link))
// Plain item citations with no annotation link are matched too.
export const CLUSTER_RE = new RegExp(
	`\\((${SELECT_LIST})\\)((?:\\s*${ATTACHMENT_ONE})*)`,
	"g"
);

const YEAR_AND_SUFFIX_RE = /(\d{4}[a-z]?)\s*,?\s*(.*)$/;

/* ------------------------------------------------------------------ */
/*  Parsing helpers                                                    */
/* ------------------------------------------------------------------ */

export function parseSelectRefs(clusterText: string): SelectRef[] {
	const refs: SelectRef[] = [];
	let m: RegExpExecArray | null;
	SELECT_LINK_RE.lastIndex = 0;
	while ((m = SELECT_LINK_RE.exec(clusterText)) !== null) {
		refs.push({
			raw: m[0],
			text: m[1],
			libPath: m[2],
			itemKey: m[3],
		});
	}
	return refs;
}

export function parseAttachmentRefs(clusterText: string): AttachmentRef[] {
	const refs: AttachmentRef[] = [];
	let m: RegExpExecArray | null;
	ATTACHMENT_LINK_RE.lastIndex = 0;
	while ((m = ATTACHMENT_LINK_RE.exec(clusterText)) !== null) {
		refs.push({
			raw: m[0],
			libPath: m[2],
			itemKey: m[3],
			query: m[4],
		});
	}
	return refs;
}

/**
 * True for a PDF annotation, whose locator is a page number. ePub (cfi=) and
 * snapshot (sel=) annotations are not PDFs.
 */
export function isPdfAnnotation(ref: AttachmentRef): boolean {
	return /^page=\d+&/.test(ref.query);
}

/** Split "Smith, 2020, p. 5" into the page/locator suffix ("p. 5"), dropping author+year. */
export function extractSuffix(displayText: string): string {
	const m = YEAR_AND_SUFFIX_RE.exec(displayText);
	if (!m) return "";
	return m[2].trim();
}

export function extractYear(displayText: string): string | null {
	const m = /(\d{4})/.exec(displayText);
	return m ? m[1] : null;
}

/** Everything before the year - the author portion Zotero rendered. */
export function extractAuthorPortion(displayText: string): string {
	const idx = displayText.search(/\d{4}/);
	if (idx === -1) return displayText;
	return displayText.slice(0, idx).replace(/[,\s]+$/, "");
}

/* ------------------------------------------------------------------ */
/*  Resolver: a local .bib file (matched by author surname + year)    */
/* ------------------------------------------------------------------ */

export interface BibEntry {
	citekey: string;
	year: string | null;
	surnames: string[]; // lowercase family names of every author/editor
}

function splitTopLevel(text: string, sep: string): string[] {
	// Splits on `sep` but not inside {..} braces - used for bib field lists.
	const parts: string[] = [];
	let depth = 0;
	let current = "";
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (ch === "{") depth++;
		if (ch === "}") depth--;
		if (depth === 0 && text.slice(i, i + sep.length) === sep) {
			parts.push(current);
			current = "";
			i += sep.length - 1;
		} else {
			current += ch;
		}
	}
	parts.push(current);
	return parts;
}

export function parseBibFile(source: string): BibEntry[] {
	const entries: BibEntry[] = [];
	let i = 0;
	while (i < source.length) {
		const at = source.indexOf("@", i);
		if (at === -1) break;
		const braceOpen = source.indexOf("{", at);
		if (braceOpen === -1) break;
		// walk to the matching closing brace
		let depth = 1;
		let j = braceOpen + 1;
		while (j < source.length && depth > 0) {
			if (source[j] === "{") depth++;
			else if (source[j] === "}") depth--;
			j++;
		}
		const body = source.slice(braceOpen + 1, j - 1);
		i = j;

		const commaIdx = body.indexOf(",");
		if (commaIdx === -1) continue;
		const citekey = body.slice(0, commaIdx).trim();
		const fieldsText = body.slice(commaIdx + 1);

		let year: string | null = null;
		let surnames: string[] = [];

		for (const rawField of splitTopLevel(fieldsText, ",")) {
			const eq = rawField.indexOf("=");
			if (eq === -1) continue;
			const name = rawField.slice(0, eq).trim().toLowerCase();
			let value = rawField.slice(eq + 1).trim();
			value = value.replace(/^[{"]|[}"]$/g, "").trim();

			if (name === "year") {
				const m = /(\d{4})/.exec(value);
				if (m) year = m[1];
			} else if (name === "date" && !year) {
				const m = /(\d{4})/.exec(value);
				if (m) year = m[1];
			} else if (name === "author" || (name === "editor" && surnames.length === 0)) {
				surnames = value
					.split(/\s+and\s+/i)
					.map((person) => {
						const p = person.trim();
						if (p.includes(",")) return p.split(",")[0].trim();
						const words = p.split(/\s+/);
						return words[words.length - 1];
					})
					.map((s) => s.toLowerCase())
					.filter(Boolean);
			}
		}

		if (citekey) entries.push({ citekey, year, surnames });
	}
	return entries;
}

export class BibFileResolver implements CitekeyResolver {
	private entries: BibEntry[] = [];
	private cache = new Map<string, string | null>();
	public ambiguous: string[] = [];
	public notFound: string[] = [];

	constructor(private readFile: () => Promise<string>) {}

	async prepare(items: ResolveItem[]): Promise<void> {
		if (this.entries.length === 0) {
			const text = await this.readFile();
			this.entries = parseBibFile(text);
		}
		for (const item of items) {
			const key = item.itemKey; // used only as a cache key here
			if (this.cache.has(key)) continue;
			this.cache.set(key, this.match(item.displayText));
		}
	}

	private match(displayText: string): string | null {
		const year = extractYear(displayText);
		const authorPortion = extractAuthorPortion(displayText).toLowerCase();
		if (!year) return null;

		const candidates = this.entries.filter(
			(e) =>
				e.year === year &&
				e.surnames.some((sn) => sn.length > 1 && authorPortion.includes(sn))
		);

		if (candidates.length === 1) return candidates[0].citekey;
		if (candidates.length === 0) {
			this.notFound.push(`${authorPortion}, ${year}`);
			return null;
		}
		this.ambiguous.push(`${authorPortion}, ${year}`);
		return candidates[0].citekey; // best effort - still flagged as ambiguous
	}

	resolve(item: ResolveItem): string | null {
		return this.cache.get(item.itemKey) ?? null;
	}
}

/* ------------------------------------------------------------------ */
/*  Stripping annotation links back out (for export)                  */
/* ------------------------------------------------------------------ */

// Matches a pandoc citation this plugin produced, still carrying its
// zotero:// link: "[@key, p. 5](zotero://open-pdf/.../items/KEY?...)" for a
// PDF, ePub or snapshot annotation, or the item-only form
// "[@key](zotero://select/.../items/KEY)".
export const CITATION_LINK_RE = new RegExp(
	`\\[(@[^\\]]+)\\]\\(zotero://(?:open-pdf|select)/${LIB}/items/${KEY}` +
		`(?:\\?${ANNOTATION_QUERY})?\\)`,
	"g"
);

/** One change to the original text: replace text[from, to) with `text`. */
export interface TextEdit {
	from: number;
	to: number;
	text: string;
}

export interface StripLinksResult {
	output: string;
	stripped: number;
	edits: TextEdit[];
}

/**
 * Turns "[@key, p. 5](zotero://...)" into a plain "[@key, p. 5]" pandoc
 * citation, removing the zotero:// link. Meant to be run once a document
 * is ready for export, when the annotation links are no longer needed.
 */
export function stripAnnotationLinks(text: string): StripLinksResult {
	const edits: TextEdit[] = [];
	const output = text.replace(
		CITATION_LINK_RE,
		(whole: string, citeText: string, offset: number) => {
			const replacement = `[${citeText}]`;
			edits.push({ from: offset, to: offset + whole.length, text: replacement });
			return replacement;
		}
	);
	return { output, stripped: edits.length, edits };
}

/* ------------------------------------------------------------------ */
/*  The actual text transformation                                    */
/* ------------------------------------------------------------------ */

export interface ConvertResult {
	output: string;
	converted: number;
	unresolved: number;
	edits: TextEdit[];
}

/**
 * Converts every Zotero citation cluster in `text` to Pandoc citations.
 *
 * linkTarget: "pdf" links each citation to its annotation (PDF, ePub or
 *   snapshot) when one is present; "select" links to the Zotero item.
 * plainPdfAnnotations: when true, PDF annotations become plain Pandoc
 *   citations with no link at all, for users who navigate with Zotero Cite
 *   Link. This overrides linkTarget for PDF annotations only. ePub and
 *   snapshot annotations keep their links, since Cite Link can't open them.
 *
 * A cluster in which any item can't be resolved is left exactly as Zotero
 * wrote it, annotation links included, so nothing is lost.
 *
 * `edits` lists each cluster that changed, as offsets into `text`, so the
 * caller can apply just those spans to a note.
 */
export async function convertZoteroCitations(
	text: string,
	resolver: CitekeyResolver,
	linkTarget: "pdf" | "select",
	plainPdfAnnotations = false
): Promise<ConvertResult> {
	// First pass: collect every item that needs a citekey lookup.
	const toResolve: ResolveItem[] = [];
	CLUSTER_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = CLUSTER_RE.exec(text)) !== null) {
		for (const ref of parseSelectRefs(m[1])) {
			toResolve.push({
				itemKey: ref.itemKey,
				libPath: ref.libPath,
				displayText: ref.text,
			});
		}
	}

	if (toResolve.length === 0) {
		return { output: text, converted: 0, unresolved: 0, edits: [] };
	}

	await resolver.prepare(toResolve);

	let converted = 0;
	let unresolved = 0;
	const edits: TextEdit[] = [];

	const output = text.replace(
		CLUSTER_RE,
		(whole: string, selectPart: string, attachmentPart: string, offset: number) => {
			const selectRefs = parseSelectRefs(selectPart);
			const attachmentRefs = parseAttachmentRefs(attachmentPart);

			const citekeys = selectRefs.map((ref) =>
				resolver.resolve({
					itemKey: ref.itemKey,
					libPath: ref.libPath,
					displayText: ref.text,
				})
			);

			// Rebuilding the cluster from only the items we could resolve would
			// drop its annotation links, so leave the whole cluster as it was.
			const missing = citekeys.filter((key) => !key).length;
			if (missing > 0) {
				unresolved += missing;
				return whole;
			}

			// NOTE: an attachment's item key is the PDF/ePub/snapshot attachment,
			// a different item from the parent that the select link points at.
			// Zotero emits the item links and annotation links in the same order
			// within a cluster, so they are paired positionally.
			const parts: string[] = [];
			for (let i = 0; i < selectRefs.length; i++) {
				const ref = selectRefs[i];
				const citekey = citekeys[i] as string;

				const suffix = extractSuffix(ref.text);
				const citeText = suffix ? `@${citekey}, ${suffix}` : `@${citekey}`;
				const attachment = attachmentRefs[i];

				if (attachment && plainPdfAnnotations && isPdfAnnotation(attachment)) {
					parts.push(`[${citeText}]`);
				} else {
					let url: string;
					if (attachment && linkTarget === "pdf") {
						url = `zotero://open-pdf/${attachment.libPath}/items/${attachment.itemKey}?${attachment.query}`;
					} else {
						url = `zotero://select/${ref.libPath}/items/${ref.itemKey}`;
					}
					parts.push(`[${citeText}](${url})`);
				}
				converted++;
			}

			const replacement = parts.join("; ");
			edits.push({ from: offset, to: offset + whole.length, text: replacement });
			return replacement;
		}
	);

	return { output, converted, unresolved, edits };
}

/* ------------------------------------------------------------------ */
/*  Correcting notes partly converted by version 1.0.3                  */
/* ------------------------------------------------------------------ */

// Version 1.0.3 converted the item link of an ePub or snapshot drag but left
// its annotation link behind, after the citation:
//   [@scruton2009](zotero://select/library/items/FZNY3G7E) ([epub](zotero://open-pdf/library/items/H8H6QQW7?cfi=...&annotation=W5JTY6GS))
// Groups: 1 citation text, 2-3 item library and key, 4-5 attachment library
// and key, 6 attachment query.
const PARTIAL_CONVERSION_RE = new RegExp(
	`\\[(@[^\\]]+)\\]\\(zotero://select/(${LIB})/items/(${KEY})\\)\\s+` +
		`\\(\\[[^\\]]+\\]\\(zotero://open-pdf/(${LIB})/items/(${KEY})\\?(${ANNOTATION_QUERY})\\)\\)`,
	"g"
);

export interface CorrectResult {
	output: string;
	corrected: number;
	edits: TextEdit[];
}

/**
 * Corrects citations that version 1.0.3 only partly converted. Each one is
 * rebuilt the way version 1.1.0 builds a fresh conversion of the same drag,
 * following the current linkTarget and plainPdfAnnotations settings. Text that
 * does not match the partly converted pattern is left alone.
 */
export function correctPartialConversions(
	text: string,
	linkTarget: "pdf" | "select",
	plainPdfAnnotations = false
): CorrectResult {
	const edits: TextEdit[] = [];
	const output = text.replace(
		PARTIAL_CONVERSION_RE,
		(
			whole: string,
			citeText: string,
			selLib: string,
			selKey: string,
			attLib: string,
			attKey: string,
			query: string,
			offset: number
		) => {
			const isPdf = /^page=\d+&/.test(query);
			let replacement: string;
			if (plainPdfAnnotations && isPdf) {
				replacement = `[${citeText}]`;
			} else if (linkTarget === "pdf") {
				replacement = `[${citeText}](zotero://open-pdf/${attLib}/items/${attKey}?${query})`;
			} else {
				replacement = `[${citeText}](zotero://select/${selLib}/items/${selKey})`;
			}
			edits.push({ from: offset, to: offset + whole.length, text: replacement });
			return replacement;
		}
	);
	return { output, corrected: edits.length, edits };
}
