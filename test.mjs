import { transformSync } from "esbuild";
import { readFileSync, writeFileSync } from "fs";
import { createRequire } from "module";

const require = createRequire(import.meta.url);

// Test output goes straight to stdout/stderr; the plugin code itself never logs.
const log = (message) => process.stdout.write(message + "\n");
const logError = (message) => process.stderr.write(message + "\n");

const src = readFileSync("./transform.ts", "utf8");
const { code } = transformSync(src, { loader: "ts", format: "cjs" });
writeFileSync("./transform.cjs", code);

const { convertZoteroCitations, stripAnnotationLinks, correctPartialConversions, BibFileResolver, CLUSTER_RE } =
	require("./transform.cjs");

let failures = 0;
function assertEqual(actual, expected, label) {
	if (actual !== expected) {
		failures++;
		logError(`FAIL: ${label}`);
		logError("  expected:" + " " + JSON.stringify(expected));
		logError("  actual:  " + " " + JSON.stringify(actual));
	} else {
		log(`PASS: ${label}`);
	}
}

class FakeResolver {
	constructor(map) {
		this.map = map; // itemKey -> citekey
	}
	async prepare() {}
	resolve(item) {
		return this.map[item.itemKey] ?? null;
	}
}

async function run() {
	// 1. Single annotation, personal library
	{
		const input =
			"See ([Smith, 2020, p. 5](zotero://select/library/items/ABCD1234)) ([pdf](zotero://open-pdf/library/items/ABCD1234?page=12&annotation=WXYZ5678)) for details.";
		const resolver = new FakeResolver({ ABCD1234: "smith2020" });
		const { output, converted, unresolved } = await convertZoteroCitations(
			input,
			resolver,
			"pdf"
		);
		assertEqual(unresolved, 0, "single annotation: no unresolved");
		assertEqual(converted, 1, "single annotation: converted count");
		assertEqual(
			output,
			"See [@smith2020, p. 5](zotero://open-pdf/library/items/ABCD1234?page=12&annotation=WXYZ5678) for details.",
			"single annotation: full output"
		);
	}

	// 2. Multi-author display text (commas inside author list) shouldn't break year/page extraction
	{
		const input =
			"([Smith, Jones, and Lee, 2019, pp. 5-6](zotero://select/library/items/AAAAAAAA)) ([pdf](zotero://open-pdf/library/items/AAAAAAAA?page=3&annotation=BBBBBBBB))";
		const resolver = new FakeResolver({ AAAAAAAA: "smithJonesLee2019" });
		const { output } = await convertZoteroCitations(input, resolver, "pdf");
		assertEqual(
			output,
			"[@smithJonesLee2019, pp. 5-6](zotero://open-pdf/library/items/AAAAAAAA?page=3&annotation=BBBBBBBB)",
			"multi-author: page suffix survives comma-heavy author list"
		);
	}

	// 3. Group library link, no page/locator in the display text
	{
		const input =
			"([Doe, 2018](zotero://select/groups/998877/items/GRPKEY01)) ([pdf](zotero://open-pdf/groups/998877/items/GRPKEY01?page=1&annotation=GRPANN01))";
		const resolver = new FakeResolver({ GRPKEY01: "doe2018" });
		const { output } = await convertZoteroCitations(input, resolver, "pdf");
		assertEqual(
			output,
			"[@doe2018](zotero://open-pdf/groups/998877/items/GRPKEY01?page=1&annotation=GRPANN01)",
			"group library: preserves groups/ID path, no bogus page suffix"
		);
	}

	// 4. Two annotations dragged together (Zotero concatenates with "; ")
	{
		const input =
			"([Smith, 2020, p. 5](zotero://select/library/items/ABCD1234); [Jones, 2019, p. 10](zotero://select/library/items/EFGH5678)) ([pdf](zotero://open-pdf/library/items/ABCD1234?page=12&annotation=WXYZ0001)) ([pdf](zotero://open-pdf/library/items/EFGH5678?page=20&annotation=WXYZ0002))";
		const resolver = new FakeResolver({
			ABCD1234: "smith2020",
			EFGH5678: "jones2019",
		});
		const { output, converted } = await convertZoteroCitations(
			input,
			resolver,
			"pdf"
		);
		assertEqual(converted, 2, "combined drag: converts both items");
		assertEqual(
			output,
			"[@smith2020, p. 5](zotero://open-pdf/library/items/ABCD1234?page=12&annotation=WXYZ0001); [@jones2019, p. 10](zotero://open-pdf/library/items/EFGH5678?page=20&annotation=WXYZ0002)",
			"combined drag: joined with '; ', no wrapping parens"
		);
	}

	// 5. Unresolved citekey leaves that item's original select-link untouched
	{
		const input =
			"([Nobody, 2099, p. 1](zotero://select/library/items/ZZZZZZZZ)) ([pdf](zotero://open-pdf/library/items/ZZZZZZZZ?page=1&annotation=ANNOTZZZ))";
		const resolver = new FakeResolver({});
		const { output, converted, unresolved } = await convertZoteroCitations(
			input,
			resolver,
			"pdf"
		);
		assertEqual(converted, 0, "unresolved: nothing converted");
		assertEqual(unresolved, 1, "unresolved: flagged");
		assertEqual(
			output,
			input,
			"unresolved: whole cluster preserved verbatim, annotation link kept"
		);
	}

	// 6. linkTarget = "select" ignores the pdf link even when one is present
	{
		const input =
			"([Smith, 2020, p. 5](zotero://select/library/items/ABCD1234)) ([pdf](zotero://open-pdf/library/items/ABCD1234?page=12&annotation=WXYZ5678))";
		const resolver = new FakeResolver({ ABCD1234: "smith2020" });
		const { output } = await convertZoteroCitations(input, resolver, "select");
		assertEqual(
			output,
			"[@smith2020, p. 5](zotero://select/library/items/ABCD1234)",
			"linkTarget=select: links to the item, not the annotation"
		);
	}

	// 7. .bib file resolver: matches purely by author surname + year
	{
		const bib = `
@article{smith2020,
  author = {Smith, John},
  title = {A Great Paper},
  year = {2020},
}

@book{jonesDoe2019,
  author = {Jones, Amy and Doe, Robert},
  date = {2019-05-01},
  title = {Another Book},
}
`;
		const resolver = new BibFileResolver(async () => bib);

		const input1 =
			"([Smith, 2020, p. 5](zotero://select/library/items/ABCD1234)) ([pdf](zotero://open-pdf/library/items/ABCD1234?page=12&annotation=WXYZ5678))";
		const r1 = await convertZoteroCitations(input1, resolver, "pdf");
		assertEqual(r1.converted, 1, "bib resolver: converts via single-author match");
		assertEqual(
			r1.output,
			"[@smith2020, p. 5](zotero://open-pdf/library/items/ABCD1234?page=12&annotation=WXYZ5678)",
			"bib resolver: correct citekey substituted"
		);

		const input2 =
			"([Jones & Doe, 2019, p. 2](zotero://select/library/items/EFGH0002)) ([pdf](zotero://open-pdf/library/items/EFGH0002?page=2&annotation=WXYZ0002))";
		const r2 = await convertZoteroCitations(input2, resolver, "pdf");
		assertEqual(r2.converted, 1, "bib resolver: matches on either co-author's surname");
		assertEqual(
			r2.output,
			"[@jonesDoe2019, p. 2](zotero://open-pdf/library/items/EFGH0002?page=2&annotation=WXYZ0002)",
			"bib resolver: correct citekey for two-author entry"
		);
	}

	// 7. Realistic case: the PDF attachment's item key is DIFFERENT from the
	// parent item's key (as real Zotero drag-and-drop always produces).
	// This is the case the itemKey-matching bug missed entirely.
	{
		const input =
			"([Smith, 2020, p. 5](zotero://select/library/items/PARENT01)) ([pdf](zotero://open-pdf/library/items/ATTACH99?page=12&annotation=ANNOT007))";
		const resolver = new FakeResolver({ PARENT01: "smith2020" });
		const { output, converted, unresolved } = await convertZoteroCitations(
			input,
			resolver,
			"pdf"
		);
		assertEqual(unresolved, 0, "distinct attachment key: no unresolved");
		assertEqual(converted, 1, "distinct attachment key: converted count");
		assertEqual(
			output,
			"[@smith2020, p. 5](zotero://open-pdf/library/items/ATTACH99?page=12&annotation=ANNOT007)",
			"distinct attachment key: links to the annotation, not the parent item"
		);
	}

	// 8. Same, but with two annotations dragged together, so positional
	// pairing must keep each select-ref matched to its own pdf-ref.
	{
		const input =
			"([Smith, 2020, p. 5](zotero://select/library/items/PARENT01); [Jones, 2019, p. 10](zotero://select/library/items/PARENT02)) ([pdf](zotero://open-pdf/library/items/ATTACH01?page=12&annotation=ANNOT001)) ([pdf](zotero://open-pdf/library/items/ATTACH02?page=20&annotation=ANNOT002))";
		const resolver = new FakeResolver({
			PARENT01: "smith2020",
			PARENT02: "jones2019",
		});
		const { output, converted, unresolved } = await convertZoteroCitations(
			input,
			resolver,
			"pdf"
		);
		assertEqual(unresolved, 0, "two distinct attachments: no unresolved");
		assertEqual(converted, 2, "two distinct attachments: converted count");
		assertEqual(
			output,
			"[@smith2020, p. 5](zotero://open-pdf/library/items/ATTACH01?page=12&annotation=ANNOT001); [@jones2019, p. 10](zotero://open-pdf/library/items/ATTACH02?page=20&annotation=ANNOT002)",
			"two distinct attachments: each citation links to its own annotation"
		);
	}

	// 9. Unresolved citekey keeps its own wrapping parens so the cluster
	// is still recognized by CLUSTER_RE on a future run (e.g. once the
	// citekey has been added to the bib file).
	{
		const input =
			"([Nobody, 2099, p. 1](zotero://select/library/items/ZZZZZZZZ)) ([pdf](zotero://open-pdf/library/items/ANNZZZZZ?page=1&annotation=ANNOTZZZ))";
		const resolver = new FakeResolver({});
		const { output, converted, unresolved } = await convertZoteroCitations(
			input,
			resolver,
			"pdf"
		);
		assertEqual(converted, 0, "unresolved (no parens change): nothing converted");
		assertEqual(unresolved, 1, "unresolved (no parens change): flagged");
		assertEqual(
			output,
			input,
			"unresolved (no parens change): cluster preserved verbatim"
		);

		// Confirm it's still recognized as a convertible cluster on a
		// second pass (e.g. after the citekey is added to the resolver).
		CLUSTER_RE.lastIndex = 0;
		assertEqual(
			CLUSTER_RE.test(output),
			true,
			"unresolved (no parens change): still re-matchable by CLUSTER_RE"
		);
	}

	// 10. stripAnnotationLinks: turns converted pandoc citations back into
	// plain [@key, locator] citations, ready for export.
	{
		const input =
			"See [@smith2020, p. 5](zotero://open-pdf/library/items/ABCD1234?page=12&annotation=WXYZ5678) and " +
			"[@jones2019, p. 10](zotero://open-pdf/library/items/EFGH5678?page=20&annotation=WXYZ0002); also " +
			"[@doe2018](zotero://select/groups/998877/items/GRPKEY01) for the item-only case.";
		const { output, stripped } = stripAnnotationLinks(input);
		assertEqual(stripped, 3, "stripAnnotationLinks: strips every citation link");
		assertEqual(
			output,
			"See [@smith2020, p. 5] and [@jones2019, p. 10]; also [@doe2018] for the item-only case.",
			"stripAnnotationLinks: leaves plain pandoc citations behind"
		);
	}

	// 11. stripAnnotationLinks: leaves ordinary, non-Zotero markdown links alone
	{
		const input = "Read the [full paper](https://example.com/paper.pdf) here.";
		const { output, stripped } = stripAnnotationLinks(input);
		assertEqual(stripped, 0, "stripAnnotationLinks: no zotero links present");
		assertEqual(
			output,
			input,
			"stripAnnotationLinks: unrelated markdown links are untouched"
		);
	}

	// 12. ePub annotation: the CFI keeps its escaped parentheses, passed through verbatim
	{
		const input =
			"([Scruton, 2009](zotero://select/library/items/EPUBPAR1)) ([epub](zotero://open-pdf/library/items/EPUBATT1?cfi=epubcfi\\(%2F6%2F18!%2F4%2F20%2C%2F3%3A273%2C%2F3%3A346\\)&annotation=EPUBANN1))";
		const resolver = new FakeResolver({ EPUBPAR1: "scruton2009" });
		const { output, converted, unresolved } = await convertZoteroCitations(input, resolver, "pdf");
		assertEqual(converted, 1, "epub: converted count");
		assertEqual(unresolved, 0, "epub: no unresolved");
		assertEqual(
			output,
			"[@scruton2009](zotero://open-pdf/library/items/EPUBATT1?cfi=epubcfi\\(%2F6%2F18!%2F4%2F20%2C%2F3%3A273%2C%2F3%3A346\\)&annotation=EPUBANN1)",
			"epub: links to the annotation with the CFI preserved"
		);
	}

	// 13. Snapshot annotation: the sel= CSS selector is passed through verbatim
	{
		const input =
			"([Jones, 2019](zotero://select/library/items/SNAPPAR1)) ([snapshot](zotero://open-pdf/library/items/SNAPATT1?sel=p%3Anth-child\\(5\\)&annotation=SNAPANN1))";
		const resolver = new FakeResolver({ SNAPPAR1: "jones2019" });
		const { output, converted } = await convertZoteroCitations(input, resolver, "pdf");
		assertEqual(converted, 1, "snapshot: converted count");
		assertEqual(
			output,
			"[@jones2019](zotero://open-pdf/library/items/SNAPATT1?sel=p%3Anth-child\\(5\\)&annotation=SNAPANN1)",
			"snapshot: links to the annotation with the selector preserved"
		);
	}

	// 14. Plain PDF option: a PDF annotation becomes a plain citation with no link
	{
		const input =
			"See ([Smith, 2020, p. 5](zotero://select/library/items/ABCD1234)) ([pdf](zotero://open-pdf/library/items/ABCD1234?page=12&annotation=WXYZ5678)) for details.";
		const resolver = new FakeResolver({ ABCD1234: "smith2020" });
		const { output, converted } = await convertZoteroCitations(input, resolver, "pdf", true);
		assertEqual(converted, 1, "plain pdf: converted count");
		assertEqual(output, "See [@smith2020, p. 5] for details.", "plain pdf: no link at all");
	}

	// 15. Plain PDF option in a mixed drag: PDF goes plain, ePub keeps its link
	{
		const input =
			"([Smith, 2020, p. 5](zotero://select/library/items/PARENT01); [Scruton, 2009](zotero://select/library/items/EPUBPAR1)) ([pdf](zotero://open-pdf/library/items/ATTACH01?page=12&annotation=ANNOT001)) ([epub](zotero://open-pdf/library/items/EPUBATT1?cfi=epubcfi\\(%2F6%2F18!%2F4%2F20%2C%2F3%3A273%2C%2F3%3A346\\)&annotation=ANNOT002))";
		const resolver = new FakeResolver({ PARENT01: "smith2020", EPUBPAR1: "scruton2009" });
		const r1 = await convertZoteroCitations(input, resolver, "pdf", true);
		assertEqual(
			r1.output,
			"[@smith2020, p. 5]; [@scruton2009](zotero://open-pdf/library/items/EPUBATT1?cfi=epubcfi\\(%2F6%2F18!%2F4%2F20%2C%2F3%3A273%2C%2F3%3A346\\)&annotation=ANNOT002)",
			"plain pdf + epub (annotation target): PDF plain, ePub keeps annotation link"
		);
		const r2 = await convertZoteroCitations(input, resolver, "select", true);
		assertEqual(
			r2.output,
			"[@smith2020, p. 5]; [@scruton2009](zotero://select/library/items/EPUBPAR1)",
			"plain pdf + item-only target: PDF plain, ePub falls back to item link"
		);
	}

	// 16. Option off: PDF and ePub annotations both keep their annotation links
	{
		const input =
			"([Smith, 2020, p. 5](zotero://select/library/items/PARENT01); [Scruton, 2009](zotero://select/library/items/EPUBPAR1)) ([pdf](zotero://open-pdf/library/items/ATTACH01?page=12&annotation=ANNOT001)) ([epub](zotero://open-pdf/library/items/EPUBATT1?cfi=epubcfi\\(%2F6%2F18!%2F4%2F20%2C%2F3%3A273%2C%2F3%3A346\\)&annotation=ANNOT002))";
		const resolver = new FakeResolver({ PARENT01: "smith2020", EPUBPAR1: "scruton2009" });
		const { output } = await convertZoteroCitations(input, resolver, "pdf", false);
		assertEqual(
			output,
			"[@smith2020, p. 5](zotero://open-pdf/library/items/ATTACH01?page=12&annotation=ANNOT001); [@scruton2009](zotero://open-pdf/library/items/EPUBATT1?cfi=epubcfi\\(%2F6%2F18!%2F4%2F20%2C%2F3%3A273%2C%2F3%3A346\\)&annotation=ANNOT002)",
			"option off: PDF and ePub both keep their annotation links"
		);
	}

	// 17. stripAnnotationLinks removes ePub and snapshot annotation links too
	{
		const input =
			"See [@scruton2009](zotero://open-pdf/library/items/EPUBATT1?cfi=epubcfi\\(%2F6%2F18!%2F4%2F20%2C%2F3%3A273%2C%2F3%3A346\\)&annotation=EPUBANN1) and [@jones2019, p. 3](zotero://open-pdf/library/items/SNAPATT1?sel=p%3Anth-child\\(5\\)&annotation=SNAPANN1).";
		const { output, stripped } = stripAnnotationLinks(input);
		assertEqual(stripped, 2, "strip epub/snapshot: both links stripped");
		assertEqual(output, "See [@scruton2009] and [@jones2019, p. 3].", "strip epub/snapshot: plain citations left");
	}

	// 18. ePub drag exactly as Zotero writes it with no plugin enabled
	{
		const input =
			"([Scruton, 2009](zotero://select/library/items/SELECT01)) ([epub](zotero://open-pdf/library/items/ATTACH01?cfi=epubcfi\\(%2F6%2F18!%2F4%2F20%2C%2F1%3A0%2C%2F1%3A53\\)&annotation=ANNOT001))";
		const resolver = new FakeResolver({ SELECT01: "scruton2009" });
		const { output, converted } = await convertZoteroCitations(input, resolver, "pdf");
		assertEqual(converted, 1, "raw epub: converted count");
		assertEqual(
			output,
			"[@scruton2009](zotero://open-pdf/library/items/ATTACH01?cfi=epubcfi\\(%2F6%2F18!%2F4%2F20%2C%2F1%3A0%2C%2F1%3A53\\)&annotation=ANNOT001)",
			"raw epub: links to the annotation with the CFI preserved"
		);
	}

	// 19. Raw snapshot drag exactly as Zotero writes it. The display text is the page title, with no author or year.
	{
		const input =
			'(["Melbourne | Domesday Book"](zotero://select/library/items/SELECT03)) ([snapshot](zotero://open-pdf/library/items/ATTACH03?sel=p%3Afirst-child&annotation=ANNOT003))';
		const resolver = new FakeResolver({ SELECT03: "domesdaybook" });
		const { output, converted } = await convertZoteroCitations(input, resolver, "pdf");
		assertEqual(converted, 1, "raw snapshot: converted count");
		assertEqual(
			output,
			"[@domesdaybook](zotero://open-pdf/library/items/ATTACH03?sel=p%3Afirst-child&annotation=ANNOT003)",
			"raw snapshot: links to the annotation, title ignored"
		);
	}

	// 20. Snapshot keeps its link when the plain PDF option is on (Cite Link cannot open snapshots)
	{
		const input =
			'(["Melbourne | Domesday Book"](zotero://select/library/items/SELECT03)) ([snapshot](zotero://open-pdf/library/items/ATTACH03?sel=p%3Afirst-child&annotation=ANNOT003))';
		const resolver = new FakeResolver({ SELECT03: "domesdaybook" });
		const { output } = await convertZoteroCitations(input, resolver, "pdf", true);
		assertEqual(
			output,
			"[@domesdaybook](zotero://open-pdf/library/items/ATTACH03?sel=p%3Afirst-child&annotation=ANNOT003)",
			"plain pdf option: snapshot keeps its annotation link"
		);
	}

	// 21. .bib mode: a title-only item has no author or year to match on, so it is left untouched and flagged
	{
		const input =
			'(["Melbourne | Domesday Book"](zotero://select/library/items/SELECT03)) ([snapshot](zotero://open-pdf/library/items/ATTACH03?sel=p%3Afirst-child&annotation=ANNOT003))';
		const bib = new BibFileResolver(async () => "@misc{domesdaybook,\n  title = {Melbourne | Domesday Book}\n}\n");
		const { output, converted, unresolved } = await convertZoteroCitations(input, bib, "pdf");
		assertEqual(converted, 0, ".bib title-only: nothing converted");
		assertEqual(unresolved, 1, ".bib title-only: flagged");
		assertEqual(output, input, ".bib title-only: left exactly as Zotero wrote it");
	}

	// 22. Raw ePub drag with item-only target: falls back to the item link
	{
		const input =
			"([Scruton, 2009](zotero://select/library/items/SELECT01)) ([epub](zotero://open-pdf/library/items/ATTACH01?cfi=epubcfi\\(%2F6%2F18!%2F4%2F20%2C%2F1%3A0%2C%2F1%3A53\\)&annotation=ANNOT001))";
		const resolver = new FakeResolver({ SELECT01: "scruton2009" });
		const { output } = await convertZoteroCitations(input, resolver, "select");
		assertEqual(output, "[@scruton2009](zotero://select/library/items/SELECT01)", "raw epub, item-only: item link");
	}

	// 23. A bare zotero:// item link with no annotation after it is left alone
	{
		const input = "See [Smith, 2020](zotero://select/library/items/ABCD1234) for more.";
		const resolver = new FakeResolver({ ABCD1234: "smith2020" });
		const { output, converted } = await convertZoteroCitations(input, resolver, "pdf");
		assertEqual(converted, 0, "bare item link, no annotation: not converted");
		assertEqual(output, input, "bare item link, no annotation: text unchanged");
	}

	// 22. Unresolved PDF drag: the annotation link is NOT dropped
	{
		const input =
			"([Nobody, 2099, p. 1](zotero://select/library/items/ZZZZZZZZ)) ([pdf](zotero://open-pdf/library/items/ZZZZZZZZ?page=1&annotation=YYYYYYYY))";
		const { output, unresolved } = await convertZoteroCitations(input, new FakeResolver({}), "pdf");
		assertEqual(unresolved, 1, "unresolved pdf: flagged");
		assertEqual(output, input, "unresolved pdf: cluster left exactly as Zotero wrote it");
	}

	// 23. Mixed drag where one item can't be resolved: the whole drag is left alone
	{
		const input =
			"([Smith, 2020, p. 5](zotero://select/library/items/PARENT01); [Nobody, 2099, p. 1](zotero://select/library/items/ZZZZZZZZ)) ([pdf](zotero://open-pdf/library/items/ATTACH01?page=12&annotation=ANNOT001)) ([pdf](zotero://open-pdf/library/items/ZZZZZZZZ?page=1&annotation=ANNOT002))";
		const { output, converted, unresolved } = await convertZoteroCitations(
			input,
			new FakeResolver({ PARENT01: "smith2020" }),
			"pdf"
		);
		assertEqual(converted, 0, "mixed unresolved: nothing converted from that drag");
		assertEqual(unresolved, 1, "mixed unresolved: one flagged");
		assertEqual(output, input, "mixed unresolved: whole drag left unchanged");
	}

	// 24. The edits, applied last-first to the original text, give exactly the output
	{
		const input =
			"Intro ([Scruton, 2009](zotero://select/library/items/SELECT01)) ([epub](zotero://open-pdf/library/items/ATTACH01?cfi=epubcfi\\(%2F6%2F18!%2F4%2F20%2C%2F1%3A0%2C%2F1%3A53\\)&annotation=ANNOT001)) and ([Smith, 2020, p. 5](zotero://select/library/items/PARENT01)) ([pdf](zotero://open-pdf/library/items/ATTACH02?page=12&annotation=ANNOT002)) end";
		const resolver = new FakeResolver({ SELECT01: "scruton2009", PARENT01: "smith2020" });
		const { output, edits } = await convertZoteroCitations(input, resolver, "pdf");
		let applied = input;
		for (let i = edits.length - 1; i >= 0; i--) {
			const e = edits[i];
			applied = applied.slice(0, e.from) + e.text + applied.slice(e.to);
		}
		assertEqual(edits.length, 2, "edits: one per cluster");
		assertEqual(applied, output, "edits: applied last-first match the output");
	}

	// 25. Strip edits, applied last-first, match the stripped output
	{
		const input = "See [@scruton2009](zotero://open-pdf/library/items/ATTACH01?cfi=epubcfi\\(%2F6%2F18!%2F4%2F20%2C%2F1%3A0%2C%2F1%3A53\\)&annotation=ANNOT001) and [@smith2020, p. 5](zotero://open-pdf/library/items/ATTACH02?page=12&annotation=ANNOT002).";
		const { output, edits } = stripAnnotationLinks(input);
		let applied = input;
		for (let i = edits.length - 1; i >= 0; i--) {
			const e = edits[i];
			applied = applied.slice(0, e.from) + e.text + applied.slice(e.to);
		}
		assertEqual(edits.length, 2, "strip edits: one per link");
		assertEqual(applied, output, "strip edits: applied last-first match the output");
	}

	// 26. Version 1.0.3 partly converted ePub output gets its annotation link back
	{
		const input =
			"[@scruton2009](zotero://select/library/items/SELECT01) ([epub](zotero://open-pdf/library/items/ATTACH01?cfi=epubcfi\\(%2F6%2F18!%2F4%2F20%2C%2F1%3A0%2C%2F1%3A53\\)&annotation=ANNOT001))";
		const { output, corrected } = correctPartialConversions(input, "pdf");
		assertEqual(corrected, 1, "1.0.3 epub: corrected count");
		assertEqual(
			output,
			"[@scruton2009](zotero://open-pdf/library/items/ATTACH01?cfi=epubcfi\\(%2F6%2F18!%2F4%2F20%2C%2F1%3A0%2C%2F1%3A53\\)&annotation=ANNOT001)",
			"1.0.3 epub: annotation link restored"
		);
	}

	// 27. Version 1.0.3 partly converted snapshot output
	{
		const input =
			"[@domesdaybook](zotero://select/library/items/SELECT03) ([snapshot](zotero://open-pdf/library/items/ATTACH03?sel=p%3Afirst-child&annotation=ANNOT003))";
		const { output, corrected } = correctPartialConversions(input, "pdf");
		assertEqual(corrected, 1, "1.0.3 snapshot: corrected count");
		assertEqual(
			output,
			"[@domesdaybook](zotero://open-pdf/library/items/ATTACH03?sel=p%3Afirst-child&annotation=ANNOT003)",
			"1.0.3 snapshot: annotation link restored"
		);
	}

	// 28. With the item-only target, the corrected citation keeps the item link
	{
		const input =
			"[@scruton2009](zotero://select/library/items/SELECT01) ([epub](zotero://open-pdf/library/items/ATTACH01?cfi=epubcfi\\(%2F6%2F18!%2F4%2F20%2C%2F1%3A0%2C%2F1%3A53\\)&annotation=ANNOT001))";
		const { output } = correctPartialConversions(input, "select");
		assertEqual(output, "[@scruton2009](zotero://select/library/items/SELECT01)", "1.0.3 epub, item-only: item link");
	}

	// 29. Plain option: ePub annotations keep their link, as in a fresh conversion
	{
		const input =
			"[@scruton2009](zotero://select/library/items/SELECT01) ([epub](zotero://open-pdf/library/items/ATTACH01?cfi=epubcfi\\(%2F6%2F18!%2F4%2F20%2C%2F1%3A0%2C%2F1%3A53\\)&annotation=ANNOT001))";
		const { output } = correctPartialConversions(input, "pdf", true);
		assertEqual(
			output,
			"[@scruton2009](zotero://open-pdf/library/items/ATTACH01?cfi=epubcfi\\(%2F6%2F18!%2F4%2F20%2C%2F1%3A0%2C%2F1%3A53\\)&annotation=ANNOT001)",
			"1.0.3 epub, plain option: annotation link kept"
		);
	}

	// 30. The correction matches what a fresh 1.1.0 conversion of the same drag produces
	{
		const drag =
			"([Scruton, 2009](zotero://select/library/items/SELECT01)) ([epub](zotero://open-pdf/library/items/ATTACH01?cfi=epubcfi\\(%2F6%2F18!%2F4%2F20%2C%2F1%3A0%2C%2F1%3A53\\)&annotation=ANNOT001))";
		const partial =
			"[@scruton2009](zotero://select/library/items/SELECT01) ([epub](zotero://open-pdf/library/items/ATTACH01?cfi=epubcfi\\(%2F6%2F18!%2F4%2F20%2C%2F1%3A0%2C%2F1%3A53\\)&annotation=ANNOT001))";
		const fresh = await convertZoteroCitations(drag, new FakeResolver({ SELECT01: "scruton2009" }), "pdf");
		const fixed = correctPartialConversions(partial, "pdf");
		assertEqual(fixed.output, fresh.output, "1.0.3 fix: same as a fresh 1.1.0 conversion");
	}

	// 31. Mixed 1.0.3 output: only the partly converted pair changes
	{
		const input =
			"[@smith2020, p. 5](zotero://open-pdf/library/items/ATTACH01?page=12&annotation=ANNOT001); [@scruton2009](zotero://select/library/items/SELECT01) ([epub](zotero://open-pdf/library/items/ATTACH02?cfi=epubcfi\\(%2F6%2F18!%2F4%2F20%2C%2F1%3A0%2C%2F1%3A53\\)&annotation=ANNOT002))";
		const { output, corrected } = correctPartialConversions(input, "pdf");
		assertEqual(corrected, 1, "mixed 1.0.3: one corrected");
		assertEqual(
			output,
			"[@smith2020, p. 5](zotero://open-pdf/library/items/ATTACH01?page=12&annotation=ANNOT001); [@scruton2009](zotero://open-pdf/library/items/ATTACH02?cfi=epubcfi\\(%2F6%2F18!%2F4%2F20%2C%2F1%3A0%2C%2F1%3A53\\)&annotation=ANNOT002)",
			"mixed 1.0.3: only the partly converted pair changed"
		);
	}

	// 32. Text that is not a partly converted pair is left alone
	{
		const input =
			"A normal link [@scruton2009](zotero://open-pdf/library/items/ATTACH02?cfi=epubcfi\\(%2F6%2F18!%2F4%2F20%2C%2F1%3A0%2C%2F1%3A53\\)&annotation=ANNOT002) and an item link [Smith](zotero://select/library/items/SELECT01) for reference. Unresolved: ([Nobody, 2099, p. 1](zotero://select/library/items/ZZZZZZZZ)) ([epub](zotero://open-pdf/library/items/ZZZZZZZZ?cfi=epubcfi\\(%2F6%2F18!%2F4%2F20%2C%2F1%3A0%2C%2F1%3A53\\)&annotation=YYYYYYYY))";
		const { output, corrected } = correctPartialConversions(input, "pdf");
		assertEqual(corrected, 0, "not partial: nothing corrected");
		assertEqual(output, input, "not partial: text unchanged");
	}

	log(
		failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) FAILED.`
	);
	process.exit(failures === 0 ? 0 : 1);
}

run();
