# Contributing

Thanks for helping. Issues and pull requests are welcome.

## Licence of contributions

Contributions are accepted under the same MIT licence as the project (inbound = outbound). By opening a pull request you agree that your contribution is licensed under the MIT licence in [LICENSE](LICENSE). There is no CLA to sign.

## Ground rules

- **Privacy.** Never add a tool or parameter that searches by a person's name, or that lists the companies, contracts or anything else linked to a person. Tools look organisations up by organisation name or number. Tests check that tool parameters do not take person names.
- **Be polite to the publishers.** Fetch through the `DataSource` passed to your code (`source.file(url)`), never with `fetch` directly. It enforces one request per second, the User-Agent and the daily ETag / Last-Modified cache.
- **Never commit downloaded data.** Test fixtures are tiny, hand-written, and use made-up names.
- **Small answers.** Return compact JSON, cap rows, and include a `source` block (dataset, publisher, link, last update, licence) so agents can cite it.
- **No em dashes** in code, comments, docs or tool descriptions (a test checks this).
- Write tool descriptions for an AI agent: say what the data is, what it does not contain, defaults, and which tool to call next.

## Adding a dataset tool

1. **Pick the dataset.** Use `search_datasets` (or `node dist/scripts/call-tool.js search_datasets '{"query":"..."}'`) and `get_dataset`. Prefer datasets updated in the last year, in CSV, JSON, XLSX or a stable API. Note the dataset id.
2. **Check the files by hand.** Download one with `curl`, look at the header, encoding, date formats and how missing values are written. Check older files too: publishers change columns.
3. **Write the module** in `src/datasets/<name>.ts`. Look the resources up through the catalogue by dataset id (as `property-sales.ts` does) rather than hard-coding file URLs, because file names change when publishers re-upload. Parse with `parseCsv` / `rowsToObjects` from `src/csv.ts`, translate Greek codes you rely on into English, and return a `source` block.
4. **Register the tool** in `src/server.ts` with `registerTool`: a clear name (`get_...` or `search_...`), a description written for agents, zod parameters with descriptions, and `annotations: READ_ONLY`.
5. **Add a fixture and tests.** Put a tiny made-up file in `test/fixtures/`, map its URL in `test/helpers.ts` (and add the dataset to `test/fixtures/catalog.json` if your module reads the catalogue), then test the tool through the MCP client in `test/tools.test.ts`.
6. **Add a live check** to `scripts/live-smoke.ts` and run `npm run smoke` once.
7. **Document it** in the README tool table, with what the data does not contain.

## Panels (MCP Apps)

Panel sources are plain JavaScript in `panels/` (type-checked by `tsconfig.panels.json`). `src/ui.ts` assembles them into one HTML document per panel and maps tools to panels.
- **Self-contained:** keep each panel under about 150 KB, with no network access and no external domains. Tests check this.
- **Data:** read the tool result in the panel, and add any field you need to the tool result itself.
- **Tool calls:** call tools from a panel only when the host offers `serverTools`, and only for paging or follow-up data.
- **Before a pull request:** run `npm run panels` and look at the screenshots in light and dark, at 400 and 800 px.

## Development

```sh
npm install
npm test          # build and run unit tests, no network
npm run smoke     # opt-in live check against data.gov.cy
```

Node 20 or newer. Tests use the built-in `node:test` runner.
