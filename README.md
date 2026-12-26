# Kunavo Prices MCP

Look up public model prices before choosing a model for an OpenCode workflow or setting a budget. This small [MCP stdio server](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) runs locally with Node.js 22 or later. It has no dependencies, build step, account or API key.

Kunavo maintains this separate price reader alongside the [full Kunavo MCP server](https://github.com/cooldk/kunavo-mcp). Enabling the full server in a client gives that client a different set of capabilities, including paid generation. Enable just this reader for price comparisons.

## Try it

Clone this repository, review the two runtime files, then run the offline tests.

~~~sh
git clone https://github.com/cooldk/kunavo-prices-mcp.git
cd kunavo-prices-mcp
node --test test/prices.test.mjs
~~~

For a local checkout, replace the path with the absolute path to the copy you reviewed.

~~~json
{
  "mcpServers": {
    "kunavo-prices": {
      "command": "node",
      "args": ["/absolute/path/to/kunavo-prices-mcp/server.mjs"]
    }
  }
}
~~~

No environment variables are needed. If your client uses npx, pin the GitHub source archive to a reviewed full commit ID. First use downloads code from GitHub through npm. The standalone source is ready to run and does not require install scripts. There is no separate npm registry package to look up by name.

## Questions to ask

1. Call `list_prices` with `{"category":"text"}`. Return the model IDs and their USD input and output rates per million tokens. Indicate where longer contexts change the rates.
2. Call `compare_prices` with two IDs returned in the first step, for example `{"ids":["claude-sonnet-5","claude-haiku-5-5"]}`. Compare the cache read and write rates. Report any missing ID without substituting a model.

Each page has up to eight entries. Keep the category and pass the returned `next_offset` as `offset` until it is null. Supported categories are `text`, `image`, `video` and `audio`. A comparison takes one to four distinct IDs and preserves their order within a single snapshot. The returned units include per million tokens, per image, per second, per minute, per character and per call. An absent cache rate is unknown. A zero rate can have eligibility and usage limits. When input exceeds the published long-context threshold, the higher tier applies to the whole request. Media entries can also have a choice of tiers or durations.

## What crosses the network

- [prices.mjs](prices.mjs) makes one HTTPS GET to the [public price feed](https://kunavo.com/pricing.json) for a valid tool call. It rejects redirects, uses a ten-second timeout and caps the response at 1 MiB. Filtering and comparison happen locally. The request contains no tool arguments, API key, cookies, prompt or file. The web host can see normal connection metadata including IP address. See [privacy](https://kunavo.com/legal/privacy).
- [server.mjs](server.mjs) offers just the two tools. It rejects calls to the full server's tools, including direct attempts to invoke them. It does not read local images, list account models, access a balance, view private usage or task results, or submit inference. It ignores Kunavo key and endpoint variables. Configure other servers and client permissions separately.
- Prices may be cached. The fetch time is the time of retrieval. [Published rates](https://kunavo.com/pricing) do not establish account access, remaining quota or the charge for a particular job. Actual API use is billed separately. In particular, tiered media charges can exceed list prices.

The tests supply a synthetic catalog, reject unsupported calls before any network access and exercise both stdio startup and the tool handlers. For a manual check, connect an MCP client to the local entry point, verify that only the two tools appear and query a category. A live lookup only reads the public feed.

[中文说明](README.zh-CN.md)

## Check a live public lookup

To distinguish a feed connection failure from a tool error, review [the live check](checks/live.mjs), then run `node checks/live.mjs` on Linux with an official Node.js 22+ installation that includes npx. The check first requests the public JSON feed. It then starts the exact pinned v0.1.1 source archive through npx in a fresh temporary directory and uses both MCP tools. It prints the status and counts, omitting raw content. No account, credential or model generation is involved.

This is a separate manual network test. The [GitHub workflow](.github/workflows/public-price-check.yml) runs only on request. A successful run shows what that runner could reach at that time. A reset before the first HTTP response is a connection failure and leaves the MCP steps untested on that machine.
