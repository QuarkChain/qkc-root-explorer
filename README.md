# QuarkChain Root Explorer

A Vue 3 and TypeScript explorer for the QuarkChain root chain. Browse recent root blocks, look up a block by height or hash, and open included shard blocks in their Blockscout explorers.

## Development and builds

Use Node.js 22.18 or later.

```sh
npm ci
cp .env.example .env
npm run dev
```

The [environment template](.env.example) selects `testnet` by default. To switch to mainnet, set `EXPLORER_NETWORK=mainnet` in `.env`. Restart the dev server after changing it, or run `npm run build` to build the selected network into `dist/`. Use the same `.env` with `npm run preview` so the preview proxy matches the build.

## Configuration

- [`config/testnet-config.json`](config/testnet-config.json) configures the testnet root node and eight shard explorers (110001–110008).
- [`config/mainnet-config.json`](config/mainnet-config.json) starts with a blank name and upstream and an empty shard list. It builds with those defaults.

Each file contains the network display `name`, the root RPC configuration and the list of `shards`. A shard has a decimal `chainId` string, a `name`, and its Blockscout `explorerUrl`. Optional `enabled` and `sortOrder` fields control visibility and ordering.

Setting `publicRootRpcUrl` enables direct requests in production builds. The browser uses that public URL, the configured `shardRpcUpstreams`, and the Blockscout pending API on each `explorerUrl`. Only use publicly accessible endpoints with CORS enabled. Vite development uses same-origin proxies. To use a reverse proxy in production too, omit `publicRootRpcUrl` and set `rootRpcUpstream` instead. That server-only value stays out of the browser bundle.

Cross-shard transfers use the MetaMask provider injected at `window.ethereum`. The page reads the current account and chain without prompting. If no account is available, select **Connect MetaMask** to connect. The default source is the wallet's active shard if configured. Otherwise the page requests a switch to the first shard once connected. Selecting **From** requests a switch to that shard. Selecting **To** only sets the destination.

**Recipient** shows the connected wallet address as a placeholder. Leave it blank to send to yourself on the destination shard, or enter another valid, non-zero address. Fee estimates, Max, and transfer history use the resolved recipient address.

History labels transfers as **IN**, **OUT**, or **SELF** relative to the connected wallet, and links the counterparty address to its shard explorer: the source shard for incoming transfers and destination shard for outgoing transfers. Self transfers hide the address in the list. Open a transfer to view **From** and **To** with their shard names, copy the full addresses, or open them in their respective shard explorers.

If MetaMask returns `4902` (unknown chain), **Add Network** offers to register the shard's public RPC URL. A canceled switch leaves **Switch Network** available for retry. Only **Send** submits a transaction, after checking the source chain and account again.

After MetaMask confirms a new shard was added, the app disconnects this site with `wallet_revokePermissions` and requests access once with `eth_requestAccounts`. It then switches to the selected source if needed. Canceling the prompt leaves **Connect MetaMask** available. The app never retries reconnection or resubmits a transaction automatically.

If reconnection fails or MetaMask denies access to a shard (`4100`), disconnect this site in MetaMask, select **Connect MetaMask** here and approve access to the selected shard.

The overview refreshes every 15 seconds. Map each chain ID to its full RPC URL in `shardRpcUpstreams`. Testnet uses `https://rpc.testnet.quarkchain.io/shard/0` through `/shard/7` for chain IDs 110001–110008. For QKC headers, PoW difficulty is the integer encoded by `mixHash`. Block time is the difference from the parent timestamp. Blockscout supplies the first page of pending transactions (a plus sign indicates more results).

## Deployment

### Static hosting on S3 and CloudFront

Testnet uses `explorer.testnet.quarkchain.io` for the root site and `shards.explorer.testnet.quarkchain.io` on ports 8101–8108 for Blockscout. Point the shard hostname to the Blockscout server, configure HTTPS for that hostname on each port, and allow cross-origin pending requests from the root site.

The default testnet build supports a static origin. Run `npm run build`, upload the contents of `dist/` (hashed assets first, then `index.html`) and invalidate the cached entry pages, including `/` and `/index.html`. CloudFront only needs to serve static files. RPC POST requests go directly to the public nodes.

For deep links and reloads, associate a viewer-request CloudFront Function with the site's default behavior. This example rewrites Vue routes to the entry page and preserves asset paths.

```js
function handler(event) {
  var request = event.request
  if (/^\/(?:transfer\/?|blocks\/?|block\/[^/]+\/?)?$/.test(request.uri)) {
    request.uri = '/index.html'
  }
  return request
}
```

To verify the release, open the home page and reload `/transfer`. Check that root and shard JSON-RPC calls go to `rpc.testnet.quarkchain.io` and pending requests go to the shard explorers. Test without the Vite proxy by serving `dist/` with a static server.

### Reverse proxy deployment

For configurations without `publicRootRpcUrl`, serve `dist/` with an SPA fallback to `index.html` and proxy the API routes. This example uses Nginx.

```nginx
# Repeat these two locations for each enabled shard, using its configured URLs.
location = /shards/110001/rpc {
    proxy_pass https://rpc.testnet.quarkchain.io/shard/0;
    proxy_ssl_server_name on;
    proxy_set_header Host $proxy_host;
}
location = /shards/110001/pending {
    proxy_pass https://shards.explorer.testnet.quarkchain.io:8101/api/v2/transactions?filter=pending;
    proxy_ssl_server_name on;
}

location / {
    try_files $uri $uri/ /index.html;
}

location = /rpc {
    proxy_pass https://rpc.testnet.quarkchain.io/;
    proxy_ssl_server_name on;
    proxy_set_header Host $proxy_host;
}
```

Files in [`public/`](public/) are served directly, including the favicon. Vue imports the logo and styles from [`src/assets/`](src/assets/).
