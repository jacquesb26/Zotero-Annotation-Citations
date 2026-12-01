# Zotero Annotation Citations

An Obsidian plugin that converts an annotation copied or dragged from Zotero into a Pandoc citation, while keeping a link to the annotation in Zotero. It works with PDF, ePub, and snapshot annotations. Zotero links can be bulk removed when the document is ready to be shared, leaving only the Pandoc citations.

You get the deep link functionality of Zotero annotations so you can refer back to sources while researching/writing, but with plain Pandoc formatted citations for when the document is ready to publish.

**Before** (what Zotero's drag-and-drop gives you):

```
([Smith, 2020, p. 5](zotero://select/library/items/ABCD1234)) ([pdf](zotero://open-pdf/library/items/ABCD1234?page=12&annotation=WXYZ5678))
```

Rendered in Obsidian:

> (Smith, 2020, p. 5) (pdf)

**After** (what this plugin turns it into):

```
[@smith2020, p. 5](zotero://open-pdf/library/items/ABCD1234?page=12&annotation=WXYZ5678)
```

Rendered in Obsidian:

> @smith2020, p. 5

The result is the Pandoc citation with the BetterBibTex citation key, linked straight to the highlighted annotation in Zotero. `@smith2020` is a real Pandoc citation, so Pandoc renders it normally in exported documents once the link has been removed (see [Usage](#usage) below).

## Supported annotations

Annotations from PDFs, ePubs, and snapshots are all converted. ePub and snapshot annotations are linked the same way as PDF annotations, and they can be stripped with the same export command.

Page numbers are only included in the Pandoc citations for PDF annotations, for example `[@smith2020, p. 5]`. Zotero doesn't include a page for ePub or snapshot annotations, so their citations have no locator, for example `[@scruton2009]`.

## Rationale

Using Zotero Quick Copy + the Better BibTeX plugin (Settings > "Quick Copy") you can copy + paste Pandoc style citations for library **items**. Using the excellent [Zotero Cite Link](https://github.com/jpeacock29/zotero-cite-links) plugin by jpeacock29, you can Ctrl/Cmd-click Pandoc citations with page numbers to open the corresponding page in Zotero.

However, Zotero Cite Link does not convert the output you get when you copy + paste or drag-and-drop an **annotation** into a note. It can't turn that output into a Pandoc citation. It also works only with PDFs, not ePubs and snapshots, as it relies only on page numbers. 

This plugin fills these gaps. It takes Zotero annotation output from PDFs/eBooks/snapshops, converts it to Pandoc citation style, and keeps the link to the annotation.

If you already use Zotero Cite Link, you can turn on **Plain citations for PDF annotations** in the settings. PDF annotations then become plain Pandoc citations with no link of their own, so your notes have less clutter and Zotero Cite Link handles the link to the page. ePub and snapshot annotations keep their links, because Zotero Cite Link can't open them.

## How it works

Turning `ITEMKEY` into `@citekey` needs a citekey source. Two are supported:

1. **Better BibTeX (live Zotero)** — the plugin talks to Zotero over
   Better BibTeX's local JSON-RPC API (`item.citationkey`) and gets an exact
   answer. Requires Zotero to be running with the
   [Better BibTeX](https://retorque.re/zotero-better-bibtex/) plugin
   installed. This is the default and the recommended mode.
2. **A local `.bib` file** — works offline / without Zotero running. The
   plugin parses the `.bib` file itself and matches each citation by author
   surname + year (the only information Zotero's drag-and-drop text gives
   you). This is a best-effort match: if two entries share an author surname
   and year, you'll get a Notice telling you to double-check.

## Usage

By default, conversion happens automatically: drag an annotation from
Zotero into Obsidian (or paste a copied annotation) and it's rewritten automatically. Anything that isn't Zotero annotation output is left untouched. The
plugin only intercepts input that actually matches Zotero's annotation output
format.

If you turn "Convert automatically" off in settings, or you have older
Zotero links already sitting in a note, these commands are also available
from the command palette:

- **Convert Zotero annotation links to Pandoc citations (selection)** —
  converts only the current selection (or the whole note if nothing is
  selected).
- **Convert Zotero annotation links to Pandoc citations (whole note)** —
  converts every match in the active file.
- **Remove annotation links from Pandoc citations (whole note, for
  export)** — once a note is ready to export and you no longer need the
  click-through-to-annotation links, this strips the `zotero://` link back
  out of every citation, turning `[@smith2020, p. 5](zotero://...)` into a
  plain `[@smith2020, p. 5]`, a normal Pandoc citation with nothing
  Zotero-specific left in it.
- **Fix citations partly converted by version 1.0.3 (whole note)** —
  designed to correct any partially converted ePub and snapshot output from
  before version 1.1.0. Version 1.0.3 converted the item link of these drags
  but left the annotation link behind, after the citation, as in
  `[@scruton2009](zotero://select/...) ([epub](zotero://open-pdf/...))`.
  This command rebuilds each such citation the way version 1.1.0 builds a
  fresh drag, so it links to the annotation. It follows your current Link
  target and plain-citation settings.

Either way, a Notice reports how many citations were converted (or how many
links were removed) and flags any that couldn't be resolved (left untouched
so you don't lose data).

Both your personal library and group libraries are handled — `groups/<id>`
paths are preserved in the resulting link. Multiple annotations dragged in
together (`([A, 2020, p.1](...); [B, 2019, p.2](...)) ([pdf](...)) ([epub](...))`)
are all converted in one pass.

## Settings

- **Citekey source** — Better BibTeX vs. local `.bib` file.
- **Better BibTeX port** — defaults to `23119`.
- **.bib file path** — absolute path to your exported `.bib` file (e.g.
  `/Users/you/Zotero/library.bib`)
- **Link target** — link to the annotation (default; PDF, ePub, or snapshot)
  or just the Zotero item.
- **Plain citations for PDF annotations** — off by default. This is the most
  likely setting to change if you use Zotero Cite Link. With it on, PDF
  annotations become plain citations such as `[@smith2020, p. 5]` with no
  link. This overrides Link target for PDF annotations. ePub and snapshot
  annotations keep their Zotero links.

## Installing

Install from the Obsidian app > Settings > Community Plugins.

## Building from source

```bash
npm install
npm run build
```

`main.js` is produced by esbuild from `main.ts` and `transform.ts`.
`transform.ts` holds all the parsing/matching logic and has no dependency
on Obsidian, so it can be tested standalone — see `test.mjs`
(`node test.mjs`) for a set of regression checks covering multi-author
citations, group libraries, multi-annotation drags, PDF, ePub and snapshot
annotations, the plain-citation option, and both citekey sources.

## Troubleshooting

**Drag-and-dropped annotations do not include a citation, only copy + pasted annotations**
- Restart Zotero

**"Could not reach Zotero / Better BibTeX" even though Zotero is running.**

- Confirm Better BibTeX is actually installed and enabled (Zotero → Tools
  → Add-ons), not just Zotero itself.
- Confirm the port matches — Better BibTeX's preferences (Advanced) let you
  change it from the default `23119`.
- Check for something else on your machine intercepting `127.0.0.1:23119`
  (a firewall, another app, a VPN with local-traffic inspection).
- If it's still broken, switch to the `.bib` file mode as a workaround.

## Known limitations

- Desktop only (it talks to a local port for Better BibTeX and reads files
  directly).
- The `.bib` file mode matches by author surname + year only, since that's
  all the information present in Zotero's drag-and-drop text. If your
  library has two same-year items by authors with the same surname, use the
  Better BibTeX mode instead for an exact match.
- In `.bib` file mode, a citation can only be matched if Zotero's text for its item includes an author and a year. Items without them, such as a title-only item, can't be matched, whatever kind of attachment they have. Those citations are left unchanged and flagged. Better BibTeX mode is not affected.

## Disclosures

- **Network use.** In "Better BibTeX (live Zotero)" mode, the plugin sends
  local HTTP requests to `http://127.0.0.1:<port>` (default `23119`) — the
  port Zotero's Better BibTeX add-on listens on — to ask it for the citekey
  of an item via its JSON-RPC API. No data leaves your machine; this never
  talks to anything outside `127.0.0.1`.
- **Accessing files outside the vault.** In "Local .bib file" mode, the
  plugin reads the `.bib` file at the absolute path you give it in
  settings, which is typically outside your vault (e.g. wherever Zotero/
  Better BibTeX exports your library to). This is needed so the plugin can
  look up citekeys without Zotero running. Desktop only, since it relies on
  Node's filesystem API.

## License

[MIT](LICENSE)
